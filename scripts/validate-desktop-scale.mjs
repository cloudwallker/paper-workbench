import { _electron as electron, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { createStore } from '../desktop/store.mjs';

const root=process.cwd(),testRoot=path.join(root,'test-results');await fs.mkdir(testRoot,{recursive:true});
const dataDir=await fs.mkdtemp(path.join(testRoot,'desktop-scale-')),ids=[];let app;
const store=createStore(path.join(dataDir,'research.db'));
const project=store.createProject({name:'合成目录规模检查',question:'Metadata and offline processing'});
for(let index=0;index<1000;index++){const id=createHash('sha256').update(`synthetic-metadata-${index}`).digest('hex');ids.push(id);store.addDocument({id,sha256:id,title:`Synthetic metadata ${index}`,fileName:`metadata-${index}.pdf`,pageCount:1,pages:[]});}
store.addToProject(project.id,ids.slice(0,100));store.close();
const env={...process.env,PAPER_DATA_DIR:dataDir,PAPER_START_HIDDEN:'1'};delete env.ELECTRON_RUN_AS_NODE;
const report={date:'2026-10-02',kind:'真实隐藏Windows 0.2.0运行包；合成元数据及离线队列，不代表真实论文、模型吞吐或语义准确率',hardware:{cpu:os.cpus()[0].model,logicalCpus:os.cpus().length,memoryBytes:os.totalmem()},metadata:{},runs:[],memorySamples:[]};
try {
  const started=performance.now();app=await electron.launch({executablePath:path.join(root,'release/v2/win-unpacked/论文AI阅读器.exe'),args:[],env,timeout:30000});
  const page=await app.firstWindow();await expect(page.getByRole('heading',{name:'我的文献库',exact:true})).toBeVisible();await expect(page.locator('.paper-card')).toHaveCount(40);
  const firstScreenMs=performance.now()-started,list=await page.evaluate(()=>window.paperApi.listDocuments());
  report.metadata={total:list.total,firstPage:list.items.length,startToFirst40CardsMs:firstScreenMs,payloadBytes:Buffer.byteLength(JSON.stringify(list)),fullTextSent:list.items.some(d=>d.pages.length>0)};
  async function sample(){report.memorySamples.push(await app.evaluate(({app})=>app.getAppMetrics().map(p=>({type:p.type,workingSetKiB:p.memory.workingSetSize,peakWorkingSetKiB:p.memory.peakWorkingSetSize}))));}
  await sample();
  for(const count of [3,10,50,100]) {
    const began=performance.now(),task=await page.evaluate(input=>window.paperApi.createTask(input),{projectId:project.id,documentIds:ids.slice(0,count),mode:'evidence',scopeMode:'subset'});
    let completed;
    for(let attempt=0;attempt<300;attempt++){completed=await page.evaluate(id=>window.paperApi.getTask(id),task.id);if(completed.status==='done')break;await delay(10);}
    if(completed.status!=='done'||completed.coverage.done!==count)throw new Error('离线队列范围未完整完成');
    report.runs.push({selected:count,done:completed.coverage.done,failed:completed.coverage.failed,pending:completed.coverage.pending,elapsedMs:performance.now()-began,recordedCostUsd:completed.totalCost});await sample();
  }
  report.memory={scope:'仅本测试app.getAppMetrics；各采样时点工作集之和与各进程峰值之和，后者不等于同时发生的OS绝对峰值',maxSampledWorkingSetKiB:Math.max(...report.memorySamples.map(s=>s.reduce((n,p)=>n+p.workingSetKiB,0))),maxSumProcessPeakWorkingSetKiB:Math.max(...report.memorySamples.map(s=>s.reduce((n,p)=>n+p.peakWorkingSetKiB,0)))};
  await app.close();app=null;const readback=createStore(path.join(dataDir,'research.db'));report.requestLedgerCount=readback.listRequests().length;readback.close();
  await fs.mkdir(path.join(root,'docs/validation'),{recursive:true});
  await fs.writeFile(path.join(root,'docs/validation/desktop-scale-2026-10-02.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({...report,memorySamples:undefined},null,2));
} finally {
  if(app)await app.close();const relative=path.relative(testRoot,path.resolve(dataDir));if(!relative||relative.startsWith('..')||path.isAbsolute(relative))throw new Error('Invalid test cleanup path');await fs.rm(dataDir,{recursive:true,force:true});
}
