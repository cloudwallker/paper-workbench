import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../desktop/store.mjs';
import { createQueue } from '../desktop/queue.mjs';
import { FIELDS } from '../desktop/domain.mjs';

function setup(count = 1, long = false) {
  const store = createStore(':memory:');
  const project = store.createProject({ name: 'Research', question: 'What method?' });
  const ids = Array.from({ length: count }, (_, i) => store.addDocument({ id: `doc-${i}`, sha256: `hash-${i}`, title: `Paper ${i}`, fileName: `${i}.pdf`, pageCount: 1, pages: [{ page: 1, text: long ? 'abc '.repeat(7000) : 'Method A evaluated on Dataset A.' }] }).id);
  store.addToProject(project.id, ids);
  return { store, project, ids };
}
function response(sources, cost = 0.001) {
  return { cells: FIELDS.map(f => ({ field: f.key, value: f.key === 'method' ? 'Method A' : '', status: f.key === 'method' ? 'supported' : 'not_reported', sourceIds: f.key === 'method' ? [sources[0].id] : [], condition: '' })), cost, usage: { inputTokens: 100, outputTokens: 100 } };
}
const settings = { baseUrl: 'http://localhost:1234/v1', model: 'test', inputPrice: 1, outputPrice: 1 };

test('137篇离线整理全部处理，不受并发或分页影响', async () => {
  const { store, project } = setup(137);
  const task = store.createTask({ projectId: project.id, mode: 'evidence' });
  const queue = createQueue(store, {});
  await queue.start(task.id);
  const done = store.getTask(task.id);
  assert.equal(done.coverage.total, 137); assert.equal(done.coverage.done, 137); assert.equal(done.status, 'done');
  store.close();
});

test('预算包含当前请求估计，触及预算后不派发下一篇', async () => {
  const { store, project } = setup(3);
  let calls = 0;
  const provider = { estimateCost: () => 0.6, extractFields: async (_s, input) => { calls++; return response(input.sources, 0.6); } };
  const task = store.createTask({ projectId: project.id, mode: 'model', settings, budgetUsd: 1 });
  const queue = createQueue(store, { provider, getCredential: () => '' });
  await queue.start(task.id);
  assert.equal(calls, 1); assert.equal(store.getTask(task.id).status, 'paused');
  assert.equal(store.getTask(task.id).coverage.done, 1);
  assert.equal(store.getTask(task.id).totalCost, 0.6);
  await queue.resume(task.id, { budgetUsd: 3 });
  assert.equal(calls, 3); assert.equal(store.getTask(task.id).status, 'done');
  store.close();
});

test('长文档失败保留已完成块，明确重试后只续后续块', async () => {
  const { store, project } = setup(1, true);
  let calls = 0;
  const provider = { estimateCost: () => 0.001, extractFields: async (_s, input) => {
    calls++; if (calls === 2) throw Object.assign(new Error('HTTP 429'), { uncertain: false });
    return response(input.sources);
  } };
  const task = store.createTask({ projectId: project.id, mode: 'model', settings, budgetUsd: 2 });
  const queue = createQueue(store, { provider, getCredential: () => '' });
  await queue.start(task.id);
  assert.equal(store.getTask(task.id).items[0].nextChunk, 1);
  assert.equal(store.getTask(task.id).items[0].status, 'failed');
  await queue.resume(task.id, { retryFailed: true });
  assert.equal(store.getTask(task.id).status, 'done');
  assert.equal(calls, 4); // 三块成功 + 第二块一次429，第一块不会重发。
  assert.equal(store.getTask(task.id).items[0].nextChunk, 3);
  store.close();
});

test('中断后结果未知不自动重试，需显式接受重试', async () => {
  const { store, project, ids } = setup();
  const task = store.createTask({ projectId: project.id, mode: 'model', settings, budgetUsd: 2 });
  store.setTaskStatus(task.id, 'running'); store.saveJob(task.id, ids[0], { status: 'running' });
  let calls = 0;
  const queue = createQueue(store, { provider: { estimateCost: () => 0.001, extractFields: async (_s, input) => { calls++; return response(input.sources); } }, getCredential: () => '' });
  queue.recover(); await queue.start(task.id);
  assert.equal(calls, 0); assert.equal(store.getTask(task.id).items[0].status, 'unknown');
  await queue.resume(task.id, { retryUnknown: true });
  assert.equal(calls, 1); assert.equal(store.getTask(task.id).status, 'done');
  store.close();
});

test('外部请求执行期间人工修订，返回结果过期而人工稿保留', async () => {
  const { store, project, ids } = setup();
  let entered, release;
  const started = new Promise(resolve => { entered = resolve; });
  const blocker = new Promise(resolve => { release = resolve; });
  const queue = createQueue(store, { provider: { estimateCost: () => 0.001, extractFields: async (_s, input) => { entered(); await blocker; return response(input.sources); } }, getCredential: () => '' });
  const task = store.createTask({ projectId: project.id, mode: 'model', settings, budgetUsd: 2 });
  const execution = queue.start(task.id); await started;
  const ev = store.saveEvidence({ documentId: ids[0], page: 1, field: 'method', text: 'Method B', value: 'Method B', confirmed: true });
  release(); await execution;
  assert.equal(store.getTask(task.id).items[0].status, 'obsolete');
  assert.equal(store.getTask(task.id).stale, true); assert.equal(store.getEvidence(ev.id).value, 'Method B');
  store.close();
});

test('修订另一篇已完成论文后拒绝在途旧结果，保留费用且停止后续请求', async t => {
  const { store, project, ids } = setup(3);
  t.after(() => store.close());
  let entered, release;
  const started = new Promise(resolve => { entered = resolve; });
  const blocker = new Promise(resolve => { release = resolve; });
  const sent = [];
  const provider = { estimateCost: () => 0.001, extractFields: async (_s, input) => {
    sent.push(input.sources[0].id);
    if (sent.length === 2) { entered(); await blocker; }
    return response(input.sources);
  } };
  const task = store.createTask({ projectId: project.id, mode: 'model', settings, budgetUsd: 2 });
  const queue = createQueue(store, { provider });
  const execution = queue.start(task.id);
  await started;
  store.saveEvidence({ documentId: ids[0], page: 1, field: 'method', text: 'Corrected source', value: 'Corrected method', confirmed: true });
  release();
  await execution;
  const saved = store.getTask(task.id);
  assert.equal(saved.stale, true);
  assert.equal(saved.status, 'paused');
  assert.deepEqual(sent, ['doc-0:p1:c0', 'doc-1:p1:c0']);
  assert.equal(saved.totalCost, 0.002);
  assert.equal(saved.items[0].status, 'done');
  assert.equal(saved.items[1].status, 'obsolete');
  assert.equal(saved.items[1].result, null);
  assert.deepEqual(saved.items[1].outputs, []);
  assert.equal(saved.items[1].nextChunk, 0);
  assert.equal(saved.items[1].cost, 0.001);
  assert.equal(saved.items[2].status, 'pending');
  assert.equal(saved.items[2].cost, 0);
  await assert.rejects(queue.resume(task.id), /材料已修订/);
  queue.cancel(task.id);
  const cancelled = store.getTask(task.id);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.items[2].status, 'cancelled');
  assert.equal(cancelled.coverage.cancelled, 1);
  assert.equal(cancelled.totalCost, 0.002);
});

test('等待凭据时任务过期，不发送尚未发出的请求或记为外部调用', async t => {
  const { store, project, ids } = setup(3);
  t.after(() => store.close());
  let entered, release, reads = 0;
  const started = new Promise(resolve => { entered = resolve; });
  const blocker = new Promise(resolve => { release = resolve; });
  const sent = [];
  const task = store.createTask({ projectId: project.id, mode: 'model', settings, budgetUsd: 2 });
  const queue = createQueue(store, {
    provider: { estimateCost: () => 0.001, extractFields: async (_s, input) => { sent.push(input.sources[0].id); return response(input.sources); } },
    getCredential: async () => { if (++reads === 2) { entered(); await blocker; } return ''; },
  });
  const execution = queue.start(task.id);
  await started;
  store.saveEvidence({ documentId: ids[0], page: 1, field: 'method', text: 'Corrected source', value: 'Corrected method', confirmed: true });
  release();
  await execution;
  const saved = store.getTask(task.id);
  assert.deepEqual(sent, ['doc-0:p1:c0']);
  assert.equal(saved.status, 'paused');
  assert.equal(saved.stale, true);
  assert.equal(saved.totalCost, 0.001);
  assert.equal(saved.items[1].status, 'pending');
  assert.equal(saved.items[1].cost, 0);
  assert.equal(saved.items[1].result, null);
  assert.equal(saved.items[2].status, 'pending');
});

test('暂停保留在途已完成结果但不启动下一块，恢复继续', async () => {
  const { store, project } = setup(1, true);
  let calls = 0, entered, release;
  const started = new Promise(r => { entered = r; }); const blocker = new Promise(r => { release = r; });
  const queue = createQueue(store, { provider: { estimateCost: () => 0.001, extractFields: async (_s, input) => { calls++; if (calls === 1) { entered(); await blocker; } return response(input.sources); } }, getCredential: () => '' });
  const task = store.createTask({ projectId: project.id, mode: 'model', settings, budgetUsd: 2 });
  const execution = queue.start(task.id); await started; queue.pause(task.id); release(); await execution;
  assert.equal(calls, 1); assert.equal(store.getTask(task.id).items[0].nextChunk, 1);
  assert.equal(store.getTask(task.id).status, 'paused');
  await queue.resume(task.id); assert.equal(calls, 3); assert.equal(store.getTask(task.id).status, 'done');
  store.close();
});

test('未知请求保留估计费用预留，原预算不足时明确重试也不再发送',async t=>{
  const {store,project}=setup();t.after(()=>store.close());let calls=0;
  const queue=createQueue(store,{provider:{estimateCost:()=>.6,extractFields:async(_s,input)=>{calls++;if(calls===1)throw Object.assign(new Error('network lost'),{uncertain:true});return response(input.sources,.6);}}});
  const task=store.createTask({projectId:project.id,mode:'model',settings,budgetUsd:1});await queue.start(task.id);
  await queue.resume(task.id,{retryUnknown:true});assert.equal(calls,1);assert.equal(store.getTask(task.id).status,'paused');assert.equal(store.getTask(task.id).reservedEstimatedCostUsd,.6);
  await queue.resume(task.id,{budgetUsd:2});assert.equal(calls,2);assert.equal(store.getTask(task.id).totalCost,.6);assert.equal(store.getTask(task.id).reservedEstimatedCostUsd,.6);
});

test('请求收据和任务检查点原子提交，故障回滚不会留下已记账未保存的中间状态',t=>{
  const {store,project,ids}=setup();t.after(()=>store.close());const task=store.createTask({projectId:project.id,mode:'model',settings,budgetUsd:2});
  store.saveJob(task.id,ids[0],{status:'running'});store.saveRequest('atomic-request',{kind:'extraction',taskId:task.id,status:'sending',estimate:.6});
  const original=store.saveRequest;store.saveRequest=(...args)=>{original(...args);throw new Error('Injected before commit');};
  const result=response([{id:`${ids[0]}:p1:c0`}],.6),patch={status:'done',nextChunk:1,cost:.6,outputs:[result],result:{cells:result.cells}},receipt={id:'atomic-request',snapshot:{kind:'extraction',taskId:task.id,status:'received',cost:.6}};
  assert.throws(()=>store.saveJob(task.id,ids[0],patch,receipt),/Injected/);
  assert.equal(store.listRequests()[0].status,'sending');assert.equal(store.getTask(task.id).totalCost,0);assert.equal(store.getTask(task.id).items[0].status,'running');
  store.saveRequest=original;store.saveJob(task.id,ids[0],patch,receipt);assert.equal(store.listRequests()[0].status,'received');assert.equal(store.getTask(task.id).totalCost,.6);assert.equal(store.getTask(task.id).items[0].nextChunk,1);
});
