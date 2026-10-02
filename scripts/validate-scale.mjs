import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createStore } from '../desktop/store.mjs';
import { createQueue } from '../desktop/queue.mjs';

const profile=await fs.mkdtemp(path.join(os.tmpdir(),'paper-scale-v2-'));
const store=createStore(path.join(profile,'research.db'));
const report={date:'2026-10-02',kind:'合成工程负载；不代表真实论文模型准确率/吞吐/实际收费',hardware:{cpu:os.cpus()[0]?.model,logicalCpus:os.cpus().length,memoryBytes:os.totalmem(),platform:process.platform,arch:process.arch,node:process.versions.node},metadata:{},runs:[]};
let peak=process.memoryUsage().rss;const sample=()=>{peak=Math.max(peak,process.memoryUsage().rss);};
try{
  const ids=[];for(let i=0;i<1000;i++){const d=store.addDocument({id:'scale-'+i,sha256:'synthetic-'+i,title:`Synthetic retrieval ${i}`,fileName:`synthetic-${i}.pdf`,pageCount:1,pages:i<100?[{page:1,text:`Method ${i}: retrieval costs 12 ms on CPU. `.repeat(12)}]:[]});ids.push(d.id);if(i%40===0)sample();}
  const first=performance.now(),page=store.listDocuments({offset:0,limit:40,metadataOnly:true});report.metadata={total:page.total,firstPage:page.items.length,firstPageMs:performance.now()-first,payloadBytes:Buffer.byteLength(JSON.stringify(page)),fullTextSent:page.items.some(d=>d.pages.length>0)};
  for(const count of [3,10,50,100]){
    const project=store.createProject({name:`Load ${count}`,question:'What retrieval method and cost are reported?'});store.addToProject(project.id,ids.slice(0,count));
    const task=store.createTask({projectId:project.id,mode:'model',settings:{baseUrl:'http://localhost:1/v1',model:'deterministic-load',inputPrice:0,outputPrice:0},budgetUsd:1});
    let calls=0;const started=performance.now();
    await createQueue(store,{provider:{estimateCost:()=>0,extractFields:async(_settings,input)=>{calls++;sample();return{cost:0,usage:{inputTokens:Math.ceil(JSON.stringify(input).length/4),outputTokens:20},cells:input.fields.map(f=>({field:f.key,value:f.key==='method'?'Deterministic fixture method':'',status:f.key==='method'?'supported':'not_reported',sourceIds:f.key==='method'?[input.sources[0].id]:[],condition:'CPU'}))};}}}).start(task.id);
    const result=store.getTask(task.id),elapsed=performance.now()-started;sample();
    if(result.coverage.done!==count || result.documentIds.length!==count || calls!==count)throw new Error('负载范围被截断或重复请求');
    report.runs.push({selected:count,done:result.coverage.done,failed:result.coverage.failed,pending:result.coverage.pending,requests:calls,elapsedMs:elapsed,papersPerSecond:count/(elapsed/1000),recordedCostUsd:result.totalCost,peakRssBytes:peak});
  }
  report.peakRssBytes=peak;report.memoryMethod='运行中及阶段边界采样process.memoryUsage().rss；不包含Electron UI/远程服务，非操作系统绝对峰值。';
  await fs.mkdir(new URL('../docs/validation/',import.meta.url),{recursive:true});
  await fs.writeFile(new URL('../docs/validation/scale-2026-10-02.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({metadata:report.metadata,runs:report.runs,peakRssBytes:peak},null,2));
}finally{store.close();await fs.rm(profile,{recursive:true,force:true});}
