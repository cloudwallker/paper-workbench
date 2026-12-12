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
      group.push({ id: `${document.id}:p${page.page}:c${chunk}`, page: page.page, text: piece, label: page.label ?? '', fingerprint: document.sha256, parseVersion: document.parseVersion ?? 'pdfjs-text-v1' });
      length += piece.length;
    }
  }
  if (group.length) groups.push(group);
  return groups;
}

export function coverage(task) {
  const c = { total: task.documentIds.length, done: 0, failed: 0, pending: 0, running: 0, unknown: 0, cancelled: 0, obsolete: 0, fields: {} };
  for (const field of task.fields ?? FIELDS) c.fields[field.key] = { supported: 0, notReported: 0, insufficient: 0, confirmed: 0, needsReview: 0 };
  for (const item of task.items) {
    if (item.status in c && typeof c[item.status] === 'number') c[item.status]++;
    else c.pending++;
    if (item.status !== 'done') continue;
    for (const cell of item.result?.cells ?? []) {
      const stat = c.fields[cell.field];
      if (!stat) continue;
      if (cell.confirmed) stat.confirmed++;
      if (task.impacts?.some(i => i.documentId === item.documentId && i.fields.includes(cell.field))) stat.needsReview++;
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
    value: fact.value, condition: fact.condition ?? '', sourceIds: [...new Set(fact.sourceIds)],
    ...Object.fromEntries(['unit','metric','topic'].filter(k => fact[k] !== undefined && fact[k] !== '').map(k => [k,fact[k]]))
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
  const cells = combineCells([{ cells: evidence.filter(e => e.confirmed).map(e => ({
    field: e.field, value: e.value + (e.unit ? ` ${e.unit}` : ''), condition: e.condition ?? '', status: 'supported', sourceIds: [`ev:${e.id}:r${e.revision}`],
    ...Object.fromEntries(['unit','metric','topic'].filter(k => e[k]).map(k => [k,e[k]]))
  })) }], fields);
  return cells.map(cell => ({ ...cell, confirmed: cell.status === 'supported' }));
}

/** Exact, explicit research conditions; missing labels never imply comparability. */
export function taskGroups(task) {
  const by = task.groupingRules?.by?.length ? task.groupingRules.by : ['dataset','metric','condition'];
  const labels = { topic:'主题',dataset:'数据集',metric:'指标',condition:'实验条件' };
  const groups = new Map();
  for (const item of task.items) {
    const meta = task.paperMetadata?.[item.documentId] ?? {};
    const cells = item.result?.cells ?? [];
    const data = Object.fromEntries(by.map(key => [key, String(meta[key] || (key === 'dataset' ? cells.find(c=>c.field==='dataset' && c.status==='supported')?.value : key === 'condition' ? [...new Set(cells.flatMap(c=>(c.facts ?? [c]).map(f=>f.condition).filter(Boolean)))].join('；') : '') || '').trim()]));
    const id = JSON.stringify(by.map(key=>[key,data[key]]));
    if (!groups.has(id)) groups.set(id,{id,label:by.map(key=>`${labels[key]}：${data[key] || '未标注'}`).join(' · '),documentIds:[],comparable:by.every(key=>!!data[key]),notes:[],members:[]});
    const group = groups.get(id); group.documentIds.push(item.documentId); group.members.push(item);
  }
  return [...groups.values()].map(({members,...group})=>{
    const conditions=members.map(item=>{
      const meta=task.paperMetadata?.[item.documentId] ?? {},cells=item.result?.cells ?? [];
      const facts=cells.filter(c=>c.field==='result').flatMap(c=>c.facts ?? [c]);
      return {dataset:meta.dataset || cells.find(c=>c.field==='dataset'&&c.status==='supported')?.value || '',metric:meta.metric || [...new Set(facts.map(f=>f.metric).filter(Boolean))].join('；'),condition:meta.condition || [...new Set(facts.map(f=>f.condition).filter(Boolean))].join('；')};
    });
    group.comparable=group.comparable && ['dataset','metric','condition'].every(k=>conditions.every(c=>!!c[k]) && new Set(conditions.map(c=>c[k])).size===1);
    if (!group.comparable) group.notes.push('实验数据集、指标或条件缺失/不同：不可直接比较或排名。');
    const results = [...new Set(members.flatMap(i=>i.result?.cells.filter(c=>c.field==='result' && c.status==='supported').flatMap(c=>(c.facts ?? [c]).map(f=>f.value)) ?? []))];
    if (results.length>1) group.notes.push('同组结果值不同：保留分歧，需核对基线、单位和否定条件；不自动排名。');
    if (members.some(i=>i.status!=='done')) group.notes.push('本组有未完成或失败论文，结论仅覆盖已取得证据。');
    return group;
  });
}

export function sourcePage(sourceId) {
  const match = /:p(\d+):c\d+$/.exec(sourceId);
  return match ? Number(match[1]) : null;
}

function safeCell(value) { return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('|', '\\|').replace(/\r\n?|\n/g, '<br>'); }

export function exportMarkdown(task, documents, draft = '', { sourceRecords = {}, partialReview = '', additionalSourceIds = [], draftKind = '' } = {}) {
  const c = coverage(task);
  const byId = new Map(documents.map(d => [d.id, d]));
  const refs = [...new Set([...task.items.flatMap(i => i.result?.cells.flatMap(cell => [...(cell.sourceIds ?? []), ...factsOf(cell).flatMap(fact => fact.sourceIds)]) ?? []), ...additionalSourceIds])];
  // Only generated numbers become URL fragments, never an imported source ID.
  const sourceAnchors = new Map(refs.map((ref, i) => [ref, `evidence-${i + 1}`]));
  const citations = (ids = []) => [...new Set(ids)].map(id => {
    const label = safeCell(id).replace(/([\[\]])/g, '\\$1');
    return `[${label}](#${sourceAnchors.get(id)})`;
  }).join(', ');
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
      if (facts.length) return facts.map(fact => {
        const text = safeCell(fact.value + (fact.condition ? `（${fact.condition}）` : ''));
        return text + ' ' + citations(fact.sourceIds);
      }).join('<br>');
      const text = (cell.value || statuses[cell.status] || cell.status) + (cell.condition ? `（${cell.condition}）` : '');
      return safeCell(text) + (cell.sourceIds?.length ? ' ' + citations(cell.sourceIds) : '');
    }).join(' | ') + ' |');
  }
  if (documents.length) {
    lines.push('', '## BibTeX 引用键', '');
    for (const { key, document } of citationEntries(documents)) {
      lines.push('- `' + key + '` — ' + safeCell(document.title));
    }
  }
  lines.push('', '## 字段覆盖', '');
  for (const field of fields) {
    const stat = c.fields[field.key];
    lines.push(`- ${field.label}：有证据 ${stat.supported}/${c.total}，未报告 ${stat.notReported}，证据不足 ${stat.insufficient}，用户确认 ${stat.confirmed}，待复核 ${stat.needsReview}。`);
  }
  lines.push('', '## 分组与修订范围', '', `选择方式：${task.scopeMode === 'subset' ? '用户明确子集' : '项目范围'}；规则：${(task.groupingRules?.by ?? ['dataset','metric','condition']).join(', ')}。`);
  if (task.scopeChanged) lines.push('项目成员或规则已变化；此结果仍对应原快照，全局断言待复核。');
  for (const group of taskGroups(task)) lines.push(`- ${group.label}：${group.documentIds.length} 篇。${group.notes.join(' ')}`);
  for (const impact of task.impacts ?? []) lines.push(`- 待复核 ${impact.documentId ?? '项目'} / ${impact.fields.join(', ')}：${impact.reason}`);
  if (draft) lines.push('', draftKind === 'manual' ? '## 人工定稿（本次导出优先）' : '## 综述草稿', '', draft);
  if (partialReview) lines.push('', '## 部分综述检查点（全局综述尚未完成）', '', partialReview);
  lines.push('', '## 原始来源', '');
  const records=Object.fromEntries(Object.values(task.sources ?? {}).flat().map(s=>[s.id,s]));
  for(const [id,record] of Object.entries(sourceRecords))records[id]={...records[id],...record};
  for (const ref of refs) {
    const source=records[ref],page=source?.page ?? sourcePage(ref);
    lines.push(`- <a id="${sourceAnchors.get(ref)}"></a>${safeCell(ref)}${page ? `：PDF 物理页 ${page}` : '：来源页未知'}；印刷页码：${source?.pageLabel || source?.label || 'PDF 未提供'}；解析版本：${source?.parseVersion || '未记录'}。`);
    if(source?.fingerprint)lines.push(`  文件指纹：${source.fingerprint}`);
    if(source?.rect)lines.push(`  归一化坐标：[${source.rect.join(', ')}]`);
    if(source?.text)lines.push('',...source.text.split(/\r?\n/).map(line=>`> ${line}`),'');
    else lines.push('  原文快照未找到，须在应用中核对历史证据；不得视为已核验引用。');
  }
  lines.push('', '实验条件不同的结果不可直接排名；引用存在不等于已经完成事实或数学验证。');
  return lines.join('\n');
}

function bibtexTitle(value) {
  // Replace in one pass so generated TeX escapes are never reinterpreted.
  const symbols = {
    '\\': '\\textbackslash{}', '{': '\\textbraceleft{}', '}': '\\textbraceright{}',
    '~': '\\textasciitilde{}', '^': '\\textasciicircum{}',
  };
  return String(value).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/gu, ' ')
    .replace(/[\\{}~^%&#_$]/gu, char => symbols[char] ?? '\\' + char);
}

// Base IDs are alphanumeric, so a generated "_N" suffix cannot collide
// with a different base. Only the occurrence count per folded ID is needed.
function* citationEntries(documents) {
  const occurrences = new Map();
  for (const document of documents) {
    const base = 'paper_' + (document.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 24) || 'document');
    const folded = base.toLowerCase();
    const count = (occurrences.get(folded) ?? 0) + 1;
    occurrences.set(folded, count);
    yield { document, key: count === 1 ? base : base + '_' + count };
  }
}

export function exportBibtex(documents) {
  return Array.from(citationEntries(documents), ({ document: d, key }) => {
    return `@misc{${key},\n  title = {${bibtexTitle(d.title)}},\n  note = {Imported local PDF; authors, year and DOI require manual completion}\n}`;
  }).join('\n\n');
}
