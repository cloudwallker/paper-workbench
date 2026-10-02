import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createStore } from '../desktop/store.mjs';
import * as realProvider from '../desktop/provider.mjs';
const repositoryModule = await import('../desktop/review-store.mjs').catch(error => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return {};
  throw error;
});
const workflowModule = await import('../desktop/review-workflow.mjs').catch(error => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return {};
  throw error;
});
const { createReviewRepository } = repositoryModule;
const { createReviewWorkflow, reviewBudgetStatus } = workflowModule;
const settings = { baseUrl: 'http://127.0.0.1:1234/v1', model: 'controlled-review', inputPrice: 1, outputPrice: 1 };

async function library(t, count = 3, extras = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'paper-v2-review-'));
  const filename = path.join(directory, 'research.db');
  const store = createStore(filename), db = new DatabaseSync(filename);
  Object.assign(store, createReviewRepository(db, store));
  t.after(async () => { db.close(); store.close(); await rm(directory, { recursive: true, force: true }); });
  store.saveSettings(settings);
  const project = store.createProject({ name: '分层综述', question: '条件如何影响结果？' });
  const ids = Array.from({ length: count }, (_, index) => store.addDocument({ id: `paper-${index}`, sha256: `sha-${index}`, title: `论文 ${index}`, fileName: `${index}.pdf`, pageCount: 1, pages: [{ page: 1, text: `原始证据 ${index}：数据集 A，条件同一设置。` }] }).id);
  store.addToProject(project.id, ids);
  const task = store.createTask({ projectId: project.id, mode: 'evidence' });
  for (const [index, id] of ids.entries()) store.saveJob(task.id, id, { status: 'done', result: { cells: [
    { field: 'result', status: 'supported', value: `结果 ${index}`, condition: '同一设置', sourceIds: [`${id}:p1:c0`] },
    { field: 'limitation', status: 'not_reported', value: '', condition: '', sourceIds: [] },
  ] } });
  store.setTaskStatus(task.id, 'done');
  const getTask = store.getTask;
  store.getTask = id => ({ ...getTask(id), ...(id === task.id ? extras : {}) });
  return { store, db, filename, directory, task: store.getTask(task.id), project, ids, getTask };
}
function provider(calls, { estimate = 0.01, cost = 0.01, handle } = {}) {
  return { estimateCost: () => estimate, async synthesize(config, input, options) {
    calls.push(structuredClone(input));
    if (handle) return handle(config, input, options, calls.length);
    return { paragraphs: [{ text: '有条件的证据归纳；缺口与分歧需复核。', sourceIds: input.sourceIds }], cost, usage: { inputTokens: 100, outputTokens: 40 } };
  } };
}
function gate() {
  let entered, release;
  return { entered: new Promise(resolve => { entered = resolve; }), blocked: new Promise(resolve => { release = resolve; }), enter: () => entered(), release: () => release() };
}

test('运行仓库在二十次持久化重启后保留用量，并把发送中的请求标为未知', async t => {
  assert.equal(typeof createReviewRepository, 'function', '需要可恢复的独立综述仓库');
  const { store, filename, task } = await library(t, 1);
  const run = store.createReviewRun({ taskId: task.id, snapshot: task, settings, groups: [], budgetUsd: 2, steps: [
    { id: 'leaf-a', kind: 'leaf', groupId: 'a', level: 0, inputHash: 'hash-a', input: { question: task.question, cells: [], sourceIds: [] }, status: 'sending', requestId: 'request-one', attempts: 1, cost: 0.2, usage: { inputTokens: 120, outputTokens: 30 }, attemptHistory: [{ requestId: 'request-one', status: 'sending', cost: 0.2, usage: { inputTokens: 120, outputTokens: 30 } }] },
  ] });
  for (let restart = 0; restart < 20; restart++) {
    const reopenedDb = new DatabaseSync(filename);
    const reopened = createReviewRepository(reopenedDb, store);
    reopened.recoverReviewRuns();
    const saved = reopened.getReviewRun(run.id);
    assert.equal(saved.status, 'paused');
    assert.equal(saved.steps[0].status, 'unknown');
    assert.equal(saved.steps[0].requestId, 'request-one');
    assert.equal(saved.steps[0].attempts, 1);
    assert.equal(saved.totalCost, 0.2);
    assert.deepEqual(saved.steps[0].usage, { inputTokens: 120, outputTokens: 30 });
    reopenedDb.close();
  }
  assert.throws(() => store.saveReviewRun(run.id, { snapshot: { documentIds: [] } }), /冻结/);
});

test('真实规则分组完成后还会跨组综合，所有层引用原始证据并回取原片段', async t => {
  const extras = { groupingRules: { by: ['topic'] }, paperMetadata: { 'paper-0': { topic: '检索' }, 'paper-1': { topic: '检索' }, 'paper-2': { topic: '推理' } } };
  const { store, task } = await library(t, 3, extras);
  const manual = store.saveDraft(task.id, '已写人工稿');
  const calls = [], journal = [];
  const workflow = createReviewWorkflow(store, { provider: provider(calls), journal: async entry => journal.push(entry) });
  const draft = await workflow.generate(task.id, true, 2);
  const run = store.listReviewRuns(task.id)[0];
  assert.equal(run.status, 'done');
  assert.equal(run.groups.length, 2);
  assert.ok(run.steps.some(step => step.kind === 'global'), '独立组归纳不是全局完成');
  assert.ok(calls.length >= 3);
  const expected = ['paper-0:p1:c0', 'paper-1:p1:c0', 'paper-2:p1:c0'];
  assert.deepEqual([...new Set(calls.flatMap(input => input.sourceIds))].sort(), expected);
  for (const input of calls) {
    assert.ok(input.sources?.every(source => expected.includes(source.id) && source.text.includes('原始证据')));
    assert.ok(input.cells.every(cell => cell.sourceIds.every(id => expected.includes(id))));
  }
  assert.match(draft.text, /全局综述/);
  assert.match(draft.text, /未报告/);
  assert.match(draft.text, /分歧/);
  assert.ok(expected.every(id => draft.text.includes(id)));
  assert.equal(store.listDrafts(task.id).find(value => value.id === manual.id).text, '已写人工稿');
  assert.equal(journal.at(-1).status, 'saved');
  assert.equal(journal.some(entry => 'input' in entry || 'paragraphs' in entry), false, '兼容账本不写原文或响应');
});

test('预算暂停后只续未完成组，每次实际费用与请求次数持久保存', async t => {
  const { store, task, ids } = await library(t, 3, { groupingRules: { by: ['topic'] }, paperMetadata: Object.fromEntries([0, 1, 2].map(index => [`paper-${index}`, { topic: `主题 ${index}` }])) });
  const calls = [], workflow = createReviewWorkflow(store, { provider: provider(calls, { estimate: 0.6, cost: 0.6 }) });
  await assert.rejects(workflow.generate(task.id, true, 1.2), error => error.code === 'REVIEW_BUDGET' && !!error.runId && error.recoverable);
  const paused = store.listReviewRuns(task.id)[0];
  assert.equal(paused.totalCost, 1.2);
  assert.equal(paused.steps.filter(step => step.status === 'done').length, 2);
  const draft = await workflow.resume(paused.id, { budgetUsd: 10 });
  const done = store.getReviewRun(paused.id);
  assert.ok(draft.id);
  assert.equal(done.status, 'done');
  assert.equal(done.steps.filter(step => step.kind === 'leaf').length, ids.length);
  assert.ok(done.steps.every(step => step.attempts === 1));
  assert.equal(done.totalCost, done.steps.length * 0.6);
});

test('未知调用只在明确retryUnknown后重发，普通恢复不收费', async t => {
  const { store, task } = await library(t, 1);
  const calls = [], workflow = createReviewWorkflow(store, { provider: provider(calls, { handle: (_config, input, _options, count) => {
    if (count === 1) throw Object.assign(new Error('连接中断'), { uncertain: true });
    return { paragraphs: [{ text: '恢复后的有来源综述', sourceIds: input.sourceIds }], cost: 0.2, usage: { inputTokens: 100, outputTokens: 20 } };
  } }) });
  await assert.rejects(workflow.generate(task.id, true, 2), error => error.code === 'REVIEW_UNKNOWN');
  const run = store.listReviewRuns(task.id)[0];
  await assert.rejects(workflow.resume(run.id), error => error.code === 'REVIEW_UNKNOWN');
  assert.equal(calls.length, 1);
  const draft = await workflow.resume(run.id, { retryUnknown: true });
  assert.ok(draft.id);
  const saved = store.getReviewRun(run.id);
  assert.equal(saved.steps[0].attempts, 2);
  assert.equal(saved.steps[0].attemptHistory[0].status, 'unknown');
  assert.equal(new Set(saved.steps[0].attemptHistory.map(attempt => attempt.requestId)).size, 2);
  assert.equal(saved.totalCost, 0.2);
  assert.equal(saved.hasUnknownBilling, true);
});

test('在途另一篇材料修订后保留费用并拒绝旧输出', async t => {
  const { store, task, ids } = await library(t, 2);
  const blocker = gate(), calls = [];
  const workflow = createReviewWorkflow(store, { provider: provider(calls, { handle: async (_config, input) => {
    blocker.enter(); await blocker.blocked;
    return { paragraphs: [{ text: '不可保存旧结论', sourceIds: input.sourceIds }], cost: 0.4, usage: { inputTokens: 50, outputTokens: 20 } };
  } }) });
  const execution = workflow.generate(task.id, true, 2);
  await blocker.entered;
  store.saveEvidence({ documentId: ids[1], page: 1, field: 'method', text: '人工校正', value: '新方法' });
  blocker.release();
  await assert.rejects(execution, error => error.code === 'REVIEW_STALE');
  const run = store.listReviewRuns(task.id)[0];
  assert.equal(run.totalCost, 0.4);
  assert.equal(run.steps[0].status, 'obsolete');
  assert.equal(run.steps[0].output, null);
  assert.equal(store.listDrafts(task.id).length, 0);
});

test('暂停和取消只阻止未发送步骤，在途成功检查点仍可恢复', async t => {
  const { store, task } = await library(t, 2, { groupingRules: { by: ['topic'] }, paperMetadata: { 'paper-0': { topic: 'A' }, 'paper-1': { topic: 'B' } } });
  const blocker = gate(), calls = [];
  const workflow = createReviewWorkflow(store, { provider: provider(calls, { handle: async (_config, input, options, count) => {
    if (count === 1) { blocker.enter(); await blocker.blocked; assert.equal(options.signal?.aborted, false); }
    return { paragraphs: [{ text: '保留在途结果', sourceIds: input.sourceIds }], cost: 0.1, usage: { inputTokens: 10, outputTokens: 10 } };
  } }) });
  const execution = workflow.generate(task.id, true, 2);
  await blocker.entered;
  const runId = store.listReviewRuns(task.id)[0].id;
  workflow.pause(runId);
  workflow.cancel(runId);
  blocker.release();
  await assert.rejects(execution, error => error.code === 'REVIEW_CANCELLED');
  const cancelled = store.getReviewRun(runId);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.steps[0].status, 'done');
  assert.equal(calls.length, 1);
  await workflow.resume(runId);
  assert.equal(store.getReviewRun(runId).status, 'done');
  assert.equal(store.getReviewRun(runId).steps[0].attempts, 1);
});

test('等待发送账本时材料修订，不把尚未派发请求记作未知收费', async t => {
  const { store, task, ids } = await library(t, 1);
  const blocker = gate(), calls = [];
  const workflow = createReviewWorkflow(store, { provider: provider(calls), journal: async entry => {
    if (entry.status === 'sending') { blocker.enter(); await blocker.blocked; }
  } });
  const execution = workflow.generate(task.id, true, 2);
  await blocker.entered;
  store.saveEvidence({ documentId: ids[0], page: 1, field: 'method', text: '在等待账本时校正', value: '校正方法' });
  blocker.release();
  await assert.rejects(execution, error => error.code === 'REVIEW_STALE');
  const run = store.listReviewRuns(task.id)[0];
  assert.equal(calls.length, 0, '在发送前最后一次异步等待之后必须重新核对冻结输入');
  assert.equal(run.totalCost, 0);
  assert.equal(run.hasUnknownBilling, false);
  assert.equal(run.steps[0].attemptHistory[0].sent, false);
});

test('超长分组标签不会被当作数据库步骤ID，条件完整保留', async t => {
  const label = '完整实验条件'.repeat(200);
  const { store, task, ids } = await library(t, 3, { groupingRules: { by: ['condition'] }, paperMetadata: Object.fromEntries([0, 1, 2].map(index => [`paper-${index}`, { condition: label }])) });
  for (const id of ids) store.saveJob(task.id, id, { result: { cells: [{ field: 'method', value: '长事实'.repeat(9000), status: 'supported', condition: '', sourceIds: [`${id}:p1:c0`] }] } });
  const calls = [];
  const workflow = createReviewWorkflow(store, { provider: provider(calls) });
  await workflow.generate(task.id, true, 10);
  const run = store.listReviewRuns(task.id)[0];
  assert.equal(run.status, 'done');
  assert.ok(run.steps.some(step => step.kind === 'merge'));
  assert.ok(run.steps.every(step => step.id.length <= 200));
  assert.ok(run.steps.filter(step => step.kind === 'leaf').every(step => step.input.context.groupLabel.includes(label)));
  for (const id of ids) assert.equal(run.steps.filter(step => step.kind === 'leaf').flatMap(step => step.input.cells).filter(cell => cell.sourceIds.includes(`${id}:p1:c0`)).map(cell => cell.value).join(''), '长事实'.repeat(9000));
});

test('parentTaskId刷新复用未变组的所有层检查点，只重做受影响组和全局', async t => {
  const { store, task, project, ids, getTask } = await library(t, 4);
  // Configure the real project before taking the parent snapshot.
  store.updateProject(project.id, { groupingRules: { by: ['topic'] } });
  ids.forEach((id, index) => store.setPaperMetadata(project.id, id, { topic: index < 2 ? '不变组' : '修改组' }));
  const parent = store.createTask({ projectId: project.id, mode: 'evidence' });
  for (const id of ids) store.saveJob(parent.id, id, { status: 'done', result: { cells: [{ field: 'method', value: '长事实'.repeat(12000), status: 'supported', condition: '', sourceIds: [`${id}:p1:c0`] }] } });
  store.setTaskStatus(parent.id, 'done');
  const calls = [], workflow = createReviewWorkflow(store, { provider: provider(calls) });
  await workflow.generate(parent.id, true, 10);
  const old = store.listReviewRuns(parent.id)[0];
  assert.ok(old.steps.some(step => step.kind === 'merge'));
  store.saveEvidence({ documentId: ids[3], page: 1, field: 'method', text: '改变原始输入', value: '新方法' });
  const next = store.refreshTask(parent.id);
  store.saveJob(next.id, ids[3], { status: 'done', result: { cells: [{ field: 'method', value: '修改后的方法', status: 'supported', condition: '', sourceIds: [`${ids[3]}:p1:c0`] }] } });
  store.setTaskStatus(next.id, 'done');
  const before = calls.length;
  await workflow.generate(next.id, true, 10);
  const refreshed = store.listReviewRuns(next.id)[0];
  const unchangedGroup = refreshed.groups.find(group => group.documentIds.includes(ids[0]));
  assert.ok(refreshed.steps.filter(step => step.groupId === unchangedGroup.id).every(step => step.reusedFrom), '未变组的合并层也不能再次收费');
  assert.equal(refreshed.steps.find(step => step.id === refreshed.groupRoots[unchangedGroup.id]).cost, 0);
  assert.ok(calls.length > before);
  assert.equal(getTask(task.id).documentIds.length, 4);
});

test('来源校验失败保留已知账单，预算不足时继续不会再次发送', async t => {
  const { store, task } = await library(t, 1);
  const calls = [], workflow = createReviewWorkflow(store, { provider: provider(calls, { estimate: 0.6, handle: () => ({ paragraphs: [{ text: '无法接受的来源', sourceIds: ['foreign-source'] }], cost: 0.6, usage: { inputTokens: 50, outputTokens: 20 } }) }) });
  await assert.rejects(workflow.generate(task.id, true, 1), error => error.code === 'REVIEW_FAILED' && /费用/.test(error.message));
  const run = store.listReviewRuns(task.id)[0];
  assert.equal(run.totalCost, 0.6);
  assert.equal(run.steps[0].output, null);
  assert.deepEqual(run.steps[0].usage, { inputTokens: 50, outputTokens: 20 });
  await assert.rejects(workflow.resume(run.id), error => error.code === 'REVIEW_BUDGET');
  assert.equal(calls.length, 1);
});

for (const count of [3, 10, 50, 100]) test(`${count}篇长输入全部先分片处理，然后完成递归全局归纳`, async t => {
  const { store, task, ids } = await library(t, count);
  for (const id of ids) store.saveJob(task.id, id, { result: { cells: [{ field: 'method', value: '原事实'.repeat(1400), status: 'supported', condition: '同一设置', sourceIds: [`${id}:p1:c0`] }] } });
  const calls = [], workflow = createReviewWorkflow(store, { provider: provider(calls, { handle: (_config, input) => ({ paragraphs: [{ text: '完整分层归纳'.repeat(1100), sourceIds: input.sourceIds }], cost: 0.001, usage: { inputTokens: 100, outputTokens: 40 } }) }) });
  const draft = await workflow.generate(task.id, true, 10);
  const run = store.listReviewRuns(task.id)[0];
  assert.equal(run.status, 'done');
  assert.ok(calls.every(input => JSON.stringify(input).length <= 100000));
  for (const id of ids) assert.equal(run.steps.filter(step => step.kind === 'leaf').flatMap(step => step.input.cells).filter(cell => cell.sourceIds.includes(`${id}:p1:c0`)).map(cell => cell.value).join(''), '原事实'.repeat(1400));
  assert.ok(ids.every(id => draft.text.includes(`${id}:p1:c0`)));
  if (count >= 50) assert.ok(Math.max(...run.steps.map(step => step.level)) >= 2, '需要多个真实合并层而不是将分组正文拼接冒充全局归纳');
});

test('原文回取定位事实数字所在窗口，不能只发送来源块开头', async t => {
  const { store, project, ids } = await library(t, 1);
  const original = '前文背景。'.repeat(400) + 'Dataset B accuracy is 90% under condition Q.' + '后文背景。'.repeat(150);
  store.savePages(ids[0], [{ page: 1, text: original }], 1);
  const task = store.createTask({ projectId: project.id, mode: 'evidence' });
  store.saveJob(task.id, ids[0], { status: 'done', result: { cells: [{ field: 'result', value: '90%', status: 'supported', condition: 'Dataset B, condition Q', sourceIds: [`${ids[0]}:p1:c0`] }] } });
  store.setTaskStatus(task.id, 'done');
  const calls = [], workflow = createReviewWorkflow(store, { provider: provider(calls) });
  const draft = await workflow.generate(task.id, true, 1);
  assert.ok(calls[0].sources[0].text.includes('90%'), '回取需要找到事实附近原文');
  assert.ok(calls[0].sources[0].offset > 1000);
  const run = store.listReviewRuns(task.id)[0];
  assert.equal(run.snapshot.originalSources[`${ids[0]}:p1:c0`].text, original);
  assert.equal(run.steps[0].contextRetrieval.matchedCount, 1);
  assert.match(draft.text, /不能视为全部原文.*核对/);
});

test('同论文其他字段改变时，原来源与事实未变的叶块仍能复用', async t => {
  const { store, task, ids } = await library(t, 1);
  const longMethod = '方法说明'.repeat(15000);
  store.saveJob(task.id, ids[0], { result: { cells: [{ field: 'method', value: longMethod, status: 'supported', condition: '', sourceIds: [`${ids[0]}:p1:c0`] }] } });
  const calls = [], workflow = createReviewWorkflow(store, { provider: provider(calls) });
  await workflow.generate(task.id, true, 3);
  const evidence = store.saveEvidence({ documentId: ids[0], page: 1, field: 'limitation', text: '只评估单一设置', value: '评估范围有限', confirmed: true });
  const next = store.refreshTask(task.id);
  store.saveJob(next.id, ids[0], { status: 'done', result: { cells: [
    { field: 'method', value: longMethod, status: 'supported', condition: '', sourceIds: [`${ids[0]}:p1:c0`] },
    { field: 'limitation', value: evidence.value, status: 'supported', condition: '', sourceIds: [`ev:${evidence.id}:r1`] },
  ] } });
  store.setTaskStatus(next.id, 'done');
  await workflow.generate(next.id, true, 3);
  const updated = store.listReviewRuns(next.id)[0];
  assert.ok(updated.steps.filter(step => step.kind === 'leaf').some(step => step.reusedFrom), '整体论文revision不能让所有未变字段再次收费');
  assert.ok(updated.steps.some(step => step.kind === 'leaf' && !step.reusedFrom && step.input.cells.some(cell => cell.field === 'limitation')));
});

for (const change of ['成员新增', '成员移除', '分组规则', '实验元数据']) test(`生成期间${change}改变，拒绝旧全局结论但保留费用与旧比较分母`, async t => {
  const { store, task, ids, project } = await library(t, 2);
  const blocker = gate(), calls = [];
  const workflow = createReviewWorkflow(store, { provider: provider(calls, { handle: async (_config, input) => {
    blocker.enter(); await blocker.blocked;
    return { paragraphs: [{ text: '旧范围的结论', sourceIds: input.sourceIds }], cost: 0.3, usage: { inputTokens: 50, outputTokens: 20 } };
  } }) });
  const execution = workflow.generate(task.id, true, 2);
  await blocker.entered;
  if (change === '成员新增') {
    const added = store.addDocument({ id: 'new-member', sha256: 'new-sha', title: '新论文', fileName: 'new.pdf', pageCount: 1, pages: [{ page: 1, text: '新材料' }] });
    store.addToProject(project.id, [added.id]);
  } else if (change === '成员移除') store.removeFromProject(project.id, ids[1]);
  else if (change === '分组规则') store.updateProject(project.id, { groupingRules: { by: ['topic'] } });
  else store.setPaperMetadata(project.id, ids[1], { condition: '新实验条件' });
  blocker.release();
  await assert.rejects(execution, error => error.code === 'REVIEW_STALE');
  const run = store.listReviewRuns(task.id)[0];
  assert.equal(run.status, 'obsolete');
  assert.equal(run.totalCost, 0.3);
  assert.equal(run.steps[0].output, null);
  assert.equal(store.getTask(task.id).documentIds.length, 2);
  assert.equal(store.getTask(task.id).scopeChanged, true);
  assert.equal(store.listDrafts(task.id).length, 0);
});

test('真实本地HTTP综述发送原片段和缺口条件，供应商用量进入持久账本', async t => {
  const { store, task } = await library(t, 2, { groupingRules: { by: ['topic'] }, paperMetadata: { 'paper-0': { topic: 'A' }, 'paper-1': { topic: 'B' } } });
  const requests = [];
  const server = http.createServer(async (request, response) => {
    let raw = ''; for await (const chunk of request) raw += chunk;
    const envelope = JSON.parse(raw), input = JSON.parse(envelope.messages[1].content);
    requests.push({ input, authorization: request.headers.authorization });
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ paragraphs: [{ text: '依提供的原始证据保留条件和分歧。', sourceIds: input.sourceIds }] }) } }], usage: { prompt_tokens: 100, completion_tokens: 10 } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  store.saveSettings({ ...settings, baseUrl: `http://127.0.0.1:${server.address().port}/v1` });
  const workflow = createReviewWorkflow(store, { provider: realProvider });
  const draft = await workflow.generate(task.id, true, 1);
  const run = store.listReviewRuns(task.id)[0];
  assert.equal(requests.length, 3);
  assert.ok(requests.every(({ input, authorization }) => !authorization && input.sources.length > 0 && input.context.scope));
  assert.ok(requests[0].input.context.gaps.some(gap => gap.includes('未报告')));
  assert.ok(run.steps.every(step => step.usage.inputTokens === 100 && step.usage.outputTokens === 10));
  assert.ok(Math.abs(run.totalCost - 0.00033) < 1e-10);
  assert.match(draft.text, /全局综述/);
});

test('千篇元数据全部冻结且预算预留不足时不调用模型', async t => {
  const metadata = Object.fromEntries(Array.from({ length: 1000 }, (_, index) => [`paper-${index}`, { topic: `主题${index}`, dataset: `数据${index}`, metric: '准确率', condition: `条件${index}` }]));
  const { store, task } = await library(t, 1000, { groupingRules: { by: ['topic'] }, paperMetadata: metadata });
  const calls = [], workflow = createReviewWorkflow(store, { provider: provider(calls) });
  await assert.rejects(workflow.generate(task.id, true, 0.001), error => error.code === 'REVIEW_BUDGET');
  const run = store.listReviewRuns(task.id)[0];
  assert.equal(run.snapshot.documentIds.length, 1000);
  assert.equal(Object.keys(run.snapshot.paperMetadata).length, 1000);
  assert.equal(run.groups.length, 1000);
  assert.equal(run.steps.length, 1000);
  assert.equal(run.steps.filter(step => step.status === 'pending').length, 1000);
  assert.equal(calls.length, 0);
});

test('纯缺口可无来源，普通事实段落无引用必须拒绝并保留费用', async t => {
  const { store, task, ids } = await library(t, 1);
  const invalid = createReviewWorkflow(store, { provider: provider([], { handle: () => ({ paragraphs: [{ text: '准确率是90%。', sourceIds: [] }], cost: 0.1, usage: { inputTokens: 50, outputTokens: 20 } }) }) });
  await assert.rejects(invalid.generate(task.id, true, 1), error => error.code === 'REVIEW_FAILED');
  assert.equal(store.listReviewRuns(task.id)[0].totalCost, 0.1);
  assert.equal(store.listDrafts(task.id).length, 0);
  store.saveJob(task.id, ids[0], { result: { cells: [{ field: 'result', value: '', status: 'not_reported', condition: '', sourceIds: [] }] } });
  const gaps = createReviewWorkflow(store, { provider: provider([], { handle: () => ({ paragraphs: [{ text: '缺口：所有指定字段均未报告，无法形成事实结论。', sourceIds: [] }], cost: 0.1, usage: { inputTokens: 50, outputTokens: 20 } }) }) });
  const draft = await gaps.generate(task.id, true, 1);
  assert.match(draft.text, /缺口：/);
  assert.match(draft.text, /本段没有事实来源/);
});

test('等待开始账本期间重复生成，不创建第二个可收费运行', async t => {
  const { store, task } = await library(t, 1);
  const blocker = gate();
  const workflow = createReviewWorkflow(store, { provider: provider([]), journal: async entry => {
    if (entry.status === 'started') { blocker.enter(); await blocker.blocked; }
  } });
  const first = workflow.generate(task.id, true, 1);
  await blocker.entered;
  const second = workflow.generate(task.id, true, 1);
  const rejected = assert.rejects(second, /正在生成/);
  blocker.release();
  await first; await rejected;
  assert.equal(store.listReviewRuns(task.id).length, 1);
});

test('未知请求的估计费用永久预留，明确重试仍不能突破原预算', async t => {
  const { store, task } = await library(t, 1);
  const calls = [], workflow = createReviewWorkflow(store, { provider: provider(calls, { estimate: 0.6, handle: (_settings, input, _options, count) => {
    if (count === 1) throw Object.assign(new Error('连接中断'), { uncertain: true });
    return { paragraphs: [{ text: '明确重试后的结果', sourceIds: input.sourceIds }], cost: 0.6, usage: { inputTokens: 100, outputTokens: 20 } };
  } }) });
  await assert.rejects(workflow.generate(task.id, true, 1), error => error.code === 'REVIEW_UNKNOWN');
  const runId = store.listReviewRuns(task.id)[0].id;
  await assert.rejects(workflow.resume(runId, { retryUnknown: true }), error => error.code === 'REVIEW_BUDGET' && /未知.*预留|预留.*未知/.test(error.message));
  const paused = store.getReviewRun(runId);
  assert.equal(calls.length, 1);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.steps[0].attemptHistory[0].estimatedCost, 0.6);
  assert.equal(reviewBudgetStatus(paused).reservedEstimatedCostUsd, 0.6);
  const draft = await workflow.resume(runId, { retryUnknown: true, budgetUsd: 2 });
  const done = store.getReviewRun(runId);
  assert.equal(calls.length, 2);
  assert.equal(done.totalCost, 0.6);
  assert.equal(done.hasUnknownBilling, true);
  assert.equal(reviewBudgetStatus(done).minimumExposureUsd, 1.2);
  assert.equal(reviewBudgetStatus(done).reservedEstimatedCostUsd, 0.6);
  assert.match(draft.text, /未知.*预留.*0\.600000/);
});

test('多次未知请求各自保留预留，累计未知估计与已知费用一起限制后续请求', async t => {
  const { store, task, filename } = await library(t, 1);
  const calls = [], workflow = createReviewWorkflow(store, { provider: provider(calls, { estimate: 0.6, handle: (_settings, input, _options, count) => {
    if (count <= 2) throw Object.assign(new Error('请求结果未知'), { uncertain: true });
    return { paragraphs: [{ text: '第三次明确请求', sourceIds: input.sourceIds }], cost: 0.6, usage: { inputTokens: 100, outputTokens: 20 } };
  } }) });
  await assert.rejects(workflow.generate(task.id, true, 1.3), error => error.code === 'REVIEW_UNKNOWN');
  const runId = store.listReviewRuns(task.id)[0].id;
  await assert.rejects(workflow.resume(runId, { retryUnknown: true }), error => error.code === 'REVIEW_UNKNOWN');
  await assert.rejects(workflow.resume(runId, { retryUnknown: true }), error => error.code === 'REVIEW_BUDGET');
  assert.equal(calls.length, 2);
  const reopenedDb = new DatabaseSync(filename), reopened = createReviewRepository(reopenedDb, store);
  reopened.recoverReviewRuns();
  assert.equal(reviewBudgetStatus(reopened.getReviewRun(runId)).reservedEstimatedCostUsd, 1.2);
  reopenedDb.close();
  await workflow.resume(runId, { retryUnknown: true, budgetUsd: 2 });
  assert.ok(Math.abs(reviewBudgetStatus(store.getReviewRun(runId)).minimumExposureUsd - 1.8) < 1e-12);
});

test('旧未知账本完全缺少估计时保守暂停，不能把无法核实的预算当零', async t => {
  const { store, task } = await library(t, 1);
  const run = store.createReviewRun({ taskId: task.id, snapshot: task, settings, groups: [], budgetUsd: 100, steps: [
    { id: 'old-step', kind: 'leaf', groupId: null, inputHash: 'old-hash', input: { question: task.question, cells: [], sourceIds: [] }, status: 'unknown', attempts: 1, cost: 0, attemptHistory: [{ requestId: 'old-request', status: 'unknown', cost: null, usage: null }] },
  ] });
  const calls = [], workflow = createReviewWorkflow(store, { provider: provider(calls) });
  await assert.rejects(workflow.resume(run.id, { retryUnknown: true }), error => error.code === 'REVIEW_BUDGET' && /预算无法核实/.test(error.message));
  assert.equal(calls.length, 0);
  assert.equal(reviewBudgetStatus(store.getReviewRun(run.id)).reservedEstimatedCostUsd, null);
  assert.equal(reviewBudgetStatus(store.getReviewRun(run.id)).unverifiableUnknownAttempts, 1);
});

test('旧未知尝试可使用当时持久化的step估计，重试的新估计不能改写历史预留', async t => {
  const { store, task } = await library(t, 1);
  const calls = [];
  const controlled = provider(calls, { handle: (_settings, input, _options, count) => {
    if (count === 1) throw Object.assign(new Error('旧版未知请求'), { uncertain: true });
    return { paragraphs: [{ text: '账本升级后重试', sourceIds: input.sourceIds }], cost: 0.4, usage: { inputTokens: 100, outputTokens: 20 } };
  } });
  controlled.estimateCost = () => calls.length ? 0.4 : 0.6;
  const workflow = createReviewWorkflow(store, { provider: controlled });
  await assert.rejects(workflow.generate(task.id, true, 1.1), error => error.code === 'REVIEW_UNKNOWN');
  const old = store.listReviewRuns(task.id)[0];
  store.saveReviewRun(old.id, { steps: old.steps.map(step => ({ ...step, attemptHistory: step.attemptHistory.map(({ estimatedCost, ...attempt }) => attempt) })) });
  assert.equal(reviewBudgetStatus(store.getReviewRun(old.id)).reservedEstimatedCostUsd, 0.6);
  await workflow.resume(old.id, { retryUnknown: true });
  const done = store.getReviewRun(old.id);
  assert.equal(done.steps[0].attemptHistory[0].estimatedCost, 0.6);
  assert.equal(done.steps[0].attemptHistory[1].estimatedCost, 0.4);
  assert.equal(reviewBudgetStatus(done).minimumExposureUsd, 1);
});

test('真实HTTP缺失usage产生未知收费，预算预留拒绝第二次HTTP直到提高预算', async t => {
  const { store, task } = await library(t, 1);
  let requests = 0;
  const server = http.createServer(async (request, response) => {
    let raw = ''; for await (const chunk of request) raw += chunk;
    const input = JSON.parse(JSON.parse(raw).messages[1].content);
    requests++;
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ paragraphs: [{ text: '本地受控HTTP结果', sourceIds: input.sourceIds }] }) } }], ...(requests === 1 ? {} : { usage: { prompt_tokens: 600, completion_tokens: 10 } }) }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  store.saveSettings({ ...settings, baseUrl: `http://127.0.0.1:${server.address().port}/v1`, inputPrice: 1000, outputPrice: 0 });
  const workflow = createReviewWorkflow(store, { provider: { ...realProvider, estimateCost: () => 0.6 } });
  await assert.rejects(workflow.generate(task.id, true, 1), error => error.code === 'REVIEW_UNKNOWN');
  const runId = store.listReviewRuns(task.id)[0].id;
  await assert.rejects(workflow.resume(runId, { retryUnknown: true }), error => error.code === 'REVIEW_BUDGET');
  assert.equal(requests, 1);
  await workflow.resume(runId, { retryUnknown: true, budgetUsd: 2 });
  const run = store.getReviewRun(runId);
  assert.equal(requests, 2);
  assert.equal(run.totalCost, 0.6);
  assert.equal(reviewBudgetStatus(run).reservedEstimatedCostUsd, 0.6);
  assert.equal(reviewBudgetStatus(run).minimumExposureUsd, 1.2);
});

test('综述冻结来源保留印刷页标签指纹解析版本以及人工证据历史坐标', async t => {
  const { store, project, ids } = await library(t, 1);
  store.savePages(ids[0], [{ page: 1, label: 'S-4', text: '原始支持事实' }], 1);
  const evidence = store.saveEvidence({ documentId: ids[0], page: 1, pageLabel: 'S-4', parseVersion: 'manual-parser-v7', rect: [0.1, 0.2, 0.7, 0.8], field: 'method', text: '人工证据原文', value: '人工事实', confirmed: true });
  const task = store.createTask({ projectId: project.id, mode: 'evidence' });
  store.saveJob(task.id, ids[0], { status: 'done', result: { cells: [{ field: 'method', status: 'supported', facts: [
    { value: '原始支持事实', condition: '', sourceIds: [`${ids[0]}:p1:c0`] },
    { value: '人工事实', condition: '', sourceIds: [`ev:${evidence.id}:r1`] },
  ], value: '原始支持事实\n人工事实', condition: '', sourceIds: [`${ids[0]}:p1:c0`, `ev:${evidence.id}:r1`] }] } });
  store.setTaskStatus(task.id, 'done');
  await createReviewWorkflow(store, { provider: provider([]) }).generate(task.id, true, 1);
  const run = store.listReviewRuns(task.id)[0];
  const pdfSource = run.snapshot.originalSources[`${ids[0]}:p1:c0`];
  assert.equal(pdfSource.label, 'S-4');
  assert.equal(pdfSource.fingerprint, 'sha-0');
  assert.equal(pdfSource.parseVersion, task.sources[ids[0]][0].parseVersion);
  const evidenceSource = run.snapshot.originalSources[`ev:${evidence.id}:r1`];
  assert.deepEqual(evidenceSource.rect, [0.1, 0.2, 0.7, 0.8]);
  assert.equal(evidenceSource.pageLabel, 'S-4');
  assert.equal(evidenceSource.parseVersion, 'manual-parser-v7');
});
