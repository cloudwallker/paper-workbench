import { createHash, randomUUID } from 'node:crypto';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import * as domain from './domain.mjs';
import { validateSettings, estimateCost } from './provider.mjs';

const MAX_INPUT_CHARS = 100_000; // Reserve headroom below the provider's 120k envelope.
const LEAF_INPUT_CHARS = 16_000;
const SOURCE_EXCERPT_CHARS = 120;
const clone = value => JSON.parse(JSON.stringify(value));
const unique = values => [...new Set(values)];
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const now = () => new Date().toISOString();
function failure(code, message, run, details = {}) {
  return Object.assign(new Error(message), { code, runId: run?.id, taskId: run?.taskId,
    status: run?.status, recoverable: true, ...details });
}
function budget(value) {
  if (!Number.isFinite(value) || value <= 0) throw new Error('综述预算需要为正数。');
  return value;
}
function knownCost(value) { return Number.isFinite(value) && value >= 0 ? value : undefined; }
function unresolvedAttempt(attempt) {
  return attempt.sent !== false && ['unknown', 'sending'].includes(attempt.status);
}
function historicalEstimate(step, attempt, index) {
  const recorded = knownCost(attempt.estimatedCost);
  // The old workflow recorded only the latest step estimate. It is usable for
  // that exact last attempt, never for earlier attempts whose estimate is lost.
  return recorded ?? (index === step.attemptHistory.length - 1 ? knownCost(step.estimate) : undefined);
}
export function reviewBudgetStatus(run) {
  let reserved = 0, unknownAttempts = 0, unverifiableUnknownAttempts = 0;
  for (const step of run.steps ?? []) {
    let found = false;
    for (const [index, attempt] of (step.attemptHistory ?? []).entries()) {
      if (!unresolvedAttempt(attempt)) continue;
      found = true; unknownAttempts++;
      const estimate = historicalEstimate(step, attempt, index);
      if (estimate === undefined) unverifiableUnknownAttempts++;
      else reserved += estimate;
    }
    if (!found && ['unknown', 'sending'].includes(step.status) && !(step.attemptHistory ?? []).some(attempt => attempt.sent === false)) {
      unknownAttempts++; unverifiableUnknownAttempts++;
    }
  }
  if (!Number.isFinite(reserved)) unverifiableUnknownAttempts++;
  return { reservedEstimatedCostUsd: unverifiableUnknownAttempts ? null : reserved,
    unknownAttempts, unverifiableUnknownAttempts,
    minimumExposureUsd: unverifiableUnknownAttempts ? null : run.totalCost + reserved };
}
function meteredUsage(value) {
  return Number.isSafeInteger(value?.inputTokens) && value.inputTokens >= 0 && Number.isSafeInteger(value?.outputTokens) && value.outputTokens >= 0
    ? { inputTokens: value.inputTokens, outputTokens: value.outputTokens } : null;
}
function pieces(value, size) {
  return Array.from({ length: Math.max(1, Math.ceil(value.length / size)) }, (_, index) => value.slice(index * size, (index + 1) * size));
}

function fallbackGroups(task) {
  const by = task.groupingRules?.by ?? [];
  const groups = new Map();
  for (const documentId of task.documentIds) {
    const metadata = task.paperMetadata?.[documentId] ?? {};
    const labels = by.map(key => `${key}：${metadata[key] || '未标注'}`);
    const key = JSON.stringify(by.map(field => metadata[field] || null));
    if (!groups.has(key)) groups.set(key, { id: `group-${hash(key).slice(0, 24)}`, label: labels.join('；') || '全部选定论文', documentIds: [],
      comparable: by.includes('condition') && !!metadata.condition, notes: by.some(field => !metadata[field]) ? ['分组信息未标注，不能直接形成排名。'] : [] });
    groups.get(key).documentIds.push(documentId);
  }
  return [...groups.values()];
}

function current(store, snapshot) {
  const task = store.getTask(snapshot.id);
  if (task.scopeChanged) {
    throw failure('REVIEW_STALE', '项目范围或分组规则已变化，拒绝旧全局结论；已核实费用保留，请刷新任务快照。', { taskId: snapshot.id, status: 'obsolete' });
  }
  if (task.stale || snapshot.documentIds.some(id => store.getDocument(id).revision !== snapshot.revisions[id])) {
    throw failure('REVIEW_STALE', '材料已修订，拒绝旧综述结果；已核实费用仍保留，请创建新任务复核。', { taskId: snapshot.id, status: 'obsolete' });
  }
  return task;
}

function prepare(store, task) {
  const sources = {}, papers = {}, units = [];
  for (const id of task.documentIds) {
    const document = store.getDocument(id);
    papers[id] = { id, title: document.title, revision: task.revisions[id], parseVersion: document.parseVersion ?? null };
    const original = task.sources === undefined ? domain.buildSources(document).flat() : task.sources[id] ?? [];
    const allowed = new Set(original.map(source => source.id));
    for (const source of original) sources[source.id] = clone(source);
    const item = task.items.find(value => value.documentId === id);
    const cells = item.result?.cells ?? [];
    for (const field of task.fields ?? domain.FIELDS) {
      const cell = cells.find(value => value.field === field.key);
      if (!cell || cell.status !== 'supported') {
        units.push({ documentId: id, gap: `${document.title}／${field.label ?? field.key}：${cell?.status === 'not_reported' ? '未报告' : '证据不足'}。` });
        continue;
      }
      const facts = cell.facts === undefined ? [cell] : cell.facts;
      if (!Array.isArray(facts) || !facts.length) throw new Error('来源无法核对，草稿未生成。');
      for (const fact of facts) {
        if (typeof fact.value !== 'string' || !fact.value.trim() || typeof (fact.condition ?? '') !== 'string' || !Array.isArray(fact.sourceIds) || !fact.sourceIds.length || new Set(fact.sourceIds).size !== fact.sourceIds.length) throw new Error('来源无法核对，草稿未生成。');
        for (const ref of fact.sourceIds) {
          if (allowed.has(ref)) continue;
          const match = /^ev:([A-Za-z0-9_-]+):r([1-9]\d*)$/.exec(ref);
          if (!match) throw new Error('来源无法核对，草稿未生成。');
          let evidence;
          try { evidence = store.getEvidence(match[1]); } catch { throw new Error('来源无法核对，草稿未生成。'); }
          if (evidence.documentId !== id) throw new Error('来源无法核对，草稿未生成。');
          const version = evidence.revision === Number(match[2]) ? evidence : evidence.history?.find(value => value.revision === Number(match[2]));
          if (!version || typeof version.text !== 'string') throw new Error('来源无法核对，草稿未生成。');
          const { history: _history, ...historicalSource } = version;
          sources[ref] = { ...clone(historicalSource), evidenceId: version.id, id: ref,
            fingerprint: document.sha256, parseVersion: version.parseVersion ?? document.parseVersion ?? null };
        }
        for (const value of pieces(fact.value, 4000)) for (const condition of pieces(fact.condition ?? '', 2000)) {
          units.push({ documentId: id, cell: { paperTitle: document.title, field: cell.field, value, condition, sourceIds: [...fact.sourceIds] } });
        }
      }
    }
  }
  const groups = (domain.taskGroups?.(task) ?? fallbackGroups(task)).map(group => ({ ...clone(group), notes: group.notes ?? [] }));
  const groupedIds = groups.flatMap(group => group.documentIds);
  if (groupedIds.length !== task.documentIds.length || new Set(groupedIds).size !== groupedIds.length || groupedIds.some(id => !task.documentIds.includes(id))) throw new Error('综述分组没有恰好覆盖任务快照。');
  for (const group of groups) {
    const groupUnits = units.filter(unit => group.documentIds.includes(unit.documentId));
    const values = new Map();
    for (const { cell } of groupUnits) {
      if (!cell || cell.field !== 'result') continue;
      const key = cell.condition || '未标注条件';
      if (!values.has(key)) values.set(key, { values: new Set(), refs: [] });
      values.get(key).values.add(cell.value); values.get(key).refs.push(...cell.sourceIds);
    }
    group.gaps = groupUnits.filter(unit => unit.gap).map(unit => unit.gap);
    group.conflicts = [...values].filter(([, value]) => value.values.size > 1).map(([condition, value]) => `分歧待核对：结果在“${condition}”下存在多个不同陈述；不自动认定矛盾或形成排名。来源：[${unique(value.refs).join(', ')}]`);
  }
  return { snapshot: { ...clone(task), papers, originalSources: sources }, groups, units };
}

function context(run, group, scope, gaps = []) {
  return { scope, groupLabel: group?.label ?? '全部选定论文的跨组综合', comparable: group?.comparable ?? false,
    notes: group?.notes ?? ['综合不同组的共同点、条件差异、分歧和缺口；不能强行排名。'],
    gaps, conflicts: group?.conflicts ?? run.groups.flatMap(item => item.conflicts ?? []) };
}
function sourceWindow(run, source, cells) {
  const relevant = cells.filter(cell => cell.sourceIds.includes(source.id));
  // Intermediate paragraphs may paraphrase a result. Fall back to the actual
  // frozen facts for this original reference, never to another summary ID.
  const originals = run.snapshot.items.flatMap(item => (item.result?.cells ?? []).flatMap(cell =>
    (Array.isArray(cell.facts) ? cell.facts : [cell]).filter(fact => fact.sourceIds?.includes(source.id))));
  const candidates = [...relevant, ...originals];
  const lowered = source.text.toLowerCase();
  let position = -1;
  for (const cell of candidates) {
    const value = cell.value?.trim();
    if (value?.length >= 2 && value.length <= SOURCE_EXCERPT_CHARS) position = lowered.indexOf(value.toLowerCase());
    if (position >= 0) break;
  }
  if (position < 0) {
    const tokens = unique(candidates.flatMap(cell => `${cell.value ?? ''} ${cell.condition ?? ''}`.match(/\d+(?:\.\d+)?[%％]?|[A-Za-z][A-Za-z0-9_-]{2,}|[\p{Script=Han}]{3,12}/gu) ?? []));
    tokens.sort((a, b) => Number(/^\d/.test(b)) - Number(/^\d/.test(a)) || b.length - a.length);
    for (const token of tokens) { position = lowered.indexOf(token.toLowerCase()); if (position >= 0) break; }
  }
  const matched = position >= 0;
  const offset = matched ? Math.max(0, Math.min(position - 40, source.text.length - SOURCE_EXCERPT_CHARS)) : 0;
  return { id: source.id, page: source.page, text: source.text.slice(offset, offset + SOURCE_EXCERPT_CHARS),
    excerpt: source.text.length > SOURCE_EXCERPT_CHARS, offset, matched, contextOnly: !matched };
}
function inputFor(run, cells, details) {
  const sourceIds = unique(cells.flatMap(cell => cell.sourceIds));
  const sources = sourceIds.map(id => {
    const source = run.snapshot.originalSources[id];
    if (!source) throw failure('REVIEW_SOURCE', '来源无法回取，综述已暂停。', run);
    return sourceWindow(run, source, cells);
  });
  const contextOnly = sources.filter(source => source.contextOnly).map(source => source.id);
  return { question: run.snapshot.question, cells, sourceIds, sources, context: { ...details,
    notes: [...details.notes, '回取原文是来源窗口摘录；文本或数字命中不能证明事实得到支持。',
      ...(contextOnly.length ? [`以下来源未能定位事实文本，摘录仅作上下文，不能冒充支持证据：[${contextOnly.join(', ')}]`] : [])] } };
}
function makeStep(run, id, kind, groupId, level, input, dependencies = []) {
  return { id, kind, groupId, level, dependencies, input,
    // Full original text hashes protect against parser changes outside a
    // retrieved window. Unrelated field revisions do not invalidate this input.
    inputHash: hash({ input, settings: run.settings,
      originals: input.sourceIds.map(sourceId => [sourceId, hash(run.snapshot.originalSources[sourceId])]),
      ...(kind === 'global' ? { documentIds: run.snapshot.documentIds } : {}) }),
    status: 'pending', attempts: 0, attemptHistory: [], cost: 0, usage: null, output: null, requestId: null,
    contextRetrieval: { count: input.sources.length, excerptCount: input.sources.filter(source => source.excerpt).length,
      matchedCount: input.sources.filter(source => source.matched).length, contextOnlyCount: input.sources.filter(source => source.contextOnly).length, maxCharsPerSource: SOURCE_EXCERPT_CHARS } };
}
function leafSteps(run, units) {
  const steps = [];
  for (const group of run.groups) {
    let batch = [];
    const flush = () => {
      const input = inputFor(run, batch.flatMap(unit => unit.cell ? [unit.cell] : []), context(run, group, '规则分组内原始事实归纳', batch.filter(unit => unit.gap).map(unit => unit.gap)));
      if (JSON.stringify(input).length > MAX_INPUT_CHARS) throw failure('REVIEW_CAPACITY', '单项材料或分组说明超过安全输入容量；已保留完整材料，请调整分组后恢复。', run);
      steps.push(makeStep(run, `leaf-${steps.length}`, 'leaf', group.id, 0, input));
      batch = [];
    };
    for (const unit of units.filter(value => group.documentIds.includes(value.documentId))) {
      const proposed = [...batch, unit];
      const input = inputFor(run, proposed.flatMap(value => value.cell ? [value.cell] : []), context(run, group, '规则分组内原始事实归纳', proposed.filter(value => value.gap).map(value => value.gap)));
      if (batch.length && JSON.stringify(input).length > LEAF_INPUT_CHARS) flush();
      batch.push(unit);
    }
    if (batch.length) flush();
  }
  return steps;
}
function summaryCells(steps) {
  return steps.flatMap(step => step.output.paragraphs.flatMap(paragraph => pieces(paragraph.text, 4000).map(value => ({
    paperTitle: step.groupLabel ?? (step.groupId ? '规则分组归纳' : '跨组归纳'), field: 'review', value,
    condition: '中间归纳；事实仍须回查原始证据片段。保留条件、分歧和缺口。', sourceIds: [...paragraph.sourceIds],
  }))));
}
function mergeSteps(run, frontier, group, kind) {
  const children = frontier.map(id => run.steps.find(step => step.id === id));
  const cells = summaryCells(children);
  const details = context(run, group, kind === 'global' ? '跨组全局综合' : '同组分层综合', []);
  const batches = []; let batch = [];
  for (const cell of cells) {
    const input = inputFor(run, [...batch, cell], details);
    if (batch.length && JSON.stringify(input).length > MAX_INPUT_CHARS) { batches.push(batch); batch = []; }
    batch.push(cell);
    if (JSON.stringify(inputFor(run, batch, details)).length > MAX_INPUT_CHARS) throw failure('REVIEW_CAPACITY', '本层引用集合超过安全输入容量；完整来源已保存，不能截去材料，请调整分组后恢复。', run);
  }
  if (batch.length) batches.push(batch);
  if (batches.length >= frontier.length && frontier.length > 1) throw failure('REVIEW_CAPACITY', '本层材料无法在安全容量内继续收敛，完整分组结果已保存；请调整分组后恢复。', run);
  const level = Math.max(...children.map(step => step.level)) + 1;
  if (level > 32) throw failure('REVIEW_CAPACITY', '分层归纳尚未收敛，完整检查点已保存；请调整分组后恢复。', run);
  return batches.map((value, index) => makeStep(run, `${kind}-${group ? hash(group.id).slice(0, 24) : 'all'}-${level}-${index}`, kind,
    group?.id ?? null, level, inputFor(run, value, details), frontier));
}
function validateOutput(result, input) {
  if (!Array.isArray(result?.paragraphs) || !result.paragraphs.length) throw new Error('模型未返回完整综述段落。');
  const allowed = new Set(input.sourceIds);
  const paragraphs = result.paragraphs.map(paragraph => {
    if (typeof paragraph?.text !== 'string' || !paragraph.text.trim() || paragraph.text.length > 16000 || !Array.isArray(paragraph.sourceIds) || new Set(paragraph.sourceIds).size !== paragraph.sourceIds.length || paragraph.sourceIds.some(id => !allowed.has(id))) throw new Error('模型综述包含无法核对的来源。');
    if (!paragraph.sourceIds.length && !/^(?:缺口|未报告|证据不足|待复核)[：:]/.test(paragraph.text)) throw new Error('事实综述必须有原始来源；纯缺口段落须明确标为“缺口：”或“证据不足：”。');
    return { text: paragraph.text, sourceIds: [...paragraph.sourceIds] };
  });
  return { paragraphs };
}
function paragraphsText(output) {
  return output.paragraphs.map(paragraph => `${paragraph.text}\n\n${paragraph.sourceIds.length ? `来源：[${paragraph.sourceIds.join(', ')}]` : '缺口说明：本段没有事实来源。'}`).join('\n\n');
}
function render(run, task) {
  const global = run.steps.find(step => step.id === run.globalStepId);
  const reservation = reviewBudgetStatus(run);
  const lines = ['# 全局综述草稿', '', `范围：冻结任务快照 ${run.snapshot.documentIds.length} 篇，按规则划分 ${run.groups.length} 组；已完成所有组与跨组综合。`,
    `状态：${task.scopeChanged ? '项目范围或规则发生变化，当前草稿对应旧任务快照，范围待复核。' : '对应本次任务快照，模型结论需人工复核。'}`,
    `模型：${run.settings.model}；本运行已核实费用 ${run.totalCost.toFixed(6)} USD（实际账单由供应商决定）。${run.hasUnknownBilling ? `历史未知尝试仍预留 ${reservation.reservedEstimatedCostUsd === null ? '无法核实的' : reservation.reservedEstimatedCostUsd.toFixed(6)} USD 估计费用；后一次成功不会消去未知账单，重试可能重复收费。` : ''}`,
    `原文回取：每层按实际引用 ID 与事实文本／数字定位冻结原文窗口；每条最多 ${SOURCE_EXCERPT_CHARS} 字符，较长原文明确标为摘录，完整来源仍保存供回跳。共 ${run.steps.reduce((sum, step) => sum + (step.contextRetrieval?.count ?? 0), 0)} 次片段回取，其中 ${run.steps.reduce((sum, step) => sum + (step.contextRetrieval?.contextOnlyCount ?? 0), 0)} 次未定位事实、仅作来源上下文。文本或数字命中不能视为全部原文已经核对，也不能证明事实支持。`, '', '## 全局综述', '', paragraphsText(global.output), '', '## 规则分组与证据边界', ''];
  for (const group of run.groups) {
    const root = run.steps.find(step => step.id === run.groupRoots[group.id]);
    lines.push(`### ${group.label}`, '', `覆盖：${group.documentIds.length} 篇；${group.comparable ? '已标注可比条件，仍需复核指标和单位。' : '条件不足或不一致，不自动排名。'}`, '', paragraphsText(root.output), '', '缺口：', '', ...((group.gaps ?? []).length ? group.gaps.map(gap => `- ${gap}`) : ['- 指定字段均有证据；引用存在不等于已经完成事实验证。']), '', '分歧与条件注记：', '', ...[...(group.notes ?? []), ...(group.conflicts ?? [])].map(note => `- ${typeof note === 'string' ? note : JSON.stringify(note)}`), '');
  }
  const originalIds = unique(run.steps.filter(step => step.kind === 'leaf').flatMap(step => step.input.sourceIds));
  lines.push('## 原始证据索引', '', ...originalIds.map(id => `- ${id}`), '', '人工草稿独立保存；不同条件的结果不得直接排名。');
  const text = lines.join('\n');
  if (text.length > 200000) throw failure('REVIEW_CAPACITY', '完整草稿超过保存容量；分层结果与原始来源已保存，不能截断，请调整范围后恢复。', run);
  return text;
}

export function createReviewWorkflow(store, { provider = {}, getCredential = () => '', journal } = {}) {
  const controls = new Map();
  const event = async entry => { if (journal) { try { await journal(entry); } catch { /* SQLite remains the authoritative durable ledger. */ } } };
  function saveStep(runId, stepId, patch, runPatch = {}) {
    const latest = store.getReviewRun(runId);
    return store.saveReviewRun(runId, { ...runPatch, steps: latest.steps.map(step => step.id === stepId ? { ...step, ...patch } : step) });
  }
  function stop(run, code, message, status = 'paused') {
    const saved = store.saveReviewRun(run.id, { status, error: message });
    throw failure(code, message, saved, reviewBudgetStatus(saved));
  }
  function reuseParent(run, steps) {
    if (!run.snapshot.parentTaskId) return steps;
    const parents = store.listReviewRuns(run.snapshot.parentTaskId);
    const completed = new Map();
    for (const parent of parents) for (const item of parent.steps) {
      if (item.status === 'done' && item.output && !completed.has(item.inputHash)) completed.set(item.inputHash, { parent, item });
    }
    return steps.map(step => {
      const old = completed.get(step.inputHash);
      return old && old.item.kind === step.kind ? { ...step, status: 'done', output: clone(old.item.output),
        reusedFrom: { runId: old.parent.id, stepId: old.item.id, originalCost: old.item.cost } } : step;
    });
  }
  function checkControl(run, control) {
    if (control.cancelled || run.status === 'cancelled') stop(run, 'REVIEW_CANCELLED', '综述运行已取消；未发送步骤保留，可以明确继续。', 'cancelled');
    if (control.paused) stop(run, 'REVIEW_PAUSED', '综述运行已暂停，已完成检查点和费用保留。');
    try { return current(store, run.snapshot); }
    catch (error) { stop(run, 'REVIEW_STALE', error.message, 'obsolete'); }
  }
  async function send(run, step, control) {
    checkControl(run, control);
    const estimate = (provider.estimateCost ?? estimateCost)(run.settings, JSON.stringify(step.input).length + 2000);
    if (!Number.isFinite(estimate) || estimate < 0) stop(run, 'REVIEW_BUDGET', '请求费用估计无效，未发送本步。');
    const reservation = reviewBudgetStatus(run);
    if (reservation.unverifiableUnknownAttempts) stop(run, 'REVIEW_BUDGET', '旧未知请求缺少估计费用，预算无法核实；请先核查历史账单，不能把未知费用当零后重试。');
    if (reservation.minimumExposureUsd + estimate > run.budgetUsd + Number.EPSILON * 8) stop(run, 'REVIEW_BUDGET', reservation.unknownAttempts
      ? '预算不足以同时保留历史未知请求的费用预留并发送下一次请求；请提高预算或先核查未知账单。'
      : '预算不足以预留下一次请求的估计费用，请提高预算后继续。');
    let apiKey;
    try { apiKey = await getCredential(run.settings); }
    catch { stop(run, 'REVIEW_CREDENTIAL', '模型凭据无法读取，未发送本步；请检查设置后继续。', 'failed'); }
    run = store.getReviewRun(run.id);
    checkControl(run, control); // Credential reads may yield while another paper changes.
    const requestId = randomUUID(), startedAt = now();
    const attemptHistory = [...step.attemptHistory, { requestId, status: 'sending', estimatedCost: estimate, cost: null, usage: null, startedAt }];
    run = saveStep(run.id, step.id, { status: 'sending', requestId, attempts: step.attempts + 1, attemptHistory, error: '', estimate });
    await event({ runId: run.id, taskId: run.taskId, index: step.ordinal, stepId: step.id, requestId, status: 'sending', estimate });
    // Pause/cancel after durable sending is recorded but before actual provider
    // dispatch must not make a never-sent request look billable.
    let obsoleteBeforeSend = false;
    try { current(store, run.snapshot); } catch { obsoleteBeforeSend = true; }
    if (control.paused || control.cancelled || obsoleteBeforeSend) {
      saveStep(run.id, step.id, { status: obsoleteBeforeSend ? 'obsolete' : control.cancelled ? 'cancelled' : 'pending', attempts: step.attempts + 1,
        attemptHistory: attemptHistory.map(attempt => attempt.requestId === requestId ? { ...attempt, status: obsoleteBeforeSend ? 'obsolete' : 'cancelled', cost: 0, finishedAt: now(), sent: false } : attempt) });
      checkControl(store.getReviewRun(run.id), control);
    }
    const controller = new AbortController(); // Pause/cancel never abort a billed request.
    let result, receivedCost, receivedUsage;
    try {
      result = await provider.synthesize(run.settings, step.input, { apiKey, signal: controller.signal, requestId });
      receivedCost = knownCost(result?.cost);
      receivedUsage = meteredUsage(result?.usage);
      if (receivedCost === undefined) throw Object.assign(new Error('供应商返回费用未知。'), { uncertain: true });
      let output;
      try { output = validateOutput(result, step.input); }
      catch (error) { throw Object.assign(error, { cost: receivedCost, usage: receivedUsage, uncertain: false }); }
      let stale = false, staleReason;
      try { current(store, run.snapshot); } catch (error) { stale = true; staleReason = error.message; }
      const history = attemptHistory.map(attempt => attempt.requestId === requestId ? { ...attempt, status: stale ? 'obsolete' : 'done', cost: receivedCost, usage: receivedUsage, finishedAt: now(), sent: true } : attempt);
      run = saveStep(run.id, step.id, { status: stale ? 'obsolete' : 'done', output: stale ? null : output,
        cost: step.cost + receivedCost, usage: receivedUsage, attemptHistory: history, receivedAt: now() }, stale ? { status: 'obsolete' } : {});
      await event({ runId: run.id, taskId: run.taskId, index: step.ordinal, stepId: step.id, requestId, status: 'received', cost: receivedCost, totalCost: run.totalCost, usage: receivedUsage ?? undefined });
      if (stale) throw failure('REVIEW_STALE', staleReason, run);
      await event({ runId: run.id, taskId: run.taskId, index: step.ordinal, stepId: step.id, status: 'completed', sourceIds: step.input.sourceIds });
    } catch (error) {
      if (error.code === 'REVIEW_STALE') throw error;
      const cost = knownCost(error.cost), usage = meteredUsage(error.usage);
      const unknown = error.uncertain !== false && cost === undefined || error.uncertain === true;
      let stale = false, staleReason;
      try { current(store, run.snapshot); } catch (changed) { stale = true; staleReason = changed.message; }
      const status = stale ? 'obsolete' : unknown ? 'unknown' : 'failed';
      const message = stale ? staleReason
        : unknown ? '本次模型调用结果未知，请核查费用后再明确重试；重试可能重复收费。'
          : cost !== undefined ? '草稿生成失败，已核实的本次费用已记录；继续可能再次收费。' : '草稿生成失败，请检查模型设置后继续；请求没有自动重试。';
      const history = attemptHistory.map(attempt => attempt.requestId === requestId ? { ...attempt, status: unknown ? 'unknown' : status, cost: cost ?? null, usage, finishedAt: now(), sent: true } : attempt);
      run = saveStep(run.id, step.id, { status, output: null, cost: step.cost + (cost ?? 0), usage, attemptHistory: history, error: message }, { status: stale ? 'obsolete' : control.cancelled ? 'cancelled' : unknown ? 'paused' : 'failed', error: message });
      await event({ runId: run.id, taskId: run.taskId, index: step.ordinal, stepId: step.id, requestId, status: unknown ? 'unknown' : 'failed', ...(cost === undefined ? {} : { cost }), totalCost: run.totalCost, ...(usage ? { usage } : {}) });
      throw failure(stale ? 'REVIEW_STALE' : unknown ? 'REVIEW_UNKNOWN' : 'REVIEW_FAILED', message, run);
    }
  }
  async function execute(runId, control) {
    checkControl(store.getReviewRun(runId), control);
    store.saveReviewRun(runId, { status: 'running', error: '' });
    for (;;) {
      await yieldTurn();
      let run = store.getReviewRun(runId);
      const task = checkControl(run, control);
      const unknown = run.steps.find(step => step.status === 'unknown' || step.status === 'sending');
      if (unknown) stop(run, 'REVIEW_UNKNOWN', '本次模型调用结果未知，请核查费用后再明确重试；重试可能重复收费。');
      const pending = run.steps.find(step => step.status === 'pending');
      if (pending) { await send(run, pending, control); continue; }
      if (run.steps.some(step => step.status !== 'done')) stop(run, 'REVIEW_FAILED', '仍有未完成综述步骤，检查点和费用已保留，请明确继续。', 'failed');
      if (run.phase === 'groups') {
        let appended = false;
        for (const group of run.groups) {
          if (run.groupRoots[group.id]) continue;
          const groupSteps = run.steps.filter(step => step.groupId === group.id);
          const highest = Math.max(...groupSteps.map(step => step.level));
          const frontier = groupSteps.filter(step => step.level === highest).map(step => step.id);
          if (frontier.length === 1) {
            run = store.saveReviewRun(run.id, { groupRoots: { ...run.groupRoots, [group.id]: frontier[0] } });
          } else {
            try { const steps = reuseParent(run, mergeSteps(run, frontier, group, 'merge')); run = store.saveReviewRun(run.id, { steps: [...run.steps, ...steps] }); }
            catch (error) { stop(run, error.code ?? 'REVIEW_CAPACITY', error.message); }
            appended = true; break;
          }
        }
        if (appended) continue;
        const frontier = run.groups.map(group => run.groupRoots[group.id]);
        run = store.saveReviewRun(run.id, { phase: 'global', frontier });
      }
      if (run.phase === 'global') {
        if (run.frontier.length === 1) {
          run = store.saveReviewRun(run.id, { phase: 'final', globalStepId: run.frontier[0] });
        } else {
          try {
            const steps = reuseParent(run, mergeSteps(run, run.frontier, null, 'global'));
            store.saveReviewRun(run.id, { steps: [...run.steps, ...steps], frontier: steps.map(step => step.id) });
          } catch (error) { stop(run, error.code ?? 'REVIEW_CAPACITY', error.message); }
          continue;
        }
      }
      if (run.phase === 'final') {
        checkControl(run, control);
        const existing = run.draftId && store.listDrafts(run.taskId).find(draft => draft.id === run.draftId);
        if (existing) return existing;
        let text;
        try { text = render(run, task); }
        catch (error) { stop(run, error.code ?? 'REVIEW_CAPACITY', error.message); }
        const draft = store.saveDraft(run.taskId, text, 'model-review');
        run = store.saveReviewRun(run.id, { status: 'done', draftId: draft.id, error: '' });
        await event({ runId: run.id, taskId: run.taskId, status: 'saved', draftId: draft.id, totalCost: run.totalCost });
        return store.listDrafts(run.taskId).find(value => value.id === draft.id);
      }
    }
  }
  function drive(runId, startedEvent) {
    const run = store.getReviewRun(runId);
    if (controls.has(runId) || [...controls.values()].some(control => control.taskId === run.taskId)) throw failure('REVIEW_BUSY', '此任务正在生成综述，请等待当前调用结束。', run);
    const control = { taskId: run.taskId, paused: false, cancelled: false };
    controls.set(runId, control);
    control.promise = (async () => {
      if (startedEvent) await event(startedEvent);
      return execute(runId, control);
    })().finally(() => controls.delete(runId));
    return control.promise;
  }
  const workflow = {
    async generate(taskId, consent, budgetUsd) {
      if (consent !== true) throw new Error('请明确确认本次发送后再开始模型任务。');
      budget(budgetUsd);
      if ([...controls.values()].some(control => control.taskId === taskId)) throw new Error('此任务正在生成综述，请等待当前调用结束。');
      const task = store.getTask(taskId);
      current(store, task);
      if (task.items.some(item => item.status !== 'done')) throw new Error('任务尚未完整完成，请先处理未完成项再生成草稿。');
      const settings = validateSettings(task.settings ?? store.getSettings());
      const prepared = prepare(store, task);
      const planning = { id: undefined, taskId, settings, snapshot: prepared.snapshot, groups: prepared.groups };
      let steps;
      try { steps = leafSteps(planning, prepared.units); }
      catch (error) {
        const run = store.createReviewRun({ taskId, ...prepared, settings, budgetUsd, steps: [], status: 'paused' });
        store.saveReviewRun(run.id, { error: error.message });
        throw failure(error.code ?? 'REVIEW_CAPACITY', error.message, run);
      }
      if (!steps.length) throw new Error('本次任务没有可归纳材料。');
      steps = reuseParent(planning, steps);
      const run = store.createReviewRun({ taskId, snapshot: prepared.snapshot, groups: prepared.groups, settings, steps, budgetUsd });
      return drive(run.id, { runId: run.id, taskId, status: 'started', groups: run.groups.length, budgetUsd, revisions: task.revisions });
    },
    async resume(runId, { retryUnknown = false, budgetUsd } = {}) {
      if (controls.has(runId)) throw failure('REVIEW_BUSY', '此综述仍有在途请求，请等待本次调用结束。', store.getReviewRun(runId));
      let run = store.getReviewRun(runId);
      current(store, run.snapshot);
      if (run.status === 'done') return store.listDrafts(run.taskId).find(draft => draft.id === run.draftId);
      if (budgetUsd !== undefined) run = store.saveReviewRun(runId, { budgetUsd: budget(budgetUsd) });
      if (run.steps.some(step => step.status === 'unknown' || step.status === 'sending') && retryUnknown !== true) throw failure('REVIEW_UNKNOWN', '本次模型调用结果未知，请核查费用后再明确重试；重试可能重复收费。', run);
      if (!run.steps.length) stop(run, 'REVIEW_CAPACITY', run.error || '完整材料超出容量，请调整分组并创建新任务。');
      if (reviewBudgetStatus(run).unverifiableUnknownAttempts) stop(run, 'REVIEW_BUDGET', '旧未知请求缺少估计费用，预算无法核实；请先核查历史账单，不能把未知费用当零后重试。');
      store.saveReviewRun(run.id, { steps: run.steps.map(step => ({ ...step,
        attemptHistory: step.attemptHistory.map((attempt, index) => unresolvedAttempt(attempt)
          ? { ...attempt, status: 'unknown', estimatedCost: historicalEstimate(step, attempt, index) } : attempt),
        ...(['failed', 'cancelled', ...(retryUnknown === true ? ['unknown', 'sending'] : [])].includes(step.status) ? { status: 'pending', error: '' } : {}),
      })), status: 'paused', error: '' });
      return drive(run.id);
    },
    pause(runId) {
      const run = store.getReviewRun(runId);
      if (run.status === 'done' || run.status === 'obsolete') return run;
      const control = controls.get(runId); if (control) control.paused = true;
      return store.saveReviewRun(runId, { status: 'paused', error: '综述运行已暂停，已完成检查点和费用保留。' });
    },
    cancel(runId) {
      const run = store.getReviewRun(runId);
      if (run.status === 'done' || run.status === 'obsolete') return run;
      const control = controls.get(runId); if (control) { control.cancelled = true; control.paused = true; }
      return store.saveReviewRun(runId, { status: 'cancelled', steps: run.steps.map(step => step.status === 'pending' ? { ...step, status: 'cancelled' } : step), error: '综述运行已取消；未发送步骤保留。' });
    },
    recover() {
      if (controls.size) throw new Error('综述仍有在途请求，不能同时恢复运行。');
      return store.recoverReviewRuns();
    },
  };
  return workflow;
}
