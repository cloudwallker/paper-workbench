import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createStore } from '../desktop/store.mjs';
import { createPaperService } from '../desktop/main.mjs';
import * as provider from '../desktop/provider.mjs';

test('设置页清除密钥时附带只读状态标记不被真实 IPC 参数白名单拒绝', async t => {
  const store = createStore(':memory:');
  t.after(() => store.close());
  const settings = { baseUrl: 'https://example.com/v1', model: 'fixture', inputPrice: 1, outputPrice: 2 };
  store.saveSettings(settings);
  const secrets = new Map([[settings.baseUrl, 'synthetic-test-key']]);
  const vault = {
    encryptionAvailable: () => true, has: url => secrets.has(url), get: url => secrets.get(url) ?? '',
    set: (url, key) => secrets.set(url, key), clear: url => secrets.delete(url),
  };
  const service = createPaperService({ store, vault, dataDir: 'unused-for-settings' });
  const saved = await service.getSettings();
  assert.equal(saved.hasKey, true);
  assert.equal(saved.encryptionAvailable, true);
  const cleared = await service.saveSettings({ ...saved, clearKey: true });
  assert.equal(cleared.hasKey, false);
  assert.equal('apiKey' in cleared, false);
  assert.deepEqual(store.getSettings(), settings, '状态标记与密钥不得进入模型设置表');
});

test('IPv6 loopback 免密 HTTP 模型服务可实际收到限定选区请求', async t => {
  assert.throws(() => provider.validateSettings({ baseUrl: 'http://[::2]:1234/v1', model: 'remote' }), /HTTPS/);
  const requests = [];
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += part;
    requests.push({ url: request.url, authorization: request.headers.authorization, payload: JSON.parse(body) });
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '本地解释。' } }], usage: { prompt_tokens: 4, completion_tokens: 4 } }));
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '::1', resolve); });
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const result = await provider.explainSelection({ baseUrl: `http://[::1]:${server.address().port}/v1`, model: 'local', inputPrice: 0, outputPrice: 0 }, { text: 'Only this selected sentence.', purpose: 'explain' }, { apiKey: '' });
  assert.equal(result.text, '本地解释。');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/v1/chat/completions');
  assert.equal(requests[0].authorization, undefined);
  assert.deepEqual(JSON.parse(requests[0].payload.messages[1].content), { text: 'Only this selected sentence.', purpose: 'explain' });
});

test('等待派发的任务重启后应可由界面继续，不能永久留在无运行器的 pending', t => {
  const temporaryRoot = path.resolve(tmpdir());
  const directory = mkdtempSync(path.join(temporaryRoot, 'paper-ui-recovery-'));
  const databasePath = path.join(directory, 'research.db');
  let store = createStore(databasePath);
  t.after(() => {
    store.close();
    assert.ok(path.resolve(directory).startsWith(temporaryRoot + path.sep));
    rmSync(directory, { recursive: true, force: true });
  });
  const document = store.addDocument({ id: 'waiting-doc', sha256: 'waiting-hash', title: 'Waiting paper', fileName: 'waiting.pdf', pageCount: 1, pages: [{ page: 1, text: 'Method source.' }] });
  const project = store.createProject({ name: 'Waiting project', question: 'Method?' });
  store.addToProject(project.id, [document.id]);
  const task = store.createTask({ projectId: project.id, mode: 'model', settings: { baseUrl: 'http://127.0.0.1:1234/v1', model: 'local', inputPrice: 1, outputPrice: 1 }, budgetUsd: 1 });
  store.close();
  store = createStore(databasePath);
  store.recoverTasks();
  const recovered = store.getTask(task.id);
  assert.equal(recovered.status, 'paused', '启动采用离线默认，不自动发送；应呈现可继续的暂停任务');
  assert.equal(recovered.items[0].status, 'pending', '没有外发的等待项应保留待处理而非未知或丢弃');
});
