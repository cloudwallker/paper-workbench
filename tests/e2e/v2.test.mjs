import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { _electron as electron, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync, readdirSync } from 'node:fs';
import { createStore } from '../../desktop/store.mjs';

const require = createRequire(import.meta.url);
const ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const TEST_ROOT = join(ROOT, 'test-results');
mkdirSync(TEST_ROOT, { recursive: true });
const launchEnv = { ...process.env, PAPER_START_HIDDEN: '1' };
delete launchEnv.ELECTRON_RUN_AS_NODE;

function seed(dataDir, count = 1) {
  const store = createStore(join(dataDir, 'research.db'));
  mkdirSync(join(dataDir, 'documents'), { recursive: true });
  try {
    const ids = [];
    const bytes = readFileSync(join(ROOT, 'tests', 'fixtures', 'retrieval-study-1.pdf'));
    for (let i = 1; i <= count; i++) {
      const uniqueBytes = Buffer.concat([bytes, Buffer.from(`\n% isolated fixture ${i}\n`)]);
      const sha256 = createHash('sha256').update(uniqueBytes).digest('hex');
      writeFileSync(join(dataDir, 'documents', `${sha256}.pdf`), uniqueBytes);
      const d = store.addDocument({ id: sha256, sha256,
        title: `第二版论文 ${String(i).padStart(3, '0')}`, fileName: 'retrieval-study-1.pdf', pageCount: 2,
        pages: [{ page: 1, label: 'i', text: 'Method A uses adaptive top-k. Dataset Demo QA.' },
          { page: 2, label: '7', text: 'Limitations: small synthetic sample. Cost excludes indexing.' }] });
      ids.push(d.id);
    }
    const project = store.createProject({ name: '第二版界面验收', question: '哪些证据可在相同条件下比较？' });
    store.addToProject(project.id, ids);
    return { ids, projectId: project.id };
  } finally { store.close(); }
}

async function withApp(count, fn) {
  const dataDir = mkdtempSync(join(TEST_ROOT, 'v2-profile-'));
  const seeded = seed(dataDir, count);
  let app;
  try {
    app = await electron.launch({ executablePath: require('electron'), args: [ROOT], env: { ...launchEnv, PAPER_DATA_DIR: dataDir }, timeout: 30000 });
    const page = await app.firstWindow();
    await expect(page.getByRole('heading', { name: '我的文献库', exact: true })).toBeVisible();
    await fn({ app, page, dataDir, seeded, reopen:async()=>{await app.close();app=await electron.launch({executablePath:require('electron'),args:[ROOT],env:{...launchEnv,PAPER_DATA_DIR:dataDir},timeout:30000});return app.firstWindow();} });
  } finally {
    if (app) await app.close();
    const local = relative(TEST_ROOT, resolve(dataDir));
    assert.ok(local && !local.startsWith('..') && !isAbsolute(local));
    rmSync(dataDir, { recursive: true, force: true });
  }
}

// 捕获把命中页错误地当作当前页、裁图未持久化或偷偷外发选区的回归。
test('第二版：全文命中回到原页、印刷页标签及裁图本地保存', { timeout: 75000 }, async () => {
  await withApp(1, async ({ app, page, seeded }) => {
    const outbound = [];
    page.on('request', request => { if (/^https?:/.test(request.url())) outbound.push(request.url()); });
    await page.getByRole('button', { name: '打开 第二版论文 001', exact: true }).click();
    await expect(page.locator('.paper-reader-text-layer')).toContainText('Method A');
    await page.getByLabel('全文检索', { exact: true }).fill('limitations');
    await page.getByRole('button', { name: '查找全文', exact: true }).click();
    await page.getByRole('button', { name: /PDF 第 2 页.*印刷页 7/ }).click();
    await expect(page.getByLabel('页码', { exact: true })).toHaveValue('2');
    await expect(page.locator('.paper-reader-page-label')).toContainText('印刷页 7');
    await page.getByRole('button', { name: '框选区域', exact: true }).click();
    const box = await page.locator('.paper-reader-page').boundingBox();
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.down(); await page.mouse.move(box.x + 150, box.y + 100); await page.mouse.up();
    await expect(page.getByAltText('待保存的本地裁图')).toBeVisible();
    await page.getByLabel('原文片段', { exact: true }).fill('选区中的限制描述');
    await page.getByLabel('证据结论', { exact: true }).fill('小样本限制结论范围');
    await page.getByRole('button', { name: '保存证据', exact: true }).click();
    const saved = await page.evaluate(id => window.paperApi.listEvidence(id), seeded.ids[0]);
    assert.match(saved[0].crop, /^data:image\/png;base64,/);
    assert.equal(saved[0].page, 2); assert.equal(saved[0].pageLabel, '7');
    await expect(page.locator('.evidence-card')).toContainText('小样本限制结论范围');
    assert.deepEqual(outbound, [], '查找和裁图保存必须保持离线');
    if(process.env.PAPER_SCREENSHOTS==='1'){
      const png=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].capturePage(undefined,{stayHidden:true})).toPNG().toString('base64'));
      writeFileSync(join(TEST_ROOT,'v2-reader.png'),Buffer.from(png,'base64'));
    }
  });
});

// 捕获跨页选择丢失、任务范围被当前页或后续项目修订改变的回归。
test('第二版：跨页任意子集冻结范围、规则与修订差异', { timeout: 90000 }, async () => {
  await withApp(42, async ({ page, seeded }) => {
    await page.getByRole('button', { name: '第二版界面验收', exact: true }).first().click();
    await page.getByRole('button', { name: '编辑项目规则', exact: true }).click();
    const edit = page.getByRole('dialog', { name: '编辑项目与分组规则', exact: true });
    await edit.getByRole('checkbox', { name: '数据集', exact: true }).check();
    await edit.getByRole('checkbox', { name: '实验条件', exact: true }).check();
    await edit.getByRole('checkbox', { name: '指标口径', exact: true }).uncheck();
    await edit.getByRole('button', { name: '保存项目规则', exact: true }).click();
    await page.getByRole('button', { name: '开始比较', exact: true }).click();
    const compare = page.getByRole('dialog', { name: '开始跨篇比较', exact: true });
    await compare.getByRole('button', { name: '清空比较选择', exact: true }).click();
    const first = compare.locator('.choose-row input').first();
    await first.check();
    const firstId = await first.getAttribute('data-document-id');
    await compare.getByRole('button', { name: '下一页', exact: true }).click();
    const last = compare.locator('.choose-row input').last();
    await last.check();
    const lastId = await last.getAttribute('data-document-id');
    await expect(compare.getByText('本次范围：2 篇论文', { exact: true })).toBeVisible();
    await compare.getByRole('button', { name: '创建比较任务', exact: true }).click();
    await expect(page.getByText('处理完成 2 / 2', { exact: true })).toBeVisible();
    const old = await page.evaluate(async id => (await window.paperApi.listTasks(id))[0], seeded.projectId);
    assert.deepEqual(new Set(old.documentIds), new Set([firstId, lastId]));
    assert.deepEqual(old.groupingRules.by, ['dataset', 'condition']);
    await page.evaluate(id => window.paperApi.saveEvidence({documentId:id,page:1,text:'Method A uses adaptive top-k.',field:'method',value:'新增可追溯方法事实',confirmed:true}), firstId);
    await page.getByRole('button', { name: '任务队列', exact: true }).click();
    await page.locator('.task-list-card').first().click();
    await expect(page.getByText('变更影响', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '刷新比较快照', exact: true }).click();
    await page.getByRole('dialog', { name: '刷新比较快照', exact: true }).getByRole('button', { name: '创建新快照', exact: true }).click();
    await expect(page.getByText('与上一快照的差异', { exact: true })).toBeVisible();
    const current = await page.evaluate(async id => (await window.paperApi.listTasks(id))[0], seeded.projectId);
    assert.equal(current.parentTaskId, old.id);
    assert.deepEqual(new Set(current.documentIds), new Set(old.documentIds));
    if(process.env.PAPER_SCREENSHOTS==='1')await page.screenshot({path:join(TEST_ROOT,'v2-task.png'),fullPage:true});
  });
});

test('文献库跨页统计证据覆盖，切换筛选、空结果和一键清除保持一致', {timeout:60000}, async () => {
  await withApp(42, async ({page, seeded}) => {
    const covered = page.getByRole('button', {name:/已有确认的证据/});
    const pending = page.getByRole('button', {name:/暂无确认的证据/});
    await expect(pending).toContainText('42 篇');
    await page.evaluate(async id => {
      for (const field of ['method','result']) {
        await window.paperApi.saveEvidence({documentId:id,page:1,text:'Method A uses adaptive top-k.',field,value:'测试记录',confirmed:true});
      }
    },seeded.ids[0]);
    await page.reload();
    await expect(covered).toContainText('1 篇');
    await expect(pending).toContainText('41 篇');
    await page.getByRole('button',{name:'下一页',exact:true}).click();
    await expect(page.locator('.pagination')).toContainText('41–42 / 42');
    await covered.click();
    await expect(covered).toHaveAttribute('aria-pressed','true');
    await expect(page.locator('.paper-card')).toHaveCount(1);
    await expect(page.getByRole('button',{name:'打开 第二版论文 001'})).toBeVisible();
    await pending.click();
    await expect(covered).toHaveAttribute('aria-pressed','false');
    await expect(page.locator('.pagination')).toContainText('1–40 / 41');
    await page.getByLabel('搜索论文').fill('论文 001');
    await expect(page.getByRole('heading',{name:'没有匹配的论文'})).toBeVisible();
    await expect(covered).toContainText('1 篇');
    await expect(pending).toContainText('0 篇');
    await page.getByRole('button',{name:'清除筛选'}).click();
    await expect(page.locator('.pagination')).toContainText('1–40 / 42');
    await expect(page.getByLabel('搜索论文')).toHaveValue('');
    await expect(pending).toHaveAttribute('aria-pressed','false');
    await expect(pending).toContainText('41 篇');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  });
});

test('第二版：文献标签和全文筛选生效，备份不包含凭据', { timeout: 60000 }, async () => {
  await withApp(2, async ({ app, page, dataDir, seeded }) => {
    await page.getByRole('button', { name: '打开 第二版论文 001', exact: true }).click();
    await page.getByRole('button', { name: '编辑文献信息', exact: true }).click();
    await page.getByLabel('文献标签', { exact: true }).fill('已复核,检索');
    await page.getByRole('button', { name: '保存文献信息', exact: true }).click();
    await page.getByRole('button', { name: '返回文献库', exact: false }).click();
    await page.getByLabel('标签筛选', { exact: true }).fill('已复核');
    await expect(page.getByText('1 篇论文', { exact: true })).toBeVisible();
    await page.getByLabel('全文筛选', { exact: true }).fill('DOES_NOT_EXIST');
    await expect(page.getByText('0 篇论文', { exact: true })).toBeVisible();
    assert.deepEqual((await page.evaluate(id => window.paperApi.getDocument(id), seeded.ids[0])).tags, ['已复核', '检索']);
    await page.getByRole('button', { name: '模型设置', exact: true }).click();
    const backupDir = mkdtempSync(join(TEST_ROOT, 'v2-backup-'));
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, backupDir);
    await page.getByRole('button', { name: '导出本地备份', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '备份已导出' }).first()).toBeVisible();
    const backups=readdirSync(backupDir); assert.equal(backups.length,1);
    assert.equal(JSON.parse(readFileSync(join(backupDir,backups[0],'backup.json'),'utf8')).credentials,false);
    const backupRelative=relative(TEST_ROOT,resolve(backupDir));assert.ok(backupRelative && !backupRelative.startsWith('..') && !isAbsolute(backupRelative));rmSync(backupDir,{recursive:true,force:true});
    const diagnostic = join(dataDir, 'diagnostics.json');
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, diagnostic);
    await page.getByRole('button', { name: '导出脱敏诊断', exact: true }).click();
    await expect.poll(() => { try { return readFileSync(diagnostic, 'utf8'); } catch { return ''; } }).toContain('version');
    const raw = readFileSync(diagnostic, 'utf8');
    assert.equal(raw.includes(dataDir), false); assert.equal(raw.includes('Method A'), false);
  });
});

async function localModel({ holdFirstSynthesis = false } = {}) {
  const requests=[]; let release;
  const held=new Promise(resolve=>{release=resolve;});
  let synthesisCount=0;
  const server=http.createServer(async(request,response)=>{
    try {
      let raw='';for await(const part of request)raw+=part;
      const body=JSON.parse(raw), payload=JSON.parse(body.messages.at(-1).content);
      requests.push(payload);let answer;
      if(payload.purpose){answer={answer:'原文说明采用 adaptive top-k 方法。',background:'top-k 的背景定义需结合具体论文核对。',sourceIds:[payload.sources[0].id]};}
      else if(Array.isArray(payload.cells)){synthesisCount++;if(holdFirstSynthesis && synthesisCount===1)await held;answer={paragraphs:[{text:'全局合成结果：保留不同主题与条件的差异，证据仍需核对。',sourceIds:payload.sourceIds}]};}
      else throw new Error('unexpected local test model request');
      response.writeHead(200,{'Content-Type':'application/json'});response.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(answer)}}],usage:{prompt_tokens:100,completion_tokens:40}}));
    }catch{response.writeHead(400,{'Content-Type':'application/json'});response.end('{"error":"fixture"}');}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  return {requests,baseUrl:`http://127.0.0.1:${server.address().port}/v1`,release,close:async()=>{release();await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});}};
}

test('第二版：真实问答只发送同意的选区，AI回答与人工结论分开并能回到来源', {timeout:90000}, async()=>{
  const fixture=await localModel();
  try{await withApp(1,async({page,seeded})=>{
    await page.evaluate(baseUrl=>window.paperApi.saveSettings({baseUrl,model:'v2-local-model',inputPrice:1,outputPrice:2}),fixture.baseUrl);
    await page.getByRole('button',{name:'模型设置',exact:true}).click();
    await page.getByRole('button',{name:'我的文献库',exact:true}).click();
    await page.getByRole('button',{name:'打开 第二版论文 001',exact:true}).click();
    await expect(page.locator('.paper-reader-text-layer')).toContainText('adaptive top-k');
    await page.evaluate(()=>{const layer=document.querySelector('.paper-reader-text-layer');const walker=document.createTreeWalker(layer,NodeFilter.SHOW_TEXT);let target;for(let n=walker.nextNode();n;n=walker.nextNode())if(n.textContent.includes('adaptive top-k')){target=n;break;}const offset=target.textContent.indexOf('adaptive top-k');const range=document.createRange();range.setStart(target,offset);range.setEnd(target,offset+14);const selected=window.getSelection();selected.removeAllRanges();selected.addRange(range);layer.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));});
    await page.getByLabel('证据结论',{exact:true}).fill('人工结论保持不变');
    await page.getByLabel('证据问题',{exact:true}).fill('top-k 表示什么？');
    await page.getByLabel('问答用途',{exact:true}).selectOption('symbol');
    await expect(page.getByRole('button',{name:'提交证据问答',exact:true})).toBeDisabled();
    assert.equal(fixture.requests.length,0);
    await page.getByRole('checkbox',{name:'确认发送本次问答的原文与问题',exact:true}).check();
    await page.getByRole('button',{name:'提交证据问答',exact:true}).click();
    await expect(page.getByText('原文说明采用 adaptive top-k 方法。',{exact:true})).toBeVisible();
    await expect(page.getByText('top-k 的背景定义需结合具体论文核对。',{exact:true})).toBeVisible();
    await expect(page.getByLabel('证据结论',{exact:true})).toHaveValue('人工结论保持不变');
    assert.equal(fixture.requests.length,1);assert.equal(fixture.requests[0].purpose,'symbol');
    assert.equal(fixture.requests[0].sources.length,1);assert.equal(fixture.requests[0].sources[0].text,'adaptive top-k');
    assert.ok(fixture.requests[0].sources[0].id.startsWith(seeded.ids[0]+':'));
    await page.locator('.evidence-question .source-link').click();
    await expect(page.getByLabel('页码',{exact:true})).toHaveValue('1');
    await expect(page.locator('.source-snapshot')).toContainText('问答来源');
    await expect(page.locator('.source-snapshot p')).toHaveText('adaptive top-k');
    const history=await page.evaluate(id=>window.paperApi.listAnswers(id),seeded.ids[0]);
    assert.equal(history.length,1);assert.equal(history[0].question,'top-k 表示什么？');assert.equal(history[0].sources[0].text,'adaptive top-k');
  });}finally{await fixture.close();}
});

test('第二版：全局综述暂停检查点在重开后恢复，生成稿不覆盖未保存人工内容', {timeout:120000},async()=>{
  const fixture=await localModel({holdFirstSynthesis:true});
  try{await withApp(2,async({page,seeded,reopen})=>{
    const taskId=await page.evaluate(async({baseUrl,seeded})=>{
      await window.paperApi.saveSettings({baseUrl,model:'v2-local-model',inputPrice:1,outputPrice:2});
      await window.paperApi.updateProject(seeded.projectId,{groupingRules:{by:['topic']}});
      for(const [i,id]of seeded.ids.entries()){
        await window.paperApi.setPaperMetadata(seeded.projectId,id,{topic:`主题${i+1}`,dataset:'Demo QA',metric:'成本',condition:'相同硬件'});
        await window.paperApi.saveEvidence({documentId:id,page:1,text:'Method A uses adaptive top-k.',field:'method',value:'adaptive top-k',confirmed:true});
      }
      return(await window.paperApi.createTask({projectId:seeded.projectId,mode:'evidence'})).id;
    },{baseUrl:fixture.baseUrl,seeded});
    await page.getByRole('button',{name:'任务队列',exact:true}).click();
    await page.locator('.task-list-card').first().click();
    await expect(page.getByText('处理完成 2 / 2',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'生成分组草稿',exact:true}).click();
    const modal=page.getByRole('dialog',{name:'生成分组综述草稿',exact:true});
    await modal.getByRole('checkbox',{name:'确认发送已核对字段与来源标识',exact:true}).check();
    await modal.getByRole('button',{name:'发送并生成',exact:true}).click();
    await expect.poll(()=>fixture.requests.length).toBe(1);
    await expect(page.getByRole('button',{name:'暂停综述',exact:true})).toBeVisible();
    await page.getByRole('button',{name:'暂停综述',exact:true}).click();fixture.release();
    await expect(page.getByRole('button',{name:'继续综述',exact:true})).toBeEnabled({timeout:15000});
    const paused=(await page.evaluate(id=>window.paperApi.listReviewRuns(id),taskId))[0];
    assert.equal(paused.status,'paused');assert.equal(paused.steps[0].status,'done');assert.equal(paused.steps[0].attempts,1);assert.ok(paused.totalCost>0);
    const reopened=await reopen();
    await reopened.getByRole('button',{name:'任务队列',exact:true}).click();await reopened.locator('.task-list-card').first().click();
    await expect(reopened.getByRole('button',{name:'继续综述',exact:true})).toBeVisible();
    assert.equal(fixture.requests.length,1,'重开不重发已完成综述步骤');
    await reopened.getByLabel('综述草稿',{exact:true}).fill('尚未保存的人工综合判断');
    await reopened.getByRole('button',{name:'继续综述',exact:true}).click();
    await reopened.getByRole('dialog',{name:'继续全局综述',exact:true}).getByRole('button',{name:'从综述检查点继续',exact:true}).click();
    await expect.poll(async()=> (await reopened.evaluate(id=>window.paperApi.listReviewRuns(id),taskId))[0].status).toBe('done');
    await expect(reopened.getByLabel('综述草稿',{exact:true})).toHaveValue('尚未保存的人工综合判断');
    const completed=(await reopened.evaluate(id=>window.paperApi.listReviewRuns(id),taskId))[0];
    assert.equal(completed.steps[0].attempts,1);assert.equal(fixture.requests.length,3,'两个规则组分别归纳后，全局合并一次；恢复不重发第一步');
    const drafts=await reopened.evaluate(id=>window.paperApi.listDrafts(id),taskId);
    assert.match(drafts[0].text,/全局合成结果/);
    assert.ok(fixture.requests.at(-1).sourceIds.every(id=>id.startsWith('ev:')),'合并仍引用原始证据ID');
    await reopened.getByRole('button',{name:'保存草稿版本',exact:true}).click();
    assert.equal((await reopened.evaluate(id=>window.paperApi.listDrafts(id),taskId))[0].text,'尚未保存的人工综合判断');
    await reopened.locator('.review-runs details summary').click();
    if(process.env.PAPER_SCREENSHOTS==='1')await reopened.screenshot({path:join(TEST_ROOT,'v2-review.png'),fullPage:true});
  });}finally{await fixture.close();}
});
