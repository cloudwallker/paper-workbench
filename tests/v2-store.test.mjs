import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../desktop/store.mjs';
import { createQueue } from '../desktop/queue.mjs';
import * as domain from '../desktop/domain.mjs';

function setup(t) {
  const store = createStore(':memory:'); t.after(() => store.close());
  const a = store.addDocument({id:'a',sha256:'hash-a',title:'Alpha',fileName:'a.pdf',pageCount:2,pages:[{page:1,label:'i',text:'Retrieval COST is 12 ms.'},{page:2,label:'1',text:'Method uses a dense index.'}]});
  const b = store.addDocument({id:'b',sha256:'hash-b',title:'Beta',fileName:'b.pdf',pageCount:1,pages:[{page:1,text:'A sparse index costs 14 ms.'}]});
  const p = store.createProject({name:'Cost',question:'What is retrieval cost?'}); store.addToProject(p.id,[a.id,b.id]);
  return {store,a,b,p};
}
function evidence(store,documentId,field='method',value='dense index') {
  return store.saveEvidence({documentId,page:1,text:'Source',field,value,condition:'Dataset A; latency ms',confirmed:true});
}

test('第二版：全文查找保留物理页、印刷页、命中位置；标签过滤不依赖分页',t=>{
  const {store,a} = setup(t);
  assert.equal(typeof store.searchDocument,'function');
  assert.deepEqual(store.searchDocument(a.id,'cost').map(x=>[x.page,x.label,x.offset]),[[1,'i',10]]);
  store.updateDocument(a.id,{tags:['RAG','检索'],title:'Alpha paper'});
  assert.equal(store.listDocuments({tag:'RAG',search:'dense',fullText:true}).total,1);
  assert.equal(store.listDocuments({tag:'RAG',search:'dense',fullText:false}).total,0);
  assert.equal(store.listDocuments({search:'Alpha',tag:'RAG',fullText:'dense'}).total,1);
  assert.equal(store.listDocuments({search:'Beta',tag:'RAG',fullText:'dense'}).total,0);
  assert.equal(store.getDocument(a.id).parseVersion,'pdfjs-text-v1');
});

test('第二版：规则及元数据冻结，新增/删除只标记范围变化而不改旧分母',t=>{
  const {store,a,b,p} = setup(t);
  assert.equal(typeof store.updateProject,'function');
  store.updateProject(p.id,{groupingRules:{by:['topic','dataset','metric','condition']}});
  store.setPaperMetadata(p.id,a.id,{topic:'RAG',dataset:'A',metric:'latency ms',condition:'CPU'});
  const task = store.createTask({projectId:p.id,documentIds:[a.id],mode:'evidence',scopeMode:'subset',filter:{tag:'RAG'}});
  store.removeFromProject(p.id,b.id);
  const current = store.getTask(task.id);
  assert.equal(current.coverage.total,1); assert.equal(current.stale,false);
  assert.equal(current.scopeChanged,true);
  assert.deepEqual(current.groupingRules.by,['topic','dataset','metric','condition']);
  assert.equal(current.paperMetadata[a.id].metric,'latency ms');
  assert.equal(current.scopeMode,'subset');
  assert.equal(current.filter.tag,'RAG');
});

test('第二版：分组明确未知条件、不同条件及同条件不同结果，不自动排行',t=>{
  assert.equal(typeof domain.taskGroups,'function');
  const task = {groupingRules:{by:['dataset','metric','condition']},paperMetadata:{a:{dataset:'A',metric:'latency ms',condition:'CPU'},b:{dataset:'A',metric:'latency ms',condition:'CPU'},c:{dataset:'A',metric:'latency ms',condition:'GPU'}},items:['a','b','c','d'].map((documentId,i)=>({documentId,status:'done',result:{cells:[{field:'result',value:`${12+i} ms`,status:'supported',sourceIds:[`${documentId}:p1:c0`],condition:''}]}}))};
  const groups = domain.taskGroups(task);
  assert.equal(groups.length,3);
  const same = groups.find(g=>g.documentIds.includes('a'));
  assert.deepEqual(same.documentIds,['a','b']);
  assert.ok(same.notes.some(n=>n.includes('不同') || n.includes('分歧')));
  assert.equal(groups.find(g=>g.documentIds.includes('d')).comparable,false);
});

test('第二版：证据影响指向字段，刷新复用未变字段与论文，人工稿保留',async t=>{
  const {store,a,b,p} = setup(t);
  const ea = evidence(store,a.id); evidence(store,a.id,'result','12 ms'); evidence(store,b.id);
  const original = store.createTask({projectId:p.id,mode:'evidence'});
  await createQueue(store).start(original.id);
  store.saveDraft(original.id,'人工定稿不得被覆盖');
  store.saveEvidence({...ea,value:'revised dense method'});
  const old = store.getTask(original.id);
  assert.ok(old.impacts?.some(i=>i.documentId===a.id && i.fields.includes('method')));
  assert.equal(old.impacts.some(i=>i.fields.includes('result')),false);
  const next = store.refreshTask(original.id);
  assert.equal(next.parentTaskId,original.id);
  assert.equal(next.items.find(i=>i.documentId===b.id).status,'done');
  assert.deepEqual(next.items.find(i=>i.documentId===a.id).fieldsToUpdate,['method']);
  await createQueue(store).start(next.id);
  assert.equal(store.getTask(next.id).items[0].result.cells.find(c=>c.field==='method').value,'revised dense method');
  assert.equal(store.listDrafts(original.id)[0].text,'人工定稿不得被覆盖');
});

test('第二版：模型局部更新只发送改变字段，未变事实不重复收费',async t=>{
  const {store,a,b,p} = setup(t); const ea=evidence(store,a.id);
  const settings={baseUrl:'http://localhost:1234/v1',model:'test',inputPrice:0,outputPrice:0};
  const task=store.createTask({projectId:p.id,mode:'model',settings,budgetUsd:1});
  for (const d of [a,b]) store.saveJob(task.id,d.id,{status:'done',result:{cells:domain.FIELDS.map(f=>({field:f.key,value:f.key==='method'?'old method':f.key==='result'?'12 ms':'',status:['method','result'].includes(f.key)?'supported':'not_reported',sourceIds:['method','result'].includes(f.key)?[`${d.id}:p1:c0`]:[],condition:''}))}});
  store.saveEvidence({...ea,value:'new method'});
  assert.equal(typeof store.refreshTask,'function'); const next=store.refreshTask(task.id,{budgetUsd:2});
  const calls=[]; await createQueue(store,{provider:{estimateCost:()=>0,extractFields:async (_settings,input)=>{calls.push(input.fields.map(f=>f.key));return {cost:0,cells:[{field:'method',value:'new method',status:'supported',sourceIds:[`${a.id}:p1:c0`],condition:''}]};}}}).start(next.id);
  assert.deepEqual(calls,[['method']]);
  assert.equal(store.getTask(next.id).items.find(i=>i.documentId===a.id).result.cells.find(c=>c.field==='result').value,'12 ms');
});

test('第二版：来源裁图与印刷页码独立保存，确认与待复核覆盖分开',t=>{
  const {store,a,p}=setup(t); const ev=store.saveEvidence({documentId:a.id,page:1,text:'Source',field:'result',value:'12',unit:'ms',metric:'latency',topic:'RAG',crop:'data:image/png;base64,aGVsbG8=',pageLabel:'i',parseVersion:'pdfjs-text-v1',confirmed:true});
  assert.equal(ev.unit,'ms');assert.equal(ev.pageLabel,'i');assert.ok(ev.crop.startsWith('data:image/png'));
  const task=store.createTask({projectId:p.id,documentIds:[a.id],mode:'evidence'});
  store.saveJob(task.id,a.id,{status:'done',result:{cells:domain.evidenceCells([ev])}});
  assert.equal(store.getTask(task.id).coverage.fields.result.confirmed,1);
});

test('第二版：主题分组不能把不同实验数据集、指标和条件显示为可比',()=>{
  const task={groupingRules:{by:['topic']},paperMetadata:{a:{topic:'RAG',dataset:'A',metric:'latency ms',condition:'CPU'},b:{topic:'RAG',dataset:'B',metric:'accuracy %',condition:'GPU'}},items:['a','b'].map(documentId=>({documentId,status:'done',result:{cells:[]}}))};
  const [group]=domain.taskGroups(task);assert.equal(group.documentIds.length,2);assert.equal(group.comparable,false);assert.ok(group.notes.some(n=>n.includes('条件')));
});

test('第二版：子集任务范围差额按项目当时成员算，不把未选择论文误报为新增',t=>{
  const {store,a,p}=setup(t);const task=store.createTask({projectId:p.id,documentIds:[a.id],mode:'evidence',scopeMode:'subset'});
  store.updateProject(p.id,{groupingRules:{by:['topic']}});
  assert.deepEqual(store.getTask(task.id).scopeDifference,{added:[],removed:[]});
});

test('第二版：研究问题改变后刷新模型任务必须重新提取，规则改变可复用事实',async t=>{
  const {store,a,p}=setup(t),settings={baseUrl:'http://localhost:1234/v1',model:'fixture',inputPrice:0,outputPrice:0};
  const old=store.createTask({projectId:p.id,documentIds:[a.id],scopeMode:'subset',mode:'model',settings,budgetUsd:1});
  store.saveJob(old.id,a.id,{status:'done',result:{cells:domain.FIELDS.map(f=>({field:f.key,value:'old question answer',status:'supported',sourceIds:[`${a.id}:p1:c0`]}))}});
  store.updateProject(p.id,{groupingRules:{by:['topic']}});assert.equal(store.refreshTask(old.id).items[0].status,'done');
  store.updateProject(p.id,{question:'What limits accuracy?'});const next=store.refreshTask(old.id);
  assert.equal(next.items[0].status,'pending');assert.deepEqual(next.items[0].fieldsToUpdate,domain.FIELDS.map(f=>f.key));assert.deepEqual(next.items[0].reusedCells,[]);
  const questions=[];await createQueue(store,{provider:{estimateCost:()=>0,extractFields:async (_settings,input)=>{questions.push(input.question);return {cost:0,cells:input.fields.map(f=>({field:f.key,value:'',status:'not_reported',sourceIds:[]}))};}}}).start(next.id);
  assert.ok(questions.length>0);assert.ok(questions.every(q=>q==='What limits accuracy?'));assert.equal(store.getTask(old.id).question,'What is retrieval cost?');
});

test('第二版：增量子集刷新保持显式授权范围，不自动纳入项目其他论文',t=>{
  const {store,a,b,p}=setup(t);const task=store.createTask({projectId:p.id,documentIds:[b.id],scopeMode:'incremental',mode:'evidence'});
  const c=store.addDocument({id:'c',sha256:'sha-c',title:'C',fileName:'c.pdf'});store.addToProject(p.id,[c.id]);
  assert.deepEqual(store.refreshTask(task.id).documentIds,[b.id]);assert.equal(store.getTask(task.id).documentIds.includes(a.id),false);
});

test('文献库按确认的证据过滤，忽略已删除和未确认记录', async t => {
  const {store,a,b,p} = setup(t);
  const {validateCall} = await import('../desktop/ipc-validation.mjs');
  assert.doesNotThrow(() => validateCall('listDocuments', [{hasConfirmedEvidence:false}]));
  assert.throws(() => validateCall('listDocuments', [{hasConfirmedEvidence:'false'}]));
  store.saveEvidence({documentId:b.id,page:1,text:'Unverified',field:'method',value:'test',condition:'A',confirmed:false});
  const item = evidence(store,a.id);
  const confirmed = store.listDocuments({hasConfirmedEvidence:true,projectId:p.id,metadataOnly:true});
  assert.deepEqual(confirmed.items.map(d=>d.id),[a.id]);
  assert.equal(store.listDocuments({hasConfirmedEvidence:true,search:'Beta'}).total,0);
  assert.deepEqual(store.listDocuments({hasConfirmedEvidence:false}).items.map(d=>d.id),[b.id]);
  store.deleteEvidence(item.id);
  const page = store.listDocuments({hasConfirmedEvidence:false,limit:1});
  assert.equal(page.items.length,1);
  assert.equal(page.total,2);
});

test('文献库按论文统计确认覆盖，先应用全文、标签与项目范围，再筛选证据和分页', async t => {
  const {store,a,b,p} = setup(t);
  const {validateCall} = await import('../desktop/ipc-validation.mjs');
  const options = {includeEvidenceCounts:true,metadataOnly:true,limit:1};
  assert.doesNotThrow(() => validateCall('listDocuments', [{includeEvidenceCounts:true}]));
  assert.throws(() => validateCall('listDocuments', [{includeEvidenceCounts:1}]));
  assert.throws(() => store.listDocuments({includeEvidenceCounts:'true'}));
  const first = evidence(store,a.id);
  const second = evidence(store,a.id,'result','12 ms');
  store.saveEvidence({documentId:b.id,page:1,text:'Draft',field:'method',value:'draft',confirmed:false});
  store.addDocument({id:'c',sha256:'hash-c',title:'Gamma',fileName:'c.pdf'});
  const browse = extra => store.listDocuments({...options,...extra});
  assert.equal('evidenceCounts' in store.listDocuments(),false);
  assert.deepEqual(browse({offset:2}).evidenceCounts,{withConfirmed:1,withoutConfirmed:2});
  const filtered = browse({projectId:p.id,hasConfirmedEvidence:false});
  assert.deepEqual(filtered.evidenceCounts,{withConfirmed:1,withoutConfirmed:1});
  assert.equal(filtered.total,1);
  assert.equal(filtered.items[0].id,b.id);
  assert.deepEqual(browse({search:'Alpha',fullText:'retrieval'}).evidenceCounts,{withConfirmed:1,withoutConfirmed:0});
  assert.deepEqual(browse({tag:'absent'}).evidenceCounts,{withConfirmed:0,withoutConfirmed:0});
  store.deleteEvidence(first.id);
  assert.equal(browse({}).evidenceCounts.withConfirmed,1);
  store.deleteEvidence(second.id);
  const empty = browse({hasConfirmedEvidence:true});
  assert.equal(empty.total,0);
  assert.deepEqual(empty.evidenceCounts,{withConfirmed:0,withoutConfirmed:3});
});
