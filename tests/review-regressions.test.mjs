import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createStore } from '../desktop/store.mjs';
import { createQueue } from '../desktop/queue.mjs';
import * as provider from '../desktop/provider.mjs';
import { FIELDS } from '../desktop/domain.mjs';

function library(t, pages = [{ page: 1, text: 'The proposed method uses a local retrieval index.' }]) {
  const store = createStore(':memory:');
  t.after(() => store.close());
  const document = store.addDocument({ id: 'review-paper', sha256: 'review-hash', title: 'Review paper', fileName: 'review.pdf', pageCount: pages.length, pages });
  const project = store.createProject({ name: 'Review project', question: 'What method is used?' });
  store.addToProject(project.id, [document.id]);
  return { store, project, document };
}

async function modelServer(t, reply) {
  const requests = [];
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += part;
    const incoming = { url: request.url, body: JSON.parse(body) };
    requests.push(incoming);
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(reply(incoming)));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return {
    requests,
    settings: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'review-model', inputPrice: 1000, outputPrice: 0 },
  };
}

function envelope(cells, usage = { prompt_tokens: 1000, completion_tokens: 20 }) {
  return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ cells }) } }], ...(usage ? { usage } : {}) };
}

test('审阅回归：来源校验失败仍应计入供应商已返回的真实费用', async t => {
  const { store, project } = library(t);
  const service = await modelServer(t, () => envelope(FIELDS.map(field => ({
    field: field.key,
    value: field.key === 'method' ? 'Retrieval index' : '',
    status: field.key === 'method' ? 'supported' : 'not_reported',
    sourceIds: field.key === 'method' ? ['not-authorized:p1:c0'] : [],
    condition: '',
  }))));
  const task = store.createTask({ projectId: project.id, mode: 'model', settings: service.settings, budgetUsd: 1.5 });
  const queue = createQueue(store, { provider });
  await queue.start(task.id);
  const result = store.getTask(task.id);
  assert.equal(service.requests.length, 1, '回归必须实际完成一次 HTTP 请求');
  assert.equal(result.coverage.done, 0, '未知引文不得成为有效结果');
  assert.equal(result.totalCost, 1, 'HTTP 200 的 usage 表明本次费用为 1 USD；结果拒绝不能抹去费用');
  await queue.resume(task.id);
  assert.equal(service.requests.length, 1, '已核实费用加上下次预留超过预算时，继续不得发出第二次请求');
  assert.equal(store.getTask(task.id).status, 'paused');
});

test('审阅回归：成功 HTTP 响应缺失用量应保留费用未知且普通继续不重发', async t => {
  const { store, project } = library(t);
  const service = await modelServer(t, () => envelope(FIELDS.map(field => ({
    field: field.key, value: '', status: 'not_reported', sourceIds: [], condition: '',
  })), null));
  const task = store.createTask({ projectId: project.id, mode: 'model', settings: service.settings, budgetUsd: 1.5 });
  const queue = createQueue(store, { provider });
  await queue.start(task.id);
  assert.equal(service.requests.length, 1);
  assert.equal(store.getTask(task.id).items[0].status, 'unknown', '已收到供应商响应却没有用量，不等于可确认零费用的失败');
  await queue.resume(task.id);
  assert.equal(service.requests.length, 1, '未明确接受重复费用风险时不得重发该请求');
});

test('审阅回归：不完整页列表不能静默删除已解析的其他页面', t => {
  const pages = [
    { page: 1, text: 'Introduction' }, { page: 2, text: 'Method and Dataset A' }, { page: 3, text: 'Results and limitations' },
  ];
  const { store, document } = library(t, pages);
  assert.throws(() => store.savePages(document.id, [{ page: 1, text: 'Updated introduction' }], 3),
    'savePages 代表完整解析结果；单页替换必须拒绝，避免其余文字丢失');
  assert.deepEqual(store.getDocument(document.id).pages, pages);
});

test('审阅回归：排队中的任务被取消后，覆盖状态不能仍是待处理', async t => {
  const { store, project, document } = library(t);
  const second = store.addDocument({ id: 'review-second', sha256: 'review-second-hash', title: 'Second paper', fileName: 'second.pdf', pageCount: 1, pages: [{ page: 1, text: 'Second method.' }] });
  store.addToProject(project.id, [second.id]);
  const settings = { baseUrl: 'http://127.0.0.1:1234/v1', model: 'review-model', inputPrice: 1, outputPrice: 1 };
  const firstTask = store.createTask({ projectId: project.id, documentIds: [document.id], mode: 'model', settings, budgetUsd: 1 });
  const secondTask = store.createTask({ projectId: project.id, documentIds: [second.id], mode: 'model', settings, budgetUsd: 1 });
  let enter, release;
  const started = new Promise(resolve => { enter = resolve; });
  const barrier = new Promise(resolve => { release = resolve; });
  const queue = createQueue(store, { provider: {
    estimateCost: () => 0.001,
    extractFields: async () => { enter(); await barrier; return { cells: FIELDS.map(field => ({ field: field.key, value: '', status: 'not_reported', sourceIds: [], condition: '' })), cost: 0.001 }; },
  } });
  const running = queue.start(firstTask.id);
  await started;
  const waiting = queue.start(secondTask.id);
  queue.cancel(secondTask.id);
  release();
  await Promise.all([running, waiting]);
  const cancelled = store.getTask(secondTask.id);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.coverage.cancelled, 1, '尚未启动的任务取消时也必须逐篇记取消');
  assert.equal(cancelled.coverage.pending, 0);
});

test('审阅回归：各类输出校验错误均保留已核实用量与费用', async t => {
  const cases = [
    { name: '字段 JSON 损坏', call: settings => provider.extractFields(settings, { question: 'Method?', sources: [{ id: 'allowed', page: 1, text: 'Method source' }], fields: [{ key: 'method', label: '方法' }] }),
      output: { choices: [{ finish_reason: 'stop', message: { content: 'not-json' } }], usage: { prompt_tokens: 1000, completion_tokens: 20 } } },
    { name: '输出被截断', call: settings => provider.explainSelection(settings, { text: 'Selection', purpose: 'explain' }),
      output: { choices: [{ finish_reason: 'length', message: { content: 'partial answer' } }], usage: { prompt_tokens: 1000, completion_tokens: 20 } } },
    { name: '综述未知引文', call: settings => provider.synthesize(settings, { question: 'Method?', cells: [{ paperTitle: 'Paper', field: 'method', value: 'Method', sourceIds: ['allowed'], condition: '' }], sourceIds: ['allowed'] }),
      output: { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ paragraphs: [{ text: 'Unsupported text', sourceIds: ['unknown'] }] }) } }], usage: { prompt_tokens: 1000, completion_tokens: 20 } } },
  ];
  for (const item of cases) await t.test(item.name, async subtest => {
    const service = await modelServer(subtest, () => item.output);
    await assert.rejects(item.call(service.settings), error => {
      assert.equal(error.cost, 1);
      assert.deepEqual(error.usage, { inputTokens: 1000, outputTokens: 20 });
      assert.equal(error.uncertain, false);
      return true;
    });
    assert.equal(service.requests.length, 1);
  });
});
