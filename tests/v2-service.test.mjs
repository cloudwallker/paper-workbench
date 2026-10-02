import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp,readFile,writeFile,mkdir,rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { createStore } from '../desktop/store.mjs';
import { createPaperService } from '../desktop/main.mjs';
import { validateCall } from '../desktop/ipc-validation.mjs';

async function setup(t) {
  const directory=await mkdtemp(path.join(os.tmpdir(),'paper-v2-service-'));
  const store=createStore(path.join(directory,'research.db'));t.after(async()=>{store.close();await rm(directory,{recursive:true,force:true});});
  const bytes=Buffer.from('%PDF-1.7\nsynthetic-original'); const sha=createHash('sha256').update(bytes).digest('hex');
  await mkdir(path.join(directory,'documents'));await writeFile(path.join(directory,'documents',sha+'.pdf'),bytes);
  const d=store.addDocument({id:sha,sha256:sha,title:'Paper',fileName:'paper.pdf',pageCount:1,pages:[{page:1,text:'Retrieval costs 12 ms on CPU. The GPU result is not reported.'}]});
  const p=store.createProject({name:'Cost',question:'Latency?'});store.addToProject(p.id,[d.id]);
  const vault={get:()=>'',has:()=>false,encryptionAvailable:()=>true};
  return {directory,store,d,p,vault};
}

test('第二版：问答仅发送授权片段，原文回答与背景分开并保存成本',async t=>{
  const {directory,store,d,vault}=await setup(t); const requests=[];
  const server=http.createServer(async(req,res)=>{let raw='';for await(const part of req)raw+=part; const body=JSON.parse(raw);const input=JSON.parse(body.messages[1].content);requests.push(input);res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify({answer:'12 ms on CPU',background:'仅背景补充',sourceIds:[input.sources[0].id]})}}],usage:{prompt_tokens:20,completion_tokens:10}}));});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  store.saveSettings({baseUrl:`http://127.0.0.1:${server.address().port}/v1`,model:'fixture',inputPrice:1,outputPrice:2});
  const service=createPaperService({store,vault,dataDir:directory});
  assert.equal(typeof service.askEvidence,'function');
  const result=await service.askEvidence(d.id,{question:'How much latency?',text:'Retrieval costs 12 ms on CPU.',page:1,consent:true});
  assert.equal(result.answer,'12 ms on CPU'); assert.equal(result.background,'仅背景补充');assert.equal(requests.length,1);
  assert.equal(requests[0].sources[0].text,'Retrieval costs 12 ms on CPU.');
  assert.equal(JSON.stringify(requests).includes('GPU result'),false);
  assert.equal(store.listAnswers(d.id).length,1);assert.equal(store.listRequests().length,1);
  await assert.rejects(service.askEvidence(d.id,{question:'q',text:'fabricated selection',page:1,consent:true}));assert.equal(requests.length,1);
  await assert.rejects(service.askEvidence(d.id,{question:'q',consent:false}));assert.equal(requests.length,1);
});

test('第二版：问答未知引文拒绝，已返回用量仍记账，不把背景当原文',async t=>{
  const {directory,store,d,vault}=await setup(t);
  store.saveSettings({baseUrl:'http://localhost:1234/v1',model:'fixture',inputPrice:0,outputPrice:0});
  const service=createPaperService({store,vault,dataDir:directory,provider:{answerEvidence:async()=>({answer:'invented',background:'',sourceIds:['foreign'],cost:0.2,usage:{inputTokens:20,outputTokens:10}})}});
  assert.equal(typeof service.askEvidence,'function');
  await assert.rejects(service.askEvidence(d.id,{question:'Latency?',consent:true}));
  assert.equal(store.listAnswers(d.id).length,0);assert.equal(store.listRequests().at(-1).cost,0.2);
});

test('第二版：固定IPC验证新方法、裁图、范围及规则参数',()=>{
  assert.doesNotThrow(()=>validateCall('searchDocument',['a','cost']));
  assert.doesNotThrow(()=>validateCall('askEvidence',['a',{question:'cost?',page:1,text:'cost',consent:true}]));
  assert.throws(()=>validateCall('askEvidence',['../../secret',{question:'q',consent:true}]));
  assert.throws(()=>validateCall('saveEvidence',[{documentId:'a',page:1,text:'x',field:'method',value:'v',crop:'data:text/html;base64,AAAA'}]));
  assert.throws(()=>validateCall('updateProject',['a',{groupingRules:{by:['not-a-rule']}}]));
});

test('第二版：备份数据库一致且无凭据，诊断无个人路径/原文/密钥',async t=>{
  const {directory,store,d,vault}=await setup(t); const target=path.join(directory,'backup-target');await mkdir(target);
  await writeFile(path.join(directory,'credentials.json'),'private-secret-marker');
  const output=path.join(directory,'diagnostics.json');
  const service=createPaperService({store,vault,dataDir:directory,dialog:{showOpenDialog:async()=>({canceled:false,filePaths:[target]}),showSaveDialog:async()=>({canceled:false,filePath:output})}});
  assert.equal(typeof service.exportBackup,'function');
  // Backups inside the profile are refused to avoid recursive/self-copy corruption.
  await assert.rejects(service.exportBackup());
  const external=await mkdtemp(path.join(os.tmpdir(),'paper-v2-backup-'));t.after(()=>rm(external,{recursive:true,force:true}));
  const backupService=createPaperService({store,vault,dataDir:directory,dialog:{showOpenDialog:async()=>({canceled:false,filePaths:[external]})}});
  const backup=await backupService.exportBackup();assert.equal(backup.cancelled,false);
  const snapshot=createStore(path.join(external,backup.fileName,'research.db'));assert.equal(snapshot.getDocument(d.id).title,'Paper');snapshot.close();
  await service.exportDiagnostics();const raw=await readFile(output,'utf8');assert.equal(raw.includes(directory),false);assert.equal(raw.includes('private-secret-marker'),false);assert.equal(raw.includes('Retrieval costs'),false);
});

test('第二版：列表只传元数据，任务详情按需提供完整来源',async t=>{
  const {directory,store,d,p,vault}=await setup(t);const service=createPaperService({store,vault,dataDir:directory});
  const list=await service.listDocuments();assert.deepEqual(list.items[0].pages,[]);assert.equal(list.items[0].hasText,true);
  const task=store.createTask({projectId:p.id,mode:'evidence'});
  const summaries=await service.listTasks();assert.equal(summaries[0].sources,undefined);
  assert.equal((await service.getTask(task.id)).sources[d.id][0].text.includes('12 ms'),true);
});

test('第二版：导出优先保留人工定稿，并冻结原始证据版本、坐标及印刷页码',async t=>{
  const {directory,store,d,p,vault}=await setup(t);
  const ev=store.saveEvidence({documentId:d.id,page:1,pageLabel:'iii',rect:[.1,.2,.3,.4],text:'Original frozen quote',field:'result',value:'12 ms',confirmed:true});
  const task=store.createTask({projectId:p.id,mode:'evidence'});
  store.saveJob(task.id,d.id,{status:'done',result:{cells:[{field:'result',value:'12 ms',status:'supported',sourceIds:[`ev:${ev.id}:r1`]}]}});
  store.saveDraft(task.id,'USER FINAL','manual');store.saveDraft(task.id,'NEW MODEL','model-review');
  store.saveEvidence({...ev,text:'Current revised quote',value:'13 ms'});
  const output=path.join(directory,'export.md');const service=createPaperService({store,vault,dataDir:directory,dialog:{showSaveDialog:async()=>({canceled:false,filePath:output})}});
  await service.exportTask(task.id,'markdown');const raw=await readFile(output,'utf8');
  assert.match(raw,/USER FINAL/);assert.doesNotMatch(raw,/NEW MODEL/);assert.match(raw,/Original frozen quote/);assert.doesNotMatch(raw,/Current revised quote/);assert.match(raw,/iii/);assert.match(raw,/0\.1, 0\.2, 0\.3, 0\.4/);
});

test('第二版：暂停综述的完成段落可导出且明确不代表全局完成',async t=>{
  const {directory,store,d,p,vault}=await setup(t);const task=store.createTask({projectId:p.id,mode:'evidence'});
  const source=task.sources[d.id][0],step={id:'leaf-1',kind:'leaf',status:'done',input:{sourceIds:[source.id]},inputHash:'fixed',attempts:1,attemptHistory:[{requestId:'partial-request',status:'done',cost:.02}],cost:.02,output:{paragraphs:[{text:'Partial supported statement',sourceIds:[source.id]}]}};
  store.createReviewRun({taskId:task.id,snapshot:{...task,originalSources:{[source.id]:source}},groups:[],settings:{},budgetUsd:1,steps:[step],status:'paused'});
  const output=path.join(directory,'partial.md');const service=createPaperService({store,vault,dataDir:directory,dialog:{showSaveDialog:async()=>({canceled:false,filePath:output})}});
  await service.exportTask(task.id,'markdown');const raw=await readFile(output,'utf8');assert.match(raw,/Partial supported statement/);assert.match(raw,/全局综述尚未完成/);assert.match(raw,/Retrieval costs/);
});

test('第二版：问答拒绝无来源事实，证据不足说明可保存且保留费用',async t=>{
  const {directory,store,d,vault}=await setup(t);store.saveSettings({baseUrl:'http://localhost:1234/v1',model:'fixture',inputPrice:1,outputPrice:1});
  let answer='The accuracy is 99%.';
  const service=createPaperService({store,vault,dataDir:directory,provider:{answerEvidence:async()=>({answer,background:'',sourceIds:[],cost:.04})}});
  await assert.rejects(service.askEvidence(d.id,{question:'Accuracy?',consent:true}));assert.equal(store.listAnswers(d.id).length,0);assert.equal(store.listRequests().at(-1).cost,.04);
  answer='证据不足：本次片段未报告准确率。';await service.askEvidence(d.id,{question:'Accuracy?',consent:true});assert.equal(store.listAnswers(d.id).length,1);
});

test('第二版：后段和跨块选区引用真实来源块，不借用第一页首块',async t=>{
  const {directory,store,d,vault}=await setup(t);store.savePages(d.id,[{page:1,text:'x'.repeat(3990)+'CROSS CHUNK SELECTION '+ 'y'.repeat(10)+'LATER SELECTED TEXT'}],1);
  store.saveSettings({baseUrl:'http://localhost:1234/v1',model:'fixture',inputPrice:0,outputPrice:0});let sent;
  const service=createPaperService({store,vault,dataDir:directory,provider:{answerEvidence:async(_s,input)=>{sent=input.sources;return {answer:'Quoted selection',background:'',sourceIds:sent.map(s=>s.id),cost:0};}}});
  await service.askEvidence(d.id,{question:'Explain',text:'LATER SELECTED TEXT',page:1,consent:true});assert.deepEqual(sent.map(s=>s.id),[`${d.id}:p1:c1`]);assert.equal(sent[0].text,'LATER SELECTED TEXT');
  await service.askEvidence(d.id,{question:'Explain',text:'CROSS CHUNK SELECTION',page:1,consent:true});assert.deepEqual(sent.map(s=>s.id),[`${d.id}:p1:c0`,`${d.id}:p1:c1`]);assert.equal(sent.map(s=>s.text).join(''),'CROSS CHUNK SELECTION');
});

test('第二版：刷新拒绝预览后改变的项目范围，不创建或发送额外任务',async t=>{
  const {directory,store,p,vault}=await setup(t),task=store.createTask({projectId:p.id,mode:'evidence'}),revision=store.getProject(p.id).revision;
  const service=createPaperService({store,vault,dataDir:directory});store.updateProject(p.id,{question:'Changed question'});
  await assert.rejects(service.refreshTask(task.id,{expectedProjectRevision:revision}),/重新预览/);assert.equal(store.listTasks().length,1);
});
