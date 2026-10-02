import { randomUUID } from 'node:crypto';

const RUN_STATUSES = new Set(['pending', 'running', 'paused', 'cancelled', 'done', 'failed', 'obsolete']);
const STEP_STATUSES = new Set(['pending', 'sending', 'done', 'failed', 'unknown', 'obsolete', 'cancelled']);
const now = () => new Date().toISOString();
const clone = value => JSON.parse(JSON.stringify(value));
const identifier = value => typeof value === 'string' && value.length > 0 && value.length <= 200;
function budget(value) {
  if (!Number.isFinite(value) || value <= 0) throw new Error('综述预算需要为正数。');
  return value;
}
function usage(value) {
  if (value == null) return null;
  if (!Number.isSafeInteger(value.inputTokens) || value.inputTokens < 0 || !Number.isSafeInteger(value.outputTokens) || value.outputTokens < 0) throw new Error('综述用量无效。');
  return { inputTokens: value.inputTokens, outputTokens: value.outputTokens };
}
function step(value, ordinal) {
  if (!identifier(value?.id) || !identifier(value.inputHash)) throw new Error('综述步骤标识无效。');
  const result = { ...clone(value), ordinal, status: value.status ?? 'pending', requestId: value.requestId ?? null,
    attempts: value.attempts ?? 0, attemptHistory: clone(value.attemptHistory ?? []), output: value.output ?? null,
    cost: value.cost ?? 0, usage: usage(value.usage), error: String(value.error ?? '').slice(0, 500) };
  if (!STEP_STATUSES.has(result.status) || !Number.isSafeInteger(result.attempts) || result.attempts < 0 || !Number.isFinite(result.cost) || result.cost < 0 || !Array.isArray(result.attemptHistory) || result.attemptHistory.length !== result.attempts) throw new Error('综述步骤检查点无效。');
  for (const attempt of result.attemptHistory) {
    if (!identifier(attempt.requestId) || !STEP_STATUSES.has(attempt.status) || (attempt.cost != null && (!Number.isFinite(attempt.cost) || attempt.cost < 0))) throw new Error('综述请求尝试无效。');
    attempt.usage = usage(attempt.usage);
  }
  return result;
}

/** The caller owns the SQLite connection. Core tasks/drafts stay in their tables;
 * review steps and all billing attempts commit atomically with their run. */
export function createReviewRepository(db, store) {
  db.exec(`CREATE TABLE IF NOT EXISTS review_runs (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL, snapshot TEXT NOT NULL,
    state TEXT NOT NULL, status TEXT NOT NULL, budget_usd REAL NOT NULL,
    total_cost REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS review_runs_task ON review_runs(task_id,created_at);
  CREATE TABLE IF NOT EXISTS review_steps (
    run_id TEXT NOT NULL REFERENCES review_runs(id), id TEXT NOT NULL,
    ordinal INTEGER NOT NULL, input_hash TEXT NOT NULL, request_id TEXT,
    attempts INTEGER NOT NULL, status TEXT NOT NULL, output TEXT,
    usage TEXT, cost REAL NOT NULL, checkpoint TEXT NOT NULL,
    PRIMARY KEY(run_id,id)
  );`);
  const getRow = id => db.prepare('SELECT * FROM review_runs WHERE id=?').get(id);
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function writeSteps(id, steps) {
    const write = db.prepare(`INSERT INTO review_steps VALUES(?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(run_id,id) DO UPDATE SET ordinal=excluded.ordinal,request_id=excluded.request_id,
      attempts=excluded.attempts,status=excluded.status,output=excluded.output,usage=excluded.usage,
      cost=excluded.cost,checkpoint=excluded.checkpoint`);
    for (const item of steps) write.run(id, item.id, item.ordinal, item.inputHash, item.requestId,
      item.attempts, item.status, JSON.stringify(item.output), JSON.stringify(item.usage), item.cost, JSON.stringify(item));
  }
  function totals(steps) {
    const totalCost = steps.reduce((sum, item) => sum + item.cost, 0);
    if (!Number.isFinite(totalCost)) throw new Error('综述费用超出有效范围。');
    return { totalCost, hasUnknownBilling: steps.some(item => item.status === 'unknown' || item.attemptHistory.some(attempt => attempt.status === 'unknown')) };
  }
  const repository = {
    createReviewRun(input) {
      store.getTask(input.taskId);
      const id = input.id ?? randomUUID();
      if (!identifier(id)) throw new Error('综述运行标识无效。');
      const steps = (input.steps ?? []).map(step);
      if (new Set(steps.map(item => item.id)).size !== steps.length) throw new Error('综述步骤标识重复。');
      const snapshot = clone(input.snapshot ?? store.getTask(input.taskId));
      const settings = Object.fromEntries(['baseUrl', 'model', 'inputPrice', 'outputPrice'].map(key => [key, input.settings?.[key]]));
      // No runtime credential or opaque provider option is persisted.
      if (snapshot.settings) snapshot.settings = clone(settings);
      const { totalCost, hasUnknownBilling } = totals(steps);
      const status = input.status ?? 'pending';
      if (!RUN_STATUSES.has(status)) throw new Error('综述运行状态无效。');
      const createdAt = now();
      const state = { settings, groups: clone(input.groups ?? []), phase: input.phase ?? 'groups',
        frontier: clone(input.frontier ?? []), groupRoots: clone(input.groupRoots ?? {}),
        globalStepId: input.globalStepId ?? null, draftId: null, error: '', hasUnknownBilling,
        originalContext: clone(input.originalContext ?? { excerpt: true, maxCharsPerSource: 120 }),
        parentTaskId: snapshot.parentTaskId ?? null };
      transaction(() => {
        db.prepare('INSERT INTO review_runs VALUES(?,?,?,?,?,?,?,?,?)').run(id, input.taskId,
          JSON.stringify(snapshot), JSON.stringify(state), status, budget(input.budgetUsd), totalCost, createdAt, createdAt);
        writeSteps(id, steps);
      });
      return repository.getReviewRun(id);
    },
    getReviewRun(id) {
      const row = getRow(id);
      if (!row) throw new Error('综述运行不存在。');
      const state = JSON.parse(row.state);
      const steps = db.prepare('SELECT checkpoint FROM review_steps WHERE run_id=? ORDER BY ordinal').all(id).map(item => JSON.parse(item.checkpoint));
      return { ...state, id: row.id, taskId: row.task_id, snapshot: JSON.parse(row.snapshot),
        status: row.status, budgetUsd: row.budget_usd, totalCost: row.total_cost, steps,
        createdAt: row.created_at, updatedAt: row.updated_at };
    },
    listReviewRuns(taskId) {
      if (taskId !== undefined) store.getTask(taskId);
      return db.prepare(`SELECT id FROM review_runs ${taskId === undefined ? '' : 'WHERE task_id=?'} ORDER BY created_at DESC,rowid DESC`)
        .all(...(taskId === undefined ? [] : [taskId])).map(row => repository.getReviewRun(row.id));
    },
    saveReviewRun(id, patch) {
      if (['snapshot', 'taskId', 'settings', 'groups', 'originalContext', 'parentTaskId'].some(key => key in patch)) throw new Error('综述运行输入已经冻结，不能修改。');
      return transaction(() => {
        const previous = repository.getReviewRun(id);
        const status = patch.status ?? previous.status;
        if (!RUN_STATUSES.has(status)) throw new Error('综述运行状态无效。');
        const steps = (patch.steps ?? previous.steps).map(step);
        if (new Set(steps.map(item => item.id)).size !== steps.length) throw new Error('综述步骤标识重复。');
        for (const old of previous.steps) {
          const next = steps.find(item => item.id === old.id);
          if (!next || next.inputHash !== old.inputHash || JSON.stringify(next.input) !== JSON.stringify(old.input) || next.attempts < old.attempts || next.cost < old.cost) throw new Error('不能删除或更改已冻结步骤和费用。');
        }
        const { totalCost, hasUnknownBilling } = totals(steps);
        const { id: _id, taskId: _taskId, snapshot: _snapshot, steps: _steps, status: _status,
          budgetUsd: _budget, totalCost: _cost, createdAt: _created, updatedAt: _updated, ...state } = previous;
        for (const key of ['phase', 'frontier', 'groupRoots', 'globalStepId', 'draftId', 'error', 'contextRetrievals']) {
          if (patch[key] !== undefined) state[key] = clone(patch[key]);
        }
        state.hasUnknownBilling = hasUnknownBilling;
        db.prepare('UPDATE review_runs SET state=?,status=?,budget_usd=?,total_cost=?,updated_at=? WHERE id=?')
          .run(JSON.stringify(state), status, budget(patch.budgetUsd ?? previous.budgetUsd), totalCost, now(), id);
        writeSteps(id, steps);
        return repository.getReviewRun(id);
      });
    },
    recoverReviewRuns() {
      const changed = [];
      for (const run of repository.listReviewRuns()) {
        if (run.status === 'done' || run.status === 'obsolete') continue;
        const steps = run.steps.map(item => {
          if (item.status !== 'sending') return item;
          const attemptHistory = item.attemptHistory.map((attempt, index) => index === item.attemptHistory.length - 1
            ? { ...attempt, status: 'unknown', error: '重启前请求结果未知；明确重试可能重复收费。' } : attempt);
          return { ...item, status: 'unknown', attemptHistory, error: '重启前请求结果未知；明确重试可能重复收费。' };
        });
        if (run.status === 'pending' || run.status === 'running' || steps.some((item, index) => item.status !== run.steps[index].status)) {
          changed.push(repository.saveReviewRun(run.id, { status: run.status === 'cancelled' ? 'cancelled' : 'paused', steps }));
        }
      }
      return changed;
    },
  };
  return repository;
}
