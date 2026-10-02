import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import http from 'node:http';
import { createStore } from '../desktop/store.mjs';

test('开发启动先完成本地构建，沿用应用协议并清除 Node 模式环境', async () => {
  const source = await readFile(new URL('../scripts/dev.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\bcreateServer\b/);
  const { startDevelopment } = await import('../scripts/dev.mjs');
  const phases = [];
  let options;
  const child = {};
  const result = await startDevelopment({
    buildRenderer: async () => { phases.push('build'); },
    launch: (executable, args, value) => { phases.push('launch'); options = value; assert.equal(executable, 'electron-test'); assert.equal(args.length, 1); return child; },
    electronPath: 'electron-test',
    environment: { ELECTRON_RUN_AS_NODE: '1', PAPER_DEV_SERVER: 'http://127.0.0.1:5173', PAPER_START_HIDDEN: '1', PAPER_DATA_DIR: 'isolated-data' },
  });
  assert.equal(result, child);
  assert.deepEqual(phases, ['build', 'launch']);
  assert.equal('ELECTRON_RUN_AS_NODE' in options.env, false);
  assert.equal('PAPER_DEV_SERVER' in options.env, false);
  assert.equal(options.env.PAPER_DATA_DIR, 'isolated-data');
  assert.equal(options.env.PAPER_START_HIDDEN, '1');
  assert.equal(options.windowsHide, true);
});

test('开发构建失败时不启动旧版窗口', async () => {
  const source = await readFile(new URL('../scripts/dev.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\bcreateServer\b/);
  const { startDevelopment } = await import('../scripts/dev.mjs');
  let started = false;
  await assert.rejects(startDevelopment({ buildRenderer: async () => { throw new Error('build failed'); }, launch: () => { started = true; }, electronPath: 'electron-test', environment: {} }));
  assert.equal(started, false);
});

async function temporary(t, cleanup = true) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'paper-security-'));
  if (cleanup) t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

// Electron's OS service is unavailable in pure Node; use real encryption for
// persistence tests and inject a failing OS boundary for failure tests.
function protectedStorage() {
  const key = randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]);
    },
    decryptString(bytes) {
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString('utf8');
    },
  };
}

test('系统加密失败时拒绝保存，且不会创建明文文件', async t => {
  const { createVault } = await import('../desktop/vault.mjs');
  const directory = await temporary(t);
  const vault = createVault(directory, { isEncryptionAvailable: () => true, encryptString: () => { throw new Error('secret-must-not-leak'); } });
  assert.equal(vault.encryptionAvailable(), false);
  assert.throws(() => vault.set('https://example.com/v1', 'private-api-key'), error => !error.message.includes('secret'));
  assert.deepEqual(await readdir(directory), []);
});

test('不可用或 basic_text 加密不能退回明文，凭据按 endpoint 隔离', async t => {
  const { createVault } = await import('../desktop/vault.mjs');
  const directory = await temporary(t);
  const unavailable = createVault(directory, { isEncryptionAvailable: () => false });
  assert.throws(() => unavailable.set('https://example.com/v1', 'private-api-key'));
  const weak = createVault(directory, { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'basic_text' });
  assert.equal(weak.encryptionAvailable(), false);
  assert.throws(() => weak.set('https://example.com/v1', 'private-api-key'));
  const safeStorage = protectedStorage();
  const vault = createVault(directory, safeStorage);
  vault.set('https://example.com/v1/', 'private-api-key');
  assert.equal(vault.get('https://example.com/v1'), 'private-api-key');
  assert.equal(vault.get('https://other.example/v1'), '');
  for (const filename of await readdir(directory)) assert.equal((await readFile(path.join(directory, filename))).includes(Buffer.from('private-api-key')), false);
  assert.equal(createVault(directory, safeStorage).get('https://example.com/v1'), 'private-api-key');
});

test('固定 IPC 拒绝任意路径、未知方法与来源字段伪造', async () => {
  const { validateCall } = await import('../desktop/ipc-validation.mjs');
  assert.throws(() => validateCall('readPdf', ['C:\\Users\\secret.pdf']));
  assert.throws(() => validateCall('readPdf', [{ path: '../../private.pdf' }]));
  assert.throws(() => validateCall('execute', ['anything']));
  assert.throws(() => validateCall('saveEvidence', [{ documentId: 'doc-a', page: 1, text: 'quote', field: 'method', value: 'value', sourceIds: ['other:p1:c0'] }]));
  assert.throws(() => validateCall('savePages', ['doc-a', [{ page: 1, text: 'quote', id: 'other:p1:c0' }], 1]));
  assert.throws(() => validateCall('savePages', ['doc-a', [{ page: 1, text: 'only first page' }], 3]));
  assert.deepEqual(validateCall('readPdf', ['doc-a']), ['doc-a']);
});

test('IPC 仅接受自己的主窗口主 frame，伪造应用网址仍被拒绝', async () => {
  const { validateSender } = await import('../desktop/ipc-validation.mjs');
  const frame = { url: 'paper://app/index.html' }, webContents = { mainFrame: frame };
  const window = { webContents, isDestroyed: () => false };
  assert.doesNotThrow(() => validateSender({ sender: webContents, senderFrame: frame }, window));
  assert.throws(() => validateSender({ sender: {}, senderFrame: frame }, window));
  assert.throws(() => validateSender({ sender: webContents, senderFrame: { url: frame.url } }, window));
  frame.url = 'https://app/index.html';
  assert.throws(() => validateSender({ sender: webContents, senderFrame: frame }, window));
  frame.url = 'paper://app.evil/index.html';
  assert.throws(() => validateSender({ sender: webContents, senderFrame: frame }, window));
});

async function fixture(t, count = 1) {
  const { createPaperService } = await import('../desktop/main.mjs');
  const directory = await temporary(t, false);
  const store = createStore(path.join(directory, 'research.db'));
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  const project = store.createProject({ name: '证据测试', question: 'What is the method?' });
  const documents = Array.from({ length: count }, (_, i) => store.addDocument({ id: `doc-${i}`, sha256: `hash-${i}`, title: `论文 ${i}`, fileName: `paper-${i}.pdf`, pageCount: 1, pages: [{ page: 1, text: 'x'.repeat(100) }] }));
  store.addToProject(project.id, documents.map(d => d.id));
  store.saveSettings({ baseUrl: 'https://example.com/v1', model: 'test', inputPrice: 1, outputPrice: 2 });
  const vault = { encryptionAvailable: () => true, has: () => true, get: () => 'test-key', set() {}, clear() {} };
  return { directory, store, project, documents, service: createPaperService({ store, vault, dataDir: directory, version: 'test', queue: { start: () => Promise.resolve(), pause() {}, cancel() {}, resume: () => Promise.resolve() } }) };
}

test('模型任务必须显式同意发送，并且预览保留全部 137 篇', async t => {
  const { service, store, project, documents } = await fixture(t, 137);
  await assert.rejects(service.createTask({ projectId: project.id, mode: 'model', budgetUsd: 2 }));
  await assert.rejects(service.createTask({ projectId: project.id, mode: 'model', budgetUsd: 2, consent: 'true' }));
  assert.equal(store.listTasks().length, 0);
  const preview = await service.previewTask(project.id, documents.map(d => d.id));
  assert.equal(preview.documentCount, 137);
  assert.equal(preview.requests, 137);
  assert.equal(preview.characters, 13700);
  const task = await service.createTask({ projectId: project.id, mode: 'model', budgetUsd: 2, consent: true });
  assert.equal(task.items.length, 137);
  assert.equal(task.documentIds.length, 137);
});

test('PDF 读取仅用已登记 ID，并从应用目录读取，不接受原始路径', async t => {
  const { service, directory, documents } = await fixture(t);
  await assert.rejects(service.readPdf('../../secret'));
  const document = documents[0];
  // Imported PDFs always use a SHA-256 identifier; reject a malformed registry
  // row rather than resolving its arbitrary filename into a local path.
  await assert.rejects(service.readPdf(document.id));
  const { resolveStaticPath } = await import('../desktop/ipc-validation.mjs');
  assert.equal(resolveStaticPath('paper://app/index.html', directory), path.join(directory, 'index.html'));
  for (const url of ['paper://other/index.html', 'paper://app/%2e%2e%2fsecret', 'paper://app/%5csecret', 'paper://app/C:%5csecret']) assert.throws(() => resolveStaticPath(url, directory));
});

test('分层草稿覆盖每项证据并完成全局归纳，人工版本保留', async t => {
  const { createPaperService } = await import('../desktop/main.mjs');
  const { directory, store, project, documents } = await fixture(t, 137);
  const task = store.createTask({ projectId: project.id, mode: 'evidence' });
  for (const d of documents) store.saveJob(task.id, d.id, { status: 'done', result: { cells: [{ field: 'method', value: 'v'.repeat(1000), status: 'supported', sourceIds: [`${d.id}:p1:c0`], condition: '' }] } });
  store.setTaskStatus(task.id, 'done');
  const manual = store.saveDraft(task.id, '人工稿必须保留');
  const seen = [], levels=[],provider = { estimateCost: () => 0.01, async synthesize(_settings, input) { levels.push(input.context.scope); if(input.context.scope==='规则分组内原始事实归纳') seen.push(...input.cells.map(c => c.sourceIds[0])); return { paragraphs: [{ text: '本组证据概述', sourceIds: input.sourceIds }], cost: 0.01 }; } };
  const service = createPaperService({ store, dataDir: directory, vault: { get: () => 'test-key', has: () => true, encryptionAvailable: () => true }, provider });
  await assert.rejects(service.generateDraft(task.id, false, 1));
  const draft = await service.generateDraft(task.id, true, 1);
  assert.equal(new Set(seen).size, 137);
  assert.equal(seen.length, 137);
  assert.match(draft.text, /分组/);
  assert.match(draft.text, /全局/);
  assert.ok(levels.some(level=>level.includes('跨组') || level.includes('综合')));
  assert.equal(store.listDrafts(task.id).find(d => d.id === manual.id).text, '人工稿必须保留');
  assert.notEqual(draft.id, manual.id);
});

test('来源伪造、已过期输入与合成期间修改不得提交草稿', async t => {
  const { createPaperService } = await import('../desktop/main.mjs');
  const { directory, store, project, documents } = await fixture(t);
  const task = store.createTask({ projectId: project.id, mode: 'evidence' });
  store.saveJob(task.id, documents[0].id, { status: 'done', result: { cells: [{ field: 'method', value: 'value', status: 'supported', sourceIds: ['foreign:p1:c0'], condition: '' }] } });
  store.setTaskStatus(task.id, 'done');
  let calls = 0;
  const provider = { estimateCost: () => 0, async synthesize(_settings, input) { calls++; store.saveEvidence({ documentId: documents[0].id, page: 1, text: 'quote', field: 'method', value: 'changed' }); return { paragraphs: [{ text: '综述', sourceIds: input.sourceIds }], cost: 0 }; } };
  const service = createPaperService({ store, dataDir: directory, vault: { get: () => 'test-key', has: () => true, encryptionAvailable: () => true }, provider });
  await assert.rejects(service.generateDraft(task.id, true, 1));
  assert.equal(calls, 0);
  store.saveJob(task.id, documents[0].id, { result: { cells: [{ field: 'method', value: 'value', status: 'supported', sourceIds: [`${documents[0].id}:p1:c0`], condition: '' }] } });
  await assert.rejects(service.generateDraft(task.id, true, 1));
  assert.equal(calls, 1);
  assert.equal(store.listDrafts(task.id).length, 0);
});

test('草稿逐条发送支持事实，保留每项条件和出处并排除未报告字段', async t => {
  const { createPaperService } = await import('../desktop/main.mjs');
  const { directory, store, project, documents } = await fixture(t);
  const documentId = documents[0].id;
  store.savePages(documentId, [{ page: 1, text: '80% on Dataset A' }, { page: 2, text: '70% on Dataset B' }], 2);
  const facts = [{ value: '80%', condition: 'Dataset A', sourceIds: [`${documentId}:p1:c0`] }, { value: '70%', condition: 'Dataset B', sourceIds: [`${documentId}:p2:c0`] }];
  const task = store.createTask({ projectId: project.id, mode: 'evidence' });
  store.saveJob(task.id, documentId, { status: 'done', result: { cells: [
    { field: 'result', status: 'supported', value: '80%\n70%', condition: 'Dataset A；Dataset B', sourceIds: facts.flatMap(fact => fact.sourceIds), facts },
    { field: 'method', status: 'not_reported', value: '', condition: '', sourceIds: [], facts: [] },
  ] } });
  store.setTaskStatus(task.id, 'done');
  let incoming;
  const provider = { estimateCost: () => 0, async synthesize(_settings, input) { incoming = input.cells; return { cost: 0, paragraphs: [{ text: '有条件的结果', sourceIds: input.sourceIds }] }; } };
  const service = createPaperService({ store, dataDir: directory, vault: { get: () => 'test-key' }, provider });
  await service.generateDraft(task.id, true, 1);
  assert.deepEqual(incoming.map(({ value, condition, sourceIds }) => ({ value, condition, sourceIds })), facts);
});

test('草稿失败仍记录真实 HTTP 已核实费用，缺失用量保持费用未知', async t => {
  for (const known of [true, false]) await t.test(known ? '已核实费用' : '费用未知', async child => {
    const { createPaperService } = await import('../desktop/main.mjs');
    const { directory, store, project, documents } = await fixture(child);
    const sourceId = `${documents[0].id}:p1:c0`;
    const task = store.createTask({ projectId: project.id, mode: 'evidence' });
    store.saveJob(task.id, documents[0].id, { status: 'done', result: { cells: [{ field: 'method', value: 'A local method', condition: '', status: 'supported', sourceIds: [sourceId] }] } });
    store.setTaskStatus(task.id, 'done');
    let sent = 0;
    const server = http.createServer(async (request, response) => {
      for await (const _chunk of request) {}
      sent++;
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ paragraphs: [{ text: 'private-response-marker', sourceIds: ['unauthorized-source'] }] }) } }], ...(known ? { usage: { prompt_tokens: 1000, completion_tokens: 20 } } : {}) }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    child.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    store.saveSettings({ baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'test', inputPrice: 1000, outputPrice: 0 });
    const service = createPaperService({ store, dataDir: directory, vault: { get: () => 'private-synthesis-key' } });
    await assert.rejects(service.generateDraft(task.id, true, 2), error => /费用/.test(error.message));
    assert.equal(sent, 1);
    const raw = await readFile(path.join(directory, 'draft-requests.jsonl'), 'utf8');
    const failed = raw.trim().split('\n').map(JSON.parse).at(-1);
    assert.equal(failed.status, known ? 'failed' : 'unknown');
    if (known) { assert.equal(failed.cost, 1); assert.equal(failed.totalCost, 1); assert.deepEqual(failed.usage, { inputTokens: 1000, outputTokens: 20 }); }
    else assert.equal('cost' in failed, false);
    assert.equal(raw.includes('private-synthesis-key'), false);
    assert.equal(raw.includes('private-response-marker'), false);
    assert.equal(store.listDrafts(task.id).length, 0);
  });
});

test('任务冻结完整原始来源，队列和历史查看不改用当前解析文本', async t => {
  const { createQueue } = await import('../desktop/queue.mjs');
  const { service, store, project, documents, directory } = await fixture(t);
  const documentId = documents[0].id, original = 'Original method and source. '.repeat(1200);
  store.savePages(documentId, [{ page: 1, text: original }], 1);
  const task = store.createTask({ projectId: project.id, mode: 'model', settings: store.getSettings(), budgetUsd: 1 });
  assert.equal(task.sources[documentId].map(source => source.text).join(''), original);
  const readDocument = store.getDocument;
  store.getDocument = id => ({ ...readDocument(id), pages: [{ page: 1, text: 'Current parser returned different text.' }] });
  const sent = [];
  const queue = createQueue(store, { provider: { estimateCost: () => 0, async extractFields(_settings, input) { sent.push(input.sources); return { cells: [], cost: 0 }; } } });
  await queue.start(task.id);
  assert.equal(sent.flat().map(source => source.text).join(''), original);
  assert.ok(sent.every(group => group.reduce((sum, source) => sum + source.text.length, 0) <= 12000));
  store.getDocument = readDocument;
  store.savePages(documentId, [{ page: 1, text: 'Reparsed current text.' }], 1);
  const historical = await service.getTask(task.id);
  assert.equal(historical.stale, true);
  assert.equal(historical.sources[documentId].map(source => source.text).join(''), original);
  const reopened = createStore(path.join(directory, 'research.db'));
  try { assert.deepEqual(reopened.getTask(task.id).sources, historical.sources); } finally { reopened.close(); }
});

test('已删除证据旧 ID 不能由遗留编辑表单复活，历史仍可读取', async t => {
  const { service, store, documents } = await fixture(t);
  const input = { documentId: documents[0].id, page: 1, text: 'Original quote', field: 'method', value: 'Original value', confirmed: true };
  const original = await service.saveEvidence(input);
  await service.deleteEvidence(original.id);
  await assert.rejects(service.saveEvidence({ ...input, id: original.id, value: 'Stale form change' }), /已删除/);
  assert.equal((await service.getEvidence(original.id)).deleted, true);
  assert.equal(store.listEvidence(documents[0].id).length, 0);
  assert.equal((await service.getEvidence(original.id)).text, input.text);
  const fresh = await service.saveEvidence(input);
  assert.notEqual(fresh.id, original.id);
});

test('多选导入按复制内容哈希去重，删除原路径后仍可按 ID 读取', async t => {
  const { createPaperService } = await import('../desktop/main.mjs');
  const { directory, store } = await fixture(t);
  const first = path.join(directory, 'first.pdf'), second = path.join(directory, 'second.pdf');
  const bytes = Buffer.from('%PDF-1.7\nfixture of original PDF bytes');
  await writeFile(first, bytes); await writeFile(second, bytes);
  const service = createPaperService({ store, dataDir: directory, vault: { has: () => false, encryptionAvailable: () => true }, dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [first, second] }) } });
  const documents = await service.importPdfs();
  assert.equal(documents.length, 1);
  assert.match(documents[0].id, /^[a-f0-9]{64}$/);
  await rm(first); await rm(second);
  assert.deepEqual(await service.readPdf(documents[0].id), new Uint8Array(bytes));
});

test('证据版本读取接口保留真实历史且拒绝路径与内部字段篡改', async t => {
  const { validateCall } = await import('../desktop/ipc-validation.mjs');
  const { service, store, documents } = await fixture(t);
  const evidence = store.saveEvidence({ documentId: documents[0].id, page: 1, text: 'first quote', field: 'method', value: 'first' });
  const read = await service.getEvidence(evidence.id);
  assert.equal(read.text, 'first quote');
  assert.throws(() => validateCall('getEvidence', ['../../private']));
  assert.throws(() => validateCall('saveEvidence', [{ id: evidence.id, documentId: documents[0].id, page: 1, text: 'quote', field: 'method', value: 'v', revision: 99 }]));
});

test('设置状态不泄露密钥，保存加密失败不改变数据库模型配置', async t => {
  const { createPaperService } = await import('../desktop/main.mjs');
  const { createVault } = await import('../desktop/vault.mjs');
  const { directory, store } = await fixture(t);
  const vault = createVault(directory, protectedStorage());
  const service = createPaperService({ store, dataDir: directory, vault });
  const settings = await service.saveSettings({ baseUrl: 'https://example.com/v1', model: 'new', inputPrice: 1, outputPrice: 2, apiKey: 'private-test-key' });
  assert.equal(settings.hasKey, true);
  assert.equal(JSON.stringify(settings).includes('private-test-key'), false);
  assert.equal(JSON.stringify(store.getSettings()).includes('private-test-key'), false);
  const unavailable = createPaperService({ store, dataDir: directory, vault: createVault(directory, { isEncryptionAvailable: () => false }) });
  await assert.rejects(unavailable.saveSettings({ baseUrl: 'https://other.example/v1', model: 'must-not-save', apiKey: 'another-key' }));
  assert.equal(store.getSettings().model, 'new');
});

test('选区接口的真实 HTTP 请求仅发送选中文字，错误不回显秘密', async t => {
  const { createPaperService } = await import('../desktop/main.mjs');
  const { directory, store } = await fixture(t);
  const received = [];
  const server = http.createServer(async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    received.push(JSON.parse(body));
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { content: '选区解释' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  store.saveSettings({ baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'test', inputPrice: 1, outputPrice: 2 });
  const vault = { get: () => 'not-to-be-returned', has: () => true, encryptionAvailable: () => true };
  const service = createPaperService({ store, dataDir: directory, vault });
  const result = await service.explain('仅这一段选文', 'explain');
  assert.equal(result.text, '选区解释');
  assert.deepEqual(JSON.parse(received[0].messages[1].content), { text: '仅这一段选文', purpose: 'explain' });
  await assert.rejects(service.explain('selected', 'whole-paper'));
  assert.equal(received.length, 1);
  const failing = createPaperService({ store, dataDir: directory, vault, provider: { explainSelection: async () => { throw new Error('not-to-be-returned confidential upstream'); } } });
  await assert.rejects(failing.explain('selected', 'explain'), error => !error.message.includes('confidential') && !error.message.includes('not-to-be-returned'));
});

test('本地免密模型可由真实 service 调用，远程模型仍必须有密钥', async t => {
  const { createPaperService } = await import('../desktop/main.mjs');
  const { directory, store } = await fixture(t);
  let authorization, sent = 0;
  const server = http.createServer(async (request, response) => {
    for await (const _chunk of request) {}
    authorization = request.headers.authorization; sent++;
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { content: '本地选区解释' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  store.saveSettings({ baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'local-model', inputPrice: 0, outputPrice: 0 });
  const service = createPaperService({ store, dataDir: directory, vault: { get: () => '' } });
  assert.equal((await service.explain('这一段', 'explain')).text, '本地选区解释');
  assert.equal(sent, 1);
  assert.equal(authorization, undefined);
  store.saveSettings({ baseUrl: 'https://remote.example/v1', model: 'cloud-model', inputPrice: 1, outputPrice: 1 });
  await assert.rejects(service.explain('这一段', 'explain'), /密钥/);
  assert.equal(sent, 1);
});

test('重开后的排队任务暂停保留，明确继续才发送并完成真实模型请求', async t => {
  const { createPaperService } = await import('../desktop/main.mjs');
  const { createQueue } = await import('../desktop/queue.mjs');
  const provider = await import('../desktop/provider.mjs');
  const { FIELDS } = await import('../desktop/domain.mjs');
  const directory = await temporary(t, false), databasePath = path.join(directory, 'research.db');
  let store = createStore(databasePath), sent = 0;
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  const server = http.createServer(async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    const input = JSON.parse(JSON.parse(body).messages[1].content);
    sent++;
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ cells: FIELDS.map(field => ({ field: field.key, status: field.key === 'method' ? 'supported' : 'not_reported', value: field.key === 'method' ? 'A local method' : '', condition: '', sourceIds: field.key === 'method' ? [input.sources[0].id] : [] })) }) } }], usage: { prompt_tokens: 4, completion_tokens: 4 } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const document = store.addDocument({ id: 'waiting-doc', sha256: 'waiting-hash', title: 'Waiting paper', fileName: 'waiting.pdf', pageCount: 1, pages: [{ page: 1, text: 'A local method.' }] });
  const project = store.createProject({ name: 'Waiting tasks', question: 'What method?' });
  store.addToProject(project.id, [document.id]);
  const settings = { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'local-model', inputPrice: 0, outputPrice: 0 };
  const first = store.createTask({ projectId: project.id, mode: 'model', settings, budgetUsd: 1 });
  const second = store.createTask({ projectId: project.id, mode: 'model', settings, budgetUsd: 1 });
  store.close(); store = createStore(databasePath); store.recoverTasks();
  assert.equal(store.getTask(second.id).status, 'paused');
  assert.equal(store.getTask(second.id).items[0].status, 'pending');
  assert.equal(sent, 0);
  const queue = createQueue(store, { provider, getCredential: () => '' });
  const service = createPaperService({ store, dataDir: directory, vault: { get: () => '' }, queue });
  await service.resumeTask(second.id);
  await queue.start(second.id);
  assert.equal(sent, 1);
  assert.equal(store.getTask(second.id).status, 'done');
  assert.equal(store.getTask(first.id).status, 'paused');
});

test('启动和恢复任务的接口响应不等待模型完成', async t => {
  const { createPaperService } = await import('../desktop/main.mjs');
  const { directory, store, project } = await fixture(t);
  let release;
  const external = new Promise(resolve => { release = resolve; });
  const provider = { estimateCost: () => 0, extractFields: async () => { await external; return { cells: [], cost: 0 }; } };
  const service = createPaperService({ store, dataDir: directory, vault: { get: () => 'test-key' }, provider });
  const task = await service.createTask({ projectId: project.id, mode: 'model', budgetUsd: 1, consent: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(store.getTask(task.id).status, 'running');
  await service.pauseTask(task.id);
  const resumed = service.resumeTask(task.id);
  await Promise.race([resumed, new Promise((_, reject) => setTimeout(() => reject(new Error('IPC blocked on provider')), 100))]);
  release();
  // Let the queue settle before closing the real temporary database.
  for (let i = 0; i < 20 && !['done', 'failed'].includes(store.getTask(task.id).status); i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(store.getTask(task.id).status, 'done');
});
