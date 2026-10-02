import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { _electron as electron, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { createStore } from '../../desktop/store.mjs';

const require = createRequire(import.meta.url);
const ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const TEST_ROOT = join(ROOT, 'test-results');
const launchEnv = { ...process.env, PAPER_START_HIDDEN: '1' };
delete launchEnv.ELECTRON_RUN_AS_NODE;
mkdirSync(TEST_ROOT, { recursive: true });

function seedProfile(dataDir) {
  const store = createStore(join(dataDir, 'research.db'));
  mkdirSync(join(dataDir, 'documents'), { recursive: true });
  try {
    const ids = [];
    for (let index = 1; index <= 2; index++) {
      const bytes = readFileSync(join(ROOT, 'tests', 'fixtures', `retrieval-study-${index}.pdf`));
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      writeFileSync(join(dataDir, 'documents', `${sha256}.pdf`), bytes);
      const paper = store.addDocument({
        id: `model-fixture-${index}`, sha256, title: `模型测试论文 ${index}`, fileName: `retrieval-study-${index}.pdf`, pageCount: 2,
        pages: [
          { page: 1, text: `Retrieval cost study ${index}. Synthetic test material. These numbers are examples, not published research. How can selective retrieval reduce computation while preserving accuracy? Method A uses an adaptive top-k rule for selecting document passages. Dataset: Demo QA. Baseline: fixed retrieval of ten passages. The measured retrieval cost is reduced by ${10 + index}% under the same setup. The experiment excludes indexing cost and uses the same GPU hardware. Every reported value must retain its page and experimental conditions.` },
          { page: 2, text: 'This small synthetic sample does not establish a general performance claim. Additional documents may introduce contradictory evidence. New evidence should update affected comparisons and review drafts.' },
        ],
      });
      ids.push(paper.id);
    }
    const project = store.createProject({ name: '模型端到端测试', question: '怎样降低检索成本并保留准确率？' });
    store.addToProject(project.id, ids);
    return { projectId: project.id, documentIds: ids };
  } finally { store.close(); }
}

async function fixtureServer() {
  const requests = [];
  const server = http.createServer(async (request, response) => {
    try {
      let raw = '';
      for await (const part of request) raw += part;
      const body = JSON.parse(raw);
      const payload = JSON.parse(body.messages.at(-1).content);
      requests.push({ method: request.method, url: request.url, authorization: request.headers.authorization, body, payload });
      let answer;
      if (Array.isArray(payload.sources) && Array.isArray(payload.fields)) {
        const original = payload.sources.map(source => source.text).join('\n');
        const firstSource = payload.sources[0].id;
        const lastSource = payload.sources.at(-1).id;
        answer = { cells: payload.fields.map(field => ({
          field: field.key,
          value: field.key === 'method' ? 'Method A：自适应 top-k 检索'
            : field.key === 'dataset' ? 'Demo QA'
              : field.key === 'result' ? original.match(/reduced by (\d+%)/)?.[1] ?? '示例结果'
                : field.key === 'limitation' ? '合成小样本不能建立一般性能结论' : '',
          condition: field.key === 'result' ? '相同 GPU；不计索引成本' : '',
          status: field.key === 'question' ? 'not_reported' : 'supported',
          sourceIds: field.key === 'question' ? [] : [field.key === 'limitation' ? lastSource : firstSource],
        })) };
      } else if (Array.isArray(payload.cells)) {
        answer = { paragraphs: [{ text: '本地测试草稿：两篇合成论文使用相同检索方法；成本结果仍需按实验条件核对。', sourceIds: payload.sourceIds }] };
      } else throw new Error('Fixture received an unexpected request shape');
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }], usage: { prompt_tokens: 200, completion_tokens: 80 } }));
    } catch {
      response.writeHead(400, { 'Content-Type': 'application/json' });
      response.end('{"error":"Invalid local test fixture request"}');
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { requests, baseUrl: `http://127.0.0.1:${server.address().port}/v1`, close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }) };
}

test('真实模型桌面流程：免密设置、发送同意、逐篇引用、草稿及重开恢复', { timeout: 150000 }, async () => {
  const dataDir = mkdtempSync(join(TEST_ROOT, 'model-profile-'));
  const fixture = await fixtureServer();
  const seeded = seedProfile(dataDir);
  let app;
  try {
    console.log('模型 E2E：启动隔离桌面与本地确定性服务');
    app = await electron.launch({ executablePath: require('electron'), args: [ROOT], env: { ...launchEnv, PAPER_DATA_DIR: dataDir }, timeout: 30000 });
    const page = await app.firstWindow();
    await expect(page.getByRole('heading', { name: '我的文献库', exact: true })).toBeVisible();
    assert.equal(fixture.requests.length, 0, '启动默认离线，不请求模型');

    await page.getByRole('button', { name: '模型设置', exact: true }).click();
    await page.getByLabel('API 基础地址', { exact: true }).fill(fixture.baseUrl);
    await page.getByLabel('模型名称', { exact: true }).fill('fixture-local-chat');
    await page.getByLabel('输入单价（美元 / 百万 tokens）', { exact: true }).fill('1');
    await page.getByLabel('输出单价（美元 / 百万 tokens）', { exact: true }).fill('2');
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await expect(page.getByText('设置已保存。', { exact: true }).first()).toBeVisible();
    const saved = await page.evaluate(() => window.paperApi.getSettings());
    assert.equal(saved.baseUrl, fixture.baseUrl);
    assert.equal(saved.model, 'fixture-local-chat');
    assert.equal(saved.hasKey, false);
    assert.equal('apiKey' in saved, false);
    assert.equal(fixture.requests.length, 0, '保存设置不验证密钥、不发送模型请求');

    await page.getByRole('button', { name: '模型端到端测试', exact: true }).first().click();
    await page.getByRole('button', { name: '开始比较', exact: true }).click();
    const compare = page.getByRole('dialog', { name: '开始跨篇比较', exact: true });
    await expect(compare).toBeVisible();
    await compare.getByRole('combobox').selectOption('model');
    await expect(compare.getByText('fixture-local-chat', { exact: true })).toBeVisible();
    const create = compare.getByRole('button', { name: '创建比较任务', exact: true });
    await expect(create).toBeDisabled();
    assert.equal(fixture.requests.length, 0, '缺发送同意时不能建立模型任务');
    await compare.getByRole('checkbox', { name: '我确认向以上模型发送本次范围的论文文本', exact: true }).check();
    await expect(create).toBeEnabled();
    await create.click();
    console.log('模型 E2E：逐篇抽取与来源校验');
    await expect(page.getByText('处理完成 2 / 2', { exact: true })).toBeVisible({ timeout: 30000 });
    assert.equal(fixture.requests.length, 2);
    const extractRequests = [...fixture.requests];
    for (const [index, request] of extractRequests.entries()) {
      assert.equal(request.method, 'POST');
      assert.equal(request.url, '/v1/chat/completions');
      assert.equal(request.authorization, undefined);
      assert.equal(request.body.model, 'fixture-local-chat');
      assert.equal(request.payload.sources.length, 2);
      assert.ok(request.payload.sources.every(source => source.id.startsWith(`${seeded.documentIds[index]}:`)), '逐篇请求不得混入另一篇来源');
    }
    const completed = await page.evaluate(async projectId => (await window.paperApi.listTasks(projectId))[0], seeded.projectId);
    assert.equal(completed.status, 'done');
    assert.equal(completed.items.length, 2);
    assert.ok(completed.totalCost > 0);
    const knownSources = new Set(extractRequests.flatMap(request => request.payload.sources.map(source => source.id)));
    for (const item of completed.items) for (const cell of item.result.cells) {
      if (cell.status === 'supported') assert.ok(cell.sourceIds.length > 0);
      assert.ok(cell.sourceIds.every(id => knownSources.has(id)));
      for (const fact of cell.facts ?? []) assert.ok(fact.sourceIds.every(id => knownSources.has(id)));
    }
    await page.locator('.source-details summary').first().click();
    await expect(page.locator('.source-link').first()).toBeVisible();

    await page.getByRole('button', { name: '生成分组草稿', exact: true }).click();
    const draft = page.getByRole('dialog', { name: '生成分组综述草稿', exact: true });
    const generate = draft.getByRole('button', { name: '发送并生成', exact: true });
    await expect(generate).toBeDisabled();
    assert.equal(fixture.requests.length, 2, '草稿缺发送同意时不得请求服务');
    await draft.getByRole('checkbox', { name: '确认发送已核对字段与来源标识', exact: true }).check();
    await generate.click();
    await expect(page.getByLabel('综述草稿', { exact: true })).toHaveValue(/本地测试草稿/, { timeout: 30000 });
    const synthesisRequests=fixture.requests.slice(2);
    assert.ok(synthesisRequests.length>=1,'单组汇总覆盖全部选定论文；多组综合由第二版专门流程验证');
    for(const {payload} of synthesisRequests){assert.ok(payload.sourceIds.every(id=>knownSources.has(id)));assert.ok(payload.sources.every(s=>payload.sourceIds.includes(s.id)),'只回取该层授权的原始来源');}
    const leaf=synthesisRequests.filter(r=>r.payload.context.scope==='规则分组内原始事实归纳').flatMap(r=>r.payload.cells);
    assert.ok(leaf.some(cell => cell.value === '11%' && cell.condition === '相同 GPU；不计索引成本' && cell.sourceIds.every(id => id.startsWith('model-fixture-1:'))));
    assert.ok(leaf.some(cell => cell.value === '12%' && cell.condition === '相同 GPU；不计索引成本' && cell.sourceIds.every(id => id.startsWith('model-fixture-2:'))));
    const completedRequests=fixture.requests.length;
    const written = await page.evaluate(id => window.paperApi.listDrafts(id), completed.id);
    assert.equal(written.length, 1);
    assert.ok(written[0].text.includes('本地测试草稿'));
    assert.ok(written[0].text.includes('来源：['));

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1000, 680));
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await app.close(); app = null;
    app = await electron.launch({ executablePath: require('electron'), args: [ROOT], env: { ...launchEnv, PAPER_DATA_DIR: dataDir }, timeout: 30000 });
    const reopened = await app.firstWindow();
    await expect(reopened.getByRole('heading', { name: '我的文献库', exact: true })).toBeVisible();
    const restored = await reopened.evaluate(async id => ({ task: await window.paperApi.getTask(id), drafts: await window.paperApi.listDrafts(id), settings: await window.paperApi.getSettings() }), completed.id);
    assert.equal(restored.task.status, 'done');
    assert.equal(restored.task.totalCost, completed.totalCost);
    assert.equal(restored.drafts[0].id, written[0].id);
    assert.equal(restored.settings.hasKey, false);
    assert.equal(fixture.requests.length, completedRequests, '重启不重新发送已完成模型调用');
  } finally {
    if (app) await app.close();
    await fixture.close();
    const local = relative(TEST_ROOT, resolve(dataDir));
    assert.ok(local && !local.startsWith('..') && !isAbsolute(local), '隔离测试 profile 必须处于 test-results 内');
    rmSync(dataDir, { recursive: true, force: true });
  }
});
