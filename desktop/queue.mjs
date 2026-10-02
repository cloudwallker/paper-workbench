import { setImmediate as yieldTurn } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { buildSources, combineCells, evidenceCells } from './domain.mjs';

function snapshotGroups(sources) {
  const groups = []; let group = [], length = 0;
  for (const source of sources) {
    if (length + source.text.length > 12000 && group.length) { groups.push(group); group = []; length = 0; }
    group.push(source); length += source.text.length;
  }
  if (group.length) groups.push(group);
  return groups;
}

export function createQueue(store, { provider = {}, getCredential = () => '' } = {}) {
  let chain = Promise.resolve();
  const controls = new Map();

  async function execute(taskId, control) {
    const snapshot = store.getTask(taskId);
    if (snapshot.stale || control.paused || control.cancelled) { store.setTaskStatus(taskId, control.cancelled ? 'cancelled' : 'paused'); return; }
    store.setTaskStatus(taskId, 'running');
    for (const initial of snapshot.items) {
      await yieldTurn();
      if (control.paused || control.cancelled) break;
      const task = store.getTask(taskId);
      if (task.stale) { control.paused = true; break; }
      const job = task.items.find(item => item.documentId === initial.documentId);
      if (job.status !== 'pending') continue;
      const document = store.getDocument(job.documentId);
      if (document.revision !== job.revision) { store.saveJob(taskId, document.id, { status: 'obsolete' }); control.paused = true; break; }
      if (snapshot.mode === 'evidence') {
        const fields = job.fieldsToUpdate ? snapshot.fields.filter(f=>job.fieldsToUpdate.includes(f.key)) : snapshot.fields;
        store.saveJob(taskId, document.id, { status: 'done', result: { cells: [...(job.reusedCells ?? []),...evidenceCells(store.listEvidence(document.id), fields)] } });
        continue;
      }
      // New tasks use the text that was frozen with the task. Older persisted
      // tasks lack that snapshot and keep their original compatibility path.
      const groups = snapshot.sources === undefined ? buildSources(document) : snapshotGroups(snapshot.sources[document.id] ?? []);
      if (!groups.length) { store.saveJob(taskId, document.id, { status: 'failed', error: '此论文尚无可抽取文本；请先完成解析或使用人工证据整理' }); continue; }
      const outputs = [...job.outputs];
      let cost = job.cost;
      for (let chunk = job.nextChunk; chunk < groups.length; chunk++) {
        if (control.paused || control.cancelled) break;
        const current = store.getTask(taskId);
        if (current.stale) { control.paused = true; break; }
        const estimate = provider.estimateCost(snapshot.settings, groups[chunk].reduce((n, s) => n + s.text.length, 0) + snapshot.question.length + 2000);
        if (current.reservedEstimatedCostUsd===null || current.totalCost + (current.reservedEstimatedCostUsd ?? 0) + estimate > current.budgetUsd) {
          store.saveJob(taskId, document.id, { status: 'pending', error: current.reservedEstimatedCostUsd===null?'历史未知请求缺少费用估计，无法核实预算；请先核对服务商账单。':'预算不足以同时预留未知调用与下一次请求的估计费用，请提高预算后继续' });
          control.paused = true; break;
        }
        let requestId,requestState;
        try {
          const apiKey = await getCredential(snapshot.settings);
          // Credential retrieval can yield while another paper is revised.
          // Nothing has been sent yet, so leave this checkpoint pending.
          if (control.paused || control.cancelled || store.getTask(taskId).stale) { control.paused = true; break; }
          if (!store.saveJob(taskId, document.id, { status: 'running', error: '' })) { control.paused = true; break; }
          requestId=randomUUID();requestState={requestId,kind:'extraction',taskId,documentId:document.id,chunk,inputRevision:job.revision,sourceIds:groups[chunk].map(s=>s.id),attempts:1,status:'sending',estimate};
          store.saveRequest?.(requestId,requestState);
          control.controller = new AbortController();
          const fields = job.fieldsToUpdate ? snapshot.fields.filter(f=>job.fieldsToUpdate.includes(f.key)) : snapshot.fields;
          const result = await provider.extractFields(snapshot.settings, { question: snapshot.question, sources: groups[chunk], fields }, { apiKey, signal: control.controller.signal });
          cost += result.cost; outputs.push(result);
          if (!store.saveJob(taskId, document.id, { status: chunk === groups.length - 1 ? 'done' : 'pending', nextChunk: chunk + 1, outputs, cost, result: chunk === groups.length - 1 ? { cells: [...(job.reusedCells ?? []),...combineCells(outputs, fields)] } : null },{id:requestId,snapshot:{...requestState,status:'received',cost:result.cost,usage:result.usage}})) {
            control.paused = true; break;
          }
        } catch (error) {
          if (Number.isFinite(error.cost) && error.cost >= 0) cost += error.cost;
          store.saveJob(taskId, document.id, { status: error.uncertain ? 'unknown' : 'failed', error: error.uncertain ? '外部调用结果未知；重试可能重复收费' : String(error.message || '模型请求失败'), outputs, cost },requestId?{id:requestId,snapshot:{...requestState,status:error.uncertain?'unknown':'failed',...(Number.isFinite(error.cost)&&error.cost>=0?{cost:error.cost}:{}),...(error.usage?{usage:error.usage}:{})}}:undefined);
          if (error.uncertain) control.paused = true;
          break;
        } finally { control.controller = null; }
      }
    }
    const latest = store.getTask(taskId);
    if (control.cancelled) {
      for (const job of latest.items) if (job.status === 'pending') store.saveJob(taskId, job.documentId, { status: 'cancelled' });
      store.setTaskStatus(taskId, 'cancelled');
    } else if (control.paused || latest.stale || latest.items.some(i => i.status === 'unknown' || i.status === 'pending' || i.status === 'obsolete')) store.setTaskStatus(taskId, 'paused');
    else store.setTaskStatus(taskId, latest.items.every(i => i.status === 'done') ? 'done' : 'failed');
  }

  const queue = {
    start(taskId) {
      if (controls.has(taskId)) return controls.get(taskId).promise;
      const task = store.getTask(taskId);
      if (task.status === 'done') return Promise.resolve();
      const control = { paused: false, cancelled: false, controller: null, promise: null };
      control.promise = chain.then(() => execute(taskId, control)).catch(() => { store.setTaskStatus(taskId, 'failed'); }).finally(() => controls.delete(taskId));
      controls.set(taskId, control); chain = control.promise;
      return control.promise;
    },
    pause(taskId) { const c = controls.get(taskId); if (c) c.paused = true; store.setTaskStatus(taskId, 'paused'); },
    cancel(taskId) {
      const c = controls.get(taskId);
      if (c) { c.cancelled = true; c.controller?.abort(); }
      // Queued tasks already have a control but may never enter execute's
      // cleanup loop. Persist cancellation immediately for every pending job.
      for (const job of store.getTask(taskId).items) if (job.status === 'pending') store.saveJob(taskId, job.documentId, { status: 'cancelled' });
      store.setTaskStatus(taskId, 'cancelled');
    },
    async resume(taskId, { retryUnknown = false, retryFailed = true, budgetUsd } = {}) {
      if (controls.has(taskId)) await controls.get(taskId).promise;
      if (budgetUsd !== undefined) store.setTaskBudget(taskId, budgetUsd);
      const task = store.getTask(taskId);
      if (task.stale) throw new Error('材料已修订，请创建新任务复核；已完成的历史结果仍保留');
      // Legacy checkpoints predate request ledgers. Reserve their frozen input
      // estimate before changing unknown to pending, so the risk cannot vanish.
      for(const job of task.items.filter(j=>j.status==='unknown'))if(!store.listRequests().some(r=>r.taskId===taskId && r.documentId===job.documentId && ['unknown','sending'].includes(r.status))){const groups=snapshotGroups(task.sources?.[job.documentId] ?? buildSources(store.getDocument(job.documentId)).flat()),group=groups[job.nextChunk];const estimate=group?provider.estimateCost(task.settings,group.reduce((n,s)=>n+s.text.length,0)+task.question.length+2000):undefined;store.saveRequest(randomUUID(),{kind:'extraction',taskId,documentId:job.documentId,chunk:job.nextChunk,status:'unknown',estimate,legacyRecovered:true});}
      for (const job of task.items) if (job.status === 'failed' && retryFailed || job.status === 'unknown' && retryUnknown) store.saveJob(taskId, job.documentId, { status: 'pending', error: '' });
      return queue.start(taskId);
    },
    recover() { store.recoverTasks();store.recoverReviewRuns?.(); }
  };
  return queue;
}
