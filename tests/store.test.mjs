import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../desktop/store.mjs';
import { buildSources, coverage, combineCells, exportMarkdown, evidenceCells } from '../desktop/domain.mjs';

function paper(index, text = 'A method for measuring retrieval cost with Dataset A.') {
  return { id: `paper-${index}`, sha256: `hash-${index}`, title: `Paper ${index}`, fileName: `paper-${index}.pdf`, pageCount: 1, pages: [{ page: 1, text }] };
}

test('同一文件按内容去重，多项目移除关联不删除原文', () => {
  const s = createStore(':memory:');
  const a = s.addDocument(paper(1));
  const duplicate = s.addDocument({ ...paper(99), sha256: a.sha256 });
  assert.equal(duplicate.id, a.id);
  const p1 = s.createProject({ name: 'Project one', question: 'Cost?' });
  const p2 = s.createProject({ name: 'Project two', question: 'Accuracy?' });
  s.addToProject(p1.id, [a.id]); s.addToProject(p2.id, [a.id]);
  s.removeFromProject(p1.id, a.id);
  assert.equal(s.listDocuments({ projectId: p1.id }).total, 0);
  assert.equal(s.listDocuments({ projectId: p2.id }).total, 1);
  assert.equal(s.getDocument(a.id).id, a.id);
  s.close();
});

test('137篇快照保留全部论文，分页及新增论文不改变任务分母', () => {
  const s = createStore(':memory:');
  const project = s.createProject({ name: 'Large project', question: 'Retrieval cost?' });
  const ids = Array.from({ length: 137 }, (_, i) => s.addDocument(paper(i)).id);
  s.addToProject(project.id, ids);
  const task = s.createTask({ projectId: project.id, mode: 'evidence' });
  assert.equal(task.documentIds.length, 137);
  assert.equal(task.items.length, 137);
  assert.equal(s.listDocuments({ projectId: project.id, offset: 100, limit: 20 }).items.length, 20);
  s.addToProject(project.id, [s.addDocument(paper(200)).id]);
  assert.equal(s.getTask(task.id).documentIds.length, 137);
  assert.equal(coverage(s.getTask(task.id)).total, 137);
  assert.equal(s.getProject(project.id).documentCount, 138);
  s.close();
});

test('人工证据修订后旧任务返回不能覆盖，旧任务标记待复核', () => {
  const s = createStore(':memory:');
  const doc = s.addDocument(paper(1));
  const p = s.createProject({ name: 'Revision', question: 'Dataset?' });
  s.addToProject(p.id, [doc.id]);
  const evidence = s.saveEvidence({ documentId: doc.id, page: 1, rect: [0.1, 0.2, 0.4, 0.3], text: 'Dataset A', field: 'dataset', value: 'Dataset A', confirmed: true });
  const task = s.createTask({ projectId: p.id, mode: 'evidence' });
  s.saveEvidence({ ...evidence, value: 'Dataset B' });
  assert.equal(s.saveJob(task.id, doc.id, { status: 'done', result: { cells: [] } }), false);
  assert.equal(s.getTask(task.id).stale, true);
  assert.equal(s.getEvidence(evidence.id).value, 'Dataset B');
  assert.equal(s.getEvidence(evidence.id).revision, 2);
  s.close();
});

test('结果和检查点持久化，重启后外部在途请求标未知且不会丢已完成块', () => {
  const dir = mkdtempSync(join(tmpdir(), 'paper-store-'));
  const dbPath = join(dir, 'research.db');
  let s = createStore(dbPath);
  const doc = s.addDocument(paper(1));
  const p = s.createProject({ name: 'Restore', question: 'Method?' });
  s.addToProject(p.id, [doc.id]);
  const task = s.createTask({ projectId: p.id, mode: 'model', settings: { model: 'sample' }, budgetUsd: 2 });
  s.setTaskStatus(task.id, 'running');
  s.saveJob(task.id, doc.id, { status: 'running', nextChunk: 1, outputs: [{ cells: [] }], cost: 0.01 });
  s.setReadPage(doc.id, 1);
  s.close();
  s = createStore(dbPath); s.recoverTasks();
  assert.equal(s.getTask(task.id).items[0].status, 'unknown');
  assert.equal(s.getTask(task.id).items[0].nextChunk, 1);
  assert.equal(s.getTask(task.id).items[0].outputs.length, 1);
  assert.equal(s.getDocument(doc.id).readPage, 1);
  assert.equal(s.getTask(task.id).status, 'paused');
  s.close(); rmSync(dir, { recursive: true, force: true });
});

test('長文档所有片段进入来源分块且可以回到原页', () => {
  const doc = paper(1, 'a'.repeat(31001));
  doc.pages.push({ page: 2, text: 'Second page conclusion.' });
  const groups = buildSources(doc);
  const sources = groups.flat();
  assert.equal(sources.filter(s => s.page === 1).map(s => s.text).join(''), doc.pages[0].text);
  assert.equal(sources.at(-1).page, 2);
  assert.ok(groups.every(group => group.reduce((n, s) => n + s.text.length, 0) <= 12000));
  assert.equal(new Set(sources.map(s => s.id)).size, sources.length);
});

test('合并片段保留互异事实与条件，来源不得丢失', () => {
  const fields = [{ key: 'result', label: '结果' }];
  const result = combineCells([
    { cells: [{ field: 'result', value: '80%', status: 'supported', sourceIds: ['p:p1:c0'], condition: 'Dataset A' }] },
    { cells: [{ field: 'result', value: '70%', status: 'supported', sourceIds: ['p:p2:c0'], condition: 'Dataset B' }] }
  ], fields);
  assert.match(result[0].value, /80%/);
  assert.match(result[0].value, /70%/);
  assert.deepEqual(result[0].sourceIds, ['p:p1:c0', 'p:p2:c0']);
  assert.match(result[0].condition, /Dataset B/);
});

test('覆盖说明使用任务快照分母，未报告不算有证据', () => {
  const task = { documentIds: ['a', 'b', 'c', 'd'], fields: [{ key: 'method' }], items: [
    { status: 'done', result: { cells: [{ field: 'method', status: 'supported', sourceIds: ['a:p1:c0'] }] } },
    { status: 'done', result: { cells: [{ field: 'method', status: 'not_reported', sourceIds: [] }] } },
    { status: 'failed' }, { status: 'pending' }
  ] };
  const c = coverage(task);
  assert.deepEqual([c.total, c.done, c.failed, c.pending], [4, 2, 1, 1]);
  assert.equal(c.fields.method.supported, 1);
  assert.equal(c.fields.method.notReported, 1);
});

test('导出保留范围、待复核状态、原始出处及Markdown分隔符转义', () => {
  const task = { id: 'task-a', question: 'Q?', documentIds: ['a'], fields: [{ key: 'method', label: '方法' }], stale: true, items: [
    { documentId: 'a', status: 'done', result: { cells: [{ field: 'method', value: 'A|B', status: 'supported', sourceIds: ['a:p2:c0'], condition: 'sample' }] } }
  ] };
  const out = exportMarkdown(task, [{ id: 'a', title: 'Paper A' }]);
  assert.match(out, /待复核/); assert.match(out, /1\/1/); assert.match(out, /a:p2:c0/); assert.match(out, /A\\\|B/);
});

test('人工证据历史保留旧原文与坐标，比较引用绑定证据修订版本', () => {
  const s = createStore(':memory:'); const doc = s.addDocument(paper(1));
  const original = s.saveEvidence({ documentId: doc.id, page: 1, rect: [0.1, 0.2, 0.4, 0.3], text: 'Original', field: 'method', value: 'Version 1', confirmed: true });
  const oldCells = evidenceCells([original]);
  s.saveEvidence({ ...original, text: 'Revised quote', rect: [0.2, 0.3, 0.5, 0.4], value: 'Version 2' });
  const latest = s.getEvidence(original.id);
  assert.equal(latest.history.find(v => v.revision === 1).text, 'Original');
  assert.deepEqual(latest.history.find(v => v.revision === 1).rect, [0.1, 0.2, 0.4, 0.3]);
  assert.equal(oldCells.find(c => c.field === 'method').sourceIds[0], `ev:${original.id}:r1`);
  s.close();
});
