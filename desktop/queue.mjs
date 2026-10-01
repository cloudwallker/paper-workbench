import { setImmediate as yieldTurn } from 'node:timers/promises';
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
        store.saveJob(taskId, document.id, { status: 'done', result: { cells: evidenceCells(store.listEvidence(document.id), snapshot.fields) } });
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
        if (current.totalCost + estimate > current.budgetUsd) {
          store.saveJob(taskId, document.id, { status: 'pending', error: '预算不足以预留下一次请求的估计费用，请提高预算后继续' });
          control.paused = true; break;
        }
        try {
          const apiKey = await getCredential(snapshot.settings);
          // Credential retrieval can yield while another paper is revised.
          // Nothing has been sent yet, so leave this checkpoint pending.
          if (control.paused || control.cancelled || store.getTask(taskId).stale) { control.paused = true; break; }
          if (!store.saveJob(taskId, document.id, { status: 'running', error: '' })) { control.paused = true; break; }
          control.controller = new AbortController();
          const result = await provider.extractFields(snapshot.settings, { question: snapshot.question, sources: groups[chunk], fields: snapshot.fields }, { apiKey, signal: control.controller.signal });
          cost += result.cost; outputs.push(result);
          if (!store.saveJob(taskId, document.id, { status: chunk === groups.length - 1 ? 'done' : 'pending', nextChunk: chunk + 1, outputs, cost, result: chunk === groups.length - 1 ? { cells: combineCells(outputs, snapshot.fields) } : null })) {
            control.paused = true; break;
          }
        } catch (error) {
          if (Number.isFinite(error.cost) && error.cost >= 0) cost += error.cost;
          store.saveJob(taskId, document.id, { status: error.uncertain ? 'unknown' : 'failed', error: error.uncertain ? '外部调用结果未知；重试可能重复收费' : String(error.message || '模型请求失败'), outputs, cost });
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
      for (const job of task.items) if (job.status === 'failed' && retryFailed || job.status === 'unknown' && retryUnknown) store.saveJob(taskId, job.documentId, { status: 'pending', error: '' });
      return queue.start(taskId);
    },
    recover() { store.recoverTasks(); }
  };
  return queue;
}
