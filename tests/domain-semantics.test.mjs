import test from 'node:test';
import assert from 'node:assert/strict';
import { combineCells, evidenceCells, exportMarkdown } from '../desktop/domain.mjs';

const fields = [{ key: 'result', label: '结果' }];
const supported = (value, condition, sourceIds) => ({ field: 'result', value, condition, sourceIds, status: 'supported' });

test('相同数值在不同条件或出处下仍是独立事实，仅完整元组重复才去重', () => {
  const input = [
    supported('80%', 'Dataset A', ['a:p1:c0']),
    supported('80%', 'Dataset B', ['a:p2:c0']),
    supported('70%', 'Dataset C', ['a:p3:c0']),
    supported('80%', 'Dataset A', ['a:p4:c0']),
    supported('80%', 'Dataset A', ['a:p1:c0']),
  ];
  const [cell] = combineCells(input.map(item => ({ cells: [item] })), fields);
  assert.deepEqual(cell.facts, [
    { value: '80%', condition: 'Dataset A', sourceIds: ['a:p1:c0'] },
    { value: '80%', condition: 'Dataset B', sourceIds: ['a:p2:c0'] },
    { value: '70%', condition: 'Dataset C', sourceIds: ['a:p3:c0'] },
    { value: '80%', condition: 'Dataset A', sourceIds: ['a:p4:c0'] },
  ]);
  assert.equal(cell.status, 'supported');
  assert.deepEqual(cell.sourceIds, ['a:p1:c0', 'a:p2:c0', 'a:p3:c0', 'a:p4:c0']);
  assert.match(cell.value, /80%/);
  assert.match(cell.condition, /Dataset B/);
});

test('重新合并已整理事实仍保留原来的配对，且来源集合顺序不导致重复', () => {
  const first = combineCells([{ cells: [supported('80%', 'Dataset A', ['a:p1:c0', 'a:p2:c0']), supported('80%', 'Dataset B', ['a:p3:c0'])] }], fields);
  const [again] = combineCells([{ cells: first }, { cells: [supported('80%', 'Dataset A', ['a:p2:c0', 'a:p1:c0'])] }], fields);
  assert.ok(Array.isArray(again.facts), '重新合并结果必须保留逐事实结构');
  assert.deepEqual(again.facts, first[0].facts);
  again.facts[0].sourceIds.push('local-change');
  assert.deepEqual(first[0].facts[0].sourceIds, ['a:p1:c0', 'a:p2:c0'], '返回事实不得改写上一层历史结果');
});

test('人工证据同一结果但条件不同，分别保留其证据修订引用', () => {
  const cells = evidenceCells([
    { id: 'first', revision: 2, confirmed: true, field: 'result', value: '80%', condition: 'Dataset A' },
    { id: 'second', revision: 3, confirmed: true, field: 'result', value: '80%', condition: 'Dataset B' },
    { id: 'unconfirmed', revision: 1, confirmed: false, field: 'result', value: '99%', condition: 'Unverified' },
  ], fields);
  assert.deepEqual(cells[0].facts, [
    { value: '80%', condition: 'Dataset A', sourceIds: ['ev:first:r2'] },
    { value: '80%', condition: 'Dataset B', sourceIds: ['ev:second:r3'] },
  ]);
});

test('Markdown 按事实输出条件及引用，换行可呈现且原文 HTML 仍被转义', () => {
  const facts = [
    { value: '80%|\n<x>', condition: 'Dataset A', sourceIds: ['a:p1:c0'] },
    { value: '80%', condition: 'Dataset B', sourceIds: ['a:p2:c0'] },
  ];
  const task = {
    question: 'Which result?', documentIds: ['a'], fields, mode: 'model',
    items: [{ documentId: 'a', status: 'done', result: { cells: [
      { ...supported('Compatibility summary', 'Mixed conditions', ['a:p1:c0', 'a:p2:c0']), facts },
    ] } }],
  };
  const exported = exportMarkdown(task, [{ id: 'a', title: 'Paper A' }]);
  const row = exported.split('\n').find(line => line.startsWith('| Paper A |'));
  assert.ok(row.includes('80%\\|<br>&lt;x&gt;（Dataset A） [a:p1:c0]'));
  assert.ok(row.includes('80%（Dataset B） [a:p2:c0]'));
  assert.equal(row.includes('Compatibility summary'), false);
  assert.equal(row.includes('&lt;br&gt;'), false, '应用生成的换行不能再转义成字面标签');
  assert.equal(row.includes('<x>'), false);
});

test('缺失字段不会创造事实，旧单元格仍可导出', () => {
  const [missing] = combineCells([{ cells: [{ field: 'result', value: '', condition: '', sourceIds: [], status: 'not_reported' }] }], fields);
  assert.deepEqual(missing.facts, []);
  assert.equal(missing.status, 'not_reported');
  const task = { question: 'Q?', documentIds: ['a'], fields, items: [{ documentId: 'a', status: 'done', result: { cells: [supported('70%', 'Legacy condition', ['a:p1:c0'])] } }] };
  assert.match(exportMarkdown(task, [{ id: 'a', title: 'Legacy paper' }]), /70%（Legacy condition） \[a:p1:c0\]/);
});

test('每个 Markdown 事实可跳转到去重后的原文，附加和缺失的来源也有独立锚点', () => {
  const a = 'a:p1:c0', b = 'a:p2:c0', extra = 'ev:extra:r1';
  const task = {
    question: 'Q?', documentIds: ['a'], fields,
    items: [{ documentId: 'a', status: 'done', result: { cells: [
      { ...supported('Summary', '', [a, b]), facts: [
        { value: 'one', sourceIds: [a, b, a] },
        { value: 'two', sourceIds: [a] },
      ] },
    ] } }],
  };
  const markdown = exportMarkdown(task, [{ id: 'a', title: 'Paper A' }], '', {
    additionalSourceIds: [extra, a],
    sourceRecords: { [a]: { text: 'Original sentence', page: 1 } },
  });
  assert.ok(markdown.includes('one [a:p1:c0](#evidence-1), [a:p2:c0](#evidence-2)<br>two [a:p1:c0](#evidence-1)'));
  assert.deepEqual([...markdown.matchAll(/<a id="([^"]+)"><\/a>/g)].map(match => match[1]),
                   ['evidence-1', 'evidence-2', 'evidence-3']);
  assert.match(markdown, /evidence-1"><\/a>a:p1:c0.*PDF 物理页 1/);
  assert.match(markdown, /> Original sentence/);
  assert.match(markdown, /evidence-3"><\/a>ev:extra:r1/);
  assert.match(markdown, /原文快照未找到/);
});
