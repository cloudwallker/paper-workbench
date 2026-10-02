import test from 'node:test';
import assert from 'node:assert/strict';
import { _electron as electron, expect } from '@playwright/test';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT=resolve(fileURLToPath(new URL('../../',import.meta.url)));
const TEST_ROOT=join(ROOT,'test-results'),executable=join(ROOT,'release','v2','win-unpacked','论文AI阅读器.exe');
const environment={...process.env,PAPER_START_HIDDEN:'1'};delete environment.ELECTRON_RUN_AS_NODE;

test('第二版实际Windows包版本、原页解析及关闭重开持久化', {timeout:60000,skip:process.platform!=='win32'||!existsSync(executable)},async()=>{
  mkdirSync(TEST_ROOT,{recursive:true});const dataDir=mkdtempSync(join(TEST_ROOT,'packaged-v2-'));let app;
  const launch=()=>electron.launch({executablePath:executable,args:[],env:{...environment,PAPER_DATA_DIR:dataDir},timeout:30000});
  try {
    app=await launch();assert.deepEqual(await app.evaluate(({app})=>({version:app.getVersion(),packaged:app.isPackaged})),{version:'0.2.0',packaged:true});
    const page=await app.firstWindow();await expect(page.getByRole('heading',{name:'我的文献库',exact:true})).toBeVisible();
    await app.evaluate(({dialog},filename)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[filename]});},join(ROOT,'tests','fixtures','cjk-reading.pdf'));
    await page.getByRole('button',{name:'导入 PDF',exact:true}).click();await expect(page.getByText('1 篇论文',{exact:true})).toBeVisible();await expect(page.locator('.parse-progress')).toHaveCount(0,{timeout:30000});
    const doc=await page.evaluate(async()=>{const list=await window.paperApi.listDocuments();return window.paperApi.getDocument(list.items[0].id);});assert.match(doc.pages[0].text,/中文论文离线阅读/);
    await page.evaluate(id=>window.paperApi.saveEvidence({documentId:id,page:1,text:'保留实验条件与原文来源',field:'method',value:'packaged persistence',confirmed:true}),doc.id);
    const window=await app.browserWindow(page),capture=await window.evaluate(win=>win.capturePage(undefined,{stayHidden:true}).then(image=>image.toPNG().toString('base64')));writeFileSync(join(TEST_ROOT,'v2-packaged.png'),Buffer.from(capture,'base64'));
    await app.close();app=await launch();const reopened=await app.firstWindow();await expect(reopened.getByRole('heading',{name:'我的文献库',exact:true})).toBeVisible();
    const evidence=await reopened.evaluate(id=>window.paperApi.listEvidence(id),doc.id);assert.equal(evidence[0].value,'packaged persistence');assert.equal((await reopened.evaluate(()=>window.paperApi.appInfo())).version,'0.2.0');
  } finally {
    if(app)await app.close();const local=relative(TEST_ROOT,resolve(dataDir));assert.ok(local&&!local.startsWith('..')&&!isAbsolute(local));rmSync(dataDir,{recursive:true,force:true});
  }
});
