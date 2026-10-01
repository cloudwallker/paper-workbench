export const FIELDS = [
  { key: 'question', label: '研究问题' }, { key: 'method', label: '方法' },
  { key: 'dataset', label: '数据集' }, { key: 'result', label: '结果' },
  { key: 'limitation', label: '局限' }
];

export function buildSources(document) {
  const groups = [];
  let group = [], length = 0;
  for (const page of document.pages ?? []) {
    const text = String(page.text ?? '');
    for (let offset = 0, chunk = 0; offset < text.length; offset += 4000, chunk++) {
      const piece = text.slice(offset, offset + 4000);
      if (length + piece.length > 12000 && group.length) { groups.push(group); group = []; length = 0; }
      group.push({ id: `${document.id}:p${page.page}:c${chunk}`, page: page.page, text: piece });
      length += piece.length;
    }
  }
  if (group.length) groups.push(group);
  return groups;
}

export function coverage(task) {
  const c = { total: task.documentIds.length, done: 0, failed: 0, pending: 0, running: 0, unknown: 0, cancelled: 0, obsolete: 0, fields: {} };
  for (const field of task.fields ?? FIELDS) c.fields[field.key] = { supported: 0, notReported: 0, insufficient: 0 };
  for (const item of task.items) {
    if (item.status in c && typeof c[item.status] === 'number') c[item.status]++;
    else c.pending++;
    if (item.status !== 'done') continue;
    for (const cell of item.result?.cells ?? []) {
      const stat = c.fields[cell.field];
      if (!stat) continue;
      if (cell.status === 'supported' && cell.sourceIds?.length) stat.supported++;
      else if (cell.status === 'not_reported') stat.notReported++;
      else stat.insufficient++;
    }
  }
  return c;
}

function factsOf(cell) {
  if (cell.status !== 'supported') return [];
  const entries = Array.isArray(cell.facts) ? cell.facts : [cell];
  return entries.filter(fact => fact.value && fact.sourceIds?.length).map(fact => ({
    value: fact.value, condition: fact.condition ?? '', sourceIds: [...new Set(fact.sourceIds)]
  }));
}

export function combineCells(outputs, fields = FIELDS) {
  return fields.map(field => {
    const all = outputs.flatMap(output => output.cells ?? []).filter(cell => cell.field === field.key);
    const seen = new Set();
    const facts = all.flatMap(factsOf).filter(fact => {
      // The source list is a set; preserve first-seen display order while using
      // the entire fact/condition/source tuple for identity.
      const key = JSON.stringify([fact.value, fact.condition, [...fact.sourceIds].sort()]);
      if (seen.has(key)) return false;
      seen.add(key); return true;
    });
    return {
      field: field.key,
      value: [...new Set(facts.map(fact => fact.value))].join('\n'),
      status: facts.length ? 'supported' : all.length && all.every(c => c.status === 'not_reported') ? 'not_reported' : 'insufficient',
      sourceIds: [...new Set(facts.flatMap(fact => fact.sourceIds))],
      condition: [...new Set(facts.map(fact => fact.condition).filter(Boolean))].join('；'),
      facts
    };
  });
}

export function evidenceCells(evidence, fields = FIELDS) {
  return combineCells([{ cells: evidence.filter(e => e.confirmed).map(e => ({
    field: e.field, value: e.value, condition: e.condition ?? '', status: 'supported', sourceIds: [`ev:${e.id}:r${e.revision}`]
  })) }], fields);
}

export function sourcePage(sourceId) {
  const match = /:p(\d+):c\d+$/.exec(sourceId);
  return match ? Number(match[1]) : null;
}

function safeCell(value) { return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('|', '\\|').replace(/\r\n?|\n/g, '<br>'); }

export function exportMarkdown(task, documents, draft = '') {
  const c = coverage(task);
  const byId = new Map(documents.map(d => [d.id, d]));
  const fields = task.fields ?? FIELDS;
  const statuses = { supported: '有证据', not_reported: '未报告', insufficient: '证据不足' };
  const lines = [`# ${task.question}`, '', `范围：快照 ${c.total} 篇；处理完成 ${c.done}/${c.total}，失败 ${c.failed}，未处理 ${c.pending}，结果未知 ${c.unknown}。`,
    `状态：${task.stale ? '待复核：材料已修订，历史结果不代表当前事实' : '对应本次任务快照'}。`,
    `整理方式：${task.mode === 'model' ? '模型逐篇提取，需人工复核' : '本地已确认人工证据整理'}。`, '',
    '| 论文 | ' + fields.map(f => safeCell(f.label)).join(' | ') + ' |',
    '| --- | ' + fields.map(() => '---').join(' | ') + ' |'];
  for (const item of task.items) {
    lines.push('| ' + safeCell(byId.get(item.documentId)?.title ?? item.documentId) + ' | ' + fields.map(field => {
      const cell = item.result?.cells.find(c => c.field === field.key);
      if (!cell) return safeCell(`状态：${item.status}`);
      const facts = factsOf(cell);
      if (facts.length) return facts.map(fact => safeCell(fact.value + (fact.condition ? `（${fact.condition}）` : '') + ` [${fact.sourceIds.join(', ')}]`)).join('<br>');
      const refs = cell.sourceIds?.length ? ' [' + cell.sourceIds.join(', ') + ']' : '';
      return safeCell((cell.value || statuses[cell.status] || cell.status) + (cell.condition ? `（${cell.condition}）` : '') + refs);
    }).join(' | ') + ' |');
  }
  lines.push('', '## 字段覆盖', '');
  for (const field of fields) {
    const stat = c.fields[field.key];
    lines.push(`- ${field.label}：有证据 ${stat.supported}/${c.total}，未报告 ${stat.notReported}，证据不足 ${stat.insufficient}。`);
  }
  if (draft) lines.push('', '## 综述草稿', '', draft);
  lines.push('', '## 原始来源', '');
  const refs = [...new Set(task.items.flatMap(i => i.result?.cells.flatMap(cell => [...(cell.sourceIds ?? []), ...factsOf(cell).flatMap(fact => fact.sourceIds)]) ?? []))];
  for (const ref of refs) {
    const page = sourcePage(ref);
    lines.push(`- ${ref}${page ? `：PDF 物理页 ${page}` : '：人工证据卡，请在应用内核对原文'}。`);
  }
  lines.push('', '实验条件不同的结果不可直接排名；引用存在不等于已经完成事实或数学验证。');
  return lines.join('\n');
}

export function exportBibtex(documents) {
  const escape = value => String(value).replace(/[{}\\]/g, ' ').replace(/\r?\n/g, ' ');
  return documents.map(d => `@misc{paper_${d.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 24)},\n  title = {${escape(d.title)}},\n  note = {Imported local PDF; authors, year and DOI require manual completion}\n}`).join('\n\n');
}
