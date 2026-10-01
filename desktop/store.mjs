import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { FIELDS, coverage, buildSources } from './domain.mjs';

const now = () => new Date().toISOString();
const encode = value => JSON.stringify(value);
const decode = (value, fallback = null) => value ? JSON.parse(value) : fallback;
function text(value, name, max = 100000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`${name}不能为空或过长`);
  return value.trim();
}

export function createStore(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS documents(id TEXT PRIMARY KEY, sha256 TEXT UNIQUE NOT NULL, title TEXT NOT NULL, file_name TEXT NOT NULL, page_count INTEGER NOT NULL, pages TEXT NOT NULL DEFAULT '[]', revision INTEGER NOT NULL DEFAULT 1, read_page INTEGER NOT NULL DEFAULT 1, parse_error TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, name TEXT NOT NULL, question TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS project_documents(project_id TEXT NOT NULL REFERENCES projects(id), document_id TEXT NOT NULL REFERENCES documents(id), PRIMARY KEY(project_id,document_id));
    CREATE TABLE IF NOT EXISTS evidence(id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id), page INTEGER NOT NULL, rect TEXT, text TEXT NOT NULL, field TEXT NOT NULL, value TEXT NOT NULL, condition TEXT NOT NULL, confirmed INTEGER NOT NULL, revision INTEGER NOT NULL, explanation TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS evidence_document ON evidence(document_id);
    CREATE TABLE IF NOT EXISTS evidence_versions(evidence_id TEXT NOT NULL, revision INTEGER NOT NULL, snapshot TEXT NOT NULL, PRIMARY KEY(evidence_id,revision));
    CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), snapshot TEXT NOT NULL, status TEXT NOT NULL, stale INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS jobs(task_id TEXT NOT NULL REFERENCES tasks(id), document_id TEXT NOT NULL REFERENCES documents(id), ordinal INTEGER NOT NULL, input_revision INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', next_chunk INTEGER NOT NULL DEFAULT 0, outputs TEXT NOT NULL DEFAULT '[]', result TEXT, cost REAL NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '', PRIMARY KEY(task_id,document_id));
    CREATE INDEX IF NOT EXISTS jobs_status ON jobs(task_id,status);
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), text TEXT NOT NULL, kind TEXT NOT NULL, created_at TEXT NOT NULL);
  `);
  if (!db.prepare('PRAGMA table_info(evidence)').all().some(column => column.name === 'deleted')) db.exec('ALTER TABLE evidence ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0');
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function document(row) {
    if (!row) throw new Error('论文不存在');
    return { id: row.id, sha256: row.sha256, title: row.title, fileName: row.file_name, pageCount: row.page_count, pages: decode(row.pages, []), revision: row.revision, readPage: row.read_page, parseError: row.parse_error, createdAt: row.created_at };
  }
  function evidence(row) {
    if (!row) throw new Error('证据不存在');
    return { id: row.id, documentId: row.document_id, page: row.page, rect: decode(row.rect), text: row.text, field: row.field, value: row.value, condition: row.condition, confirmed: !!row.confirmed, revision: row.revision, explanation: row.explanation, createdAt: row.created_at, deleted: !!row.deleted,
      history: all('SELECT snapshot FROM evidence_versions WHERE evidence_id=? ORDER BY revision DESC', row.id).map(v => decode(v.snapshot)) };
  }
  function touchDocument(id) {
    run('UPDATE documents SET revision=revision+1 WHERE id=?', id);
    run('UPDATE tasks SET stale=1 WHERE id IN (SELECT task_id FROM jobs WHERE document_id=?)', id);
  }
  const store = {
    addDocument(input) {
      const duplicate = get('SELECT * FROM documents WHERE sha256=?', text(input.sha256, '指纹', 200));
      if (duplicate) return document(duplicate);
      const id = input.id ?? randomUUID();
      run('INSERT INTO documents(id,sha256,title,file_name,page_count,pages,created_at) VALUES(?,?,?,?,?,?,?)',
        id, input.sha256, text(input.title, '标题', 1000), text(input.fileName, '文件名', 1000), input.pageCount ?? 0, encode(input.pages ?? []), now());
      return store.getDocument(id);
    },
    getDocument(id) { return document(get('SELECT * FROM documents WHERE id=?', id)); },
    listDocuments({ projectId, search = '', offset = 0, limit = 40 } = {}) {
      if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error('无效分页');
      const where = ['d.title LIKE ?']; const args = [`%${search}%`];
      if (projectId) { where.push('d.id IN (SELECT document_id FROM project_documents WHERE project_id=?)'); args.push(projectId); }
      const condition = where.join(' AND ');
      return { items: all(`SELECT d.* FROM documents d WHERE ${condition} ORDER BY created_at DESC,id LIMIT ? OFFSET ?`, ...args, limit, offset).map(document),
        total: get(`SELECT COUNT(*) AS n FROM documents d WHERE ${condition}`, ...args).n };
    },
    savePages(id, pages, pageCount, parseError = '') {
      // A parse replaces the complete physical document. Empty text on a
      // scanned page is valid; an omitted page would erase existing content.
      if (!Array.isArray(pages) || !Number.isInteger(pageCount) || pageCount < 1 || pages.length !== pageCount ||
        pages.some(p => !p || !Number.isInteger(p.page) || p.page < 1 || p.page > pageCount || typeof p.text !== 'string') || new Set(pages.map(p => p.page)).size !== pages.length) throw new Error('无效页文本');
      const old = store.getDocument(id);
      transaction(() => {
        run('UPDATE documents SET pages=?,page_count=?,parse_error=? WHERE id=?', encode(pages), pageCount, String(parseError).slice(0, 300), id);
        if (encode(old.pages) !== encode(pages)) touchDocument(id);
      });
      return store.getDocument(id);
    },
    setParseError(id, error) { run('UPDATE documents SET parse_error=? WHERE id=?', String(error).slice(0, 300), id); },
    setReadPage(id, page) { const d = store.getDocument(id); if (!Number.isInteger(page) || page < 1 || page > Math.max(d.pageCount, 1)) throw new Error('无效页码'); run('UPDATE documents SET read_page=? WHERE id=?', page, id); },
    createProject(input) {
      const id = randomUUID(); run('INSERT INTO projects VALUES(?,?,?,?)', id, text(input.name, '项目名', 200), text(input.question, '研究问题', 5000), now());
      return store.getProject(id);
    },
    getProject(id) {
      const row = get('SELECT * FROM projects WHERE id=?', id); if (!row) throw new Error('研究项目不存在');
      const ids = all('SELECT document_id FROM project_documents WHERE project_id=? ORDER BY document_id', id).map(r => r.document_id);
      return { id, name: row.name, question: row.question, documentIds: ids, documentCount: ids.length, createdAt: row.created_at };
    },
    listProjects() { return all('SELECT id FROM projects ORDER BY created_at DESC').map(r => store.getProject(r.id)); },
    addToProject(projectId, ids) {
      store.getProject(projectId);
      if (!Array.isArray(ids)) throw new Error('无效论文集合');
      transaction(() => { for (const id of new Set(ids)) { store.getDocument(id); run('INSERT OR IGNORE INTO project_documents VALUES(?,?)', projectId, id); } });
      return store.getProject(projectId);
    },
    removeFromProject(projectId, documentId) { run('DELETE FROM project_documents WHERE project_id=? AND document_id=?', projectId, documentId); return store.getProject(projectId); },
    saveEvidence(input) {
      const doc = store.getDocument(input.documentId);
      if (!Number.isInteger(input.page) || input.page < 1 || input.page > Math.max(doc.pageCount, 1)) throw new Error('无效证据页码');
      if (!FIELDS.some(f => f.key === input.field)) throw new Error('未知比较字段');
      if (input.rect != null && (!Array.isArray(input.rect) || input.rect.length !== 4 || input.rect.some(n => !Number.isFinite(n) || n < 0 || n > 1) || input.rect[2] < input.rect[0] || input.rect[3] < input.rect[1])) throw new Error('无效来源区域');
      const id = input.id ?? randomUUID();
      const old = input.id ? store.getEvidence(id) : null;
      if (old?.deleted) throw new Error('此证据已删除，请新建证据卡；历史版本仍可查看。');
      if (old && old.documentId !== input.documentId) throw new Error('不能更改证据所属论文');
      transaction(() => {
        if (old) { const { history, ...snapshot } = old; run('INSERT OR IGNORE INTO evidence_versions VALUES(?,?,?)', old.id, old.revision, encode(snapshot)); }
        run(`INSERT INTO evidence(id,document_id,page,rect,text,field,value,condition,confirmed,revision,explanation,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET page=excluded.page,rect=excluded.rect,text=excluded.text,field=excluded.field,value=excluded.value,condition=excluded.condition,confirmed=excluded.confirmed,revision=excluded.revision,explanation=excluded.explanation,deleted=0`,
          id, input.documentId, input.page, encode(input.rect ?? null), text(input.text, '原文'), input.field, text(input.value, '证据结论', 20000), String(input.condition ?? '').slice(0, 5000), input.confirmed ? 1 : 0, (old?.revision ?? 0) + 1, String(input.explanation ?? '').slice(0, 20000), old?.createdAt ?? now());
        const { history, ...saved } = evidence(get('SELECT * FROM evidence WHERE id=?', id));
        run('INSERT INTO evidence_versions VALUES(?,?,?)', id, saved.revision, encode(saved));
        touchDocument(input.documentId);
      });
      return store.getEvidence(id);
    },
    getEvidence(id) { return evidence(get('SELECT * FROM evidence WHERE id=?', id)); },
    listEvidence(documentId) { return all('SELECT * FROM evidence WHERE document_id=? AND deleted=0 ORDER BY created_at DESC', documentId).map(evidence); },
    deleteEvidence(id) { const e = store.getEvidence(id); transaction(() => { run('UPDATE evidence SET deleted=1 WHERE id=?', id); touchDocument(e.documentId); }); },
    createTask(input) {
      const project = store.getProject(input.projectId);
      const ids = [...new Set(input.documentIds ?? project.documentIds)];
      if (!ids.length || ids.some(id => !project.documentIds.includes(id))) throw new Error('任务需要项目内的论文');
      if (!['evidence', 'model'].includes(input.mode)) throw new Error('无效整理方式');
      if (input.mode === 'model' && (!Number.isFinite(input.budgetUsd) || input.budgetUsd <= 0)) throw new Error('模型任务需要正数预算');
      const docs = ids.map(store.getDocument);
      const snapshot = { question: project.question, documentIds: ids, revisions: Object.fromEntries(docs.map(d => [d.id, d.revision])),
        sources: Object.fromEntries(docs.map(d => [d.id, buildSources(d).flat()])),
        fields: FIELDS, mode: input.mode, settings: input.settings ?? null, budgetUsd: input.budgetUsd ?? 0 };
      const id = randomUUID();
      transaction(() => {
        run('INSERT INTO tasks(id,project_id,snapshot,status,created_at) VALUES(?,?,?,?,?)', id, project.id, encode(snapshot), 'pending', now());
        docs.forEach((d, i) => run('INSERT INTO jobs(task_id,document_id,ordinal,input_revision) VALUES(?,?,?,?)', id, d.id, i, d.revision));
      });
      return store.getTask(id);
    },
    getTask(id) {
      const row = get('SELECT * FROM tasks WHERE id=?', id); if (!row) throw new Error('任务不存在');
      const snapshot = decode(row.snapshot);
      const items = all('SELECT * FROM jobs WHERE task_id=? ORDER BY ordinal', id).map(j => ({
        documentId: j.document_id, revision: j.input_revision, status: j.status, nextChunk: j.next_chunk, outputs: decode(j.outputs, []), result: decode(j.result), cost: j.cost, error: j.error
      }));
      const result = { ...snapshot, id, projectId: row.project_id, status: row.status, stale: !!row.stale, createdAt: row.created_at, items, totalCost: items.reduce((n, i) => n + i.cost, 0) };
      result.coverage = coverage(result);
      return result;
    },
    listTasks(projectId) { return all(`SELECT id FROM tasks ${projectId ? 'WHERE project_id=?' : ''} ORDER BY created_at DESC`, ...(projectId ? [projectId] : [])).map(r => store.getTask(r.id)); },
    setTaskStatus(id, status) {
      if (!['pending', 'running', 'paused', 'cancelled', 'done', 'failed'].includes(status)) throw new Error('无效任务状态');
      run('UPDATE tasks SET status=? WHERE id=?', status, id);
    },
    setTaskBudget(id, budgetUsd) {
      if (!Number.isFinite(budgetUsd) || budgetUsd <= 0) throw new Error('预算需要为正数');
      const row = get('SELECT snapshot FROM tasks WHERE id=?', id);
      if (!row) throw new Error('任务不存在');
      const snapshot = decode(row.snapshot); snapshot.budgetUsd = budgetUsd;
      run('UPDATE tasks SET snapshot=? WHERE id=?', encode(snapshot), id);
    },
    saveJob(taskId, documentId, patch) {
      return transaction(() => {
        const row = get('SELECT * FROM jobs WHERE task_id=? AND document_id=?', taskId, documentId);
        if (!row) throw new Error('任务论文不存在');
        // A result belongs to the entire frozen task, even when a different
        // paper made that task stale. Keep billing, but reject its checkpoint.
        if (get('SELECT stale FROM tasks WHERE id=?', taskId).stale || store.getDocument(documentId).revision !== row.input_revision) {
          const cost = patch.cost ?? row.cost;
          if (!Number.isFinite(cost) || cost < 0) throw new Error('无效检查点');
          run('UPDATE tasks SET stale=1 WHERE id=?', taskId);
          const status = patch.status === 'cancelled' && row.status === 'pending' ? 'cancelled' : 'obsolete';
          run('UPDATE jobs SET status=?,cost=?,error=? WHERE task_id=? AND document_id=?', status, cost, String(patch.error ?? row.error).slice(0, 500), taskId, documentId);
          return false;
        }
        const value = { status: patch.status ?? row.status, nextChunk: patch.nextChunk ?? row.next_chunk, outputs: patch.outputs ?? decode(row.outputs, []), result: patch.result === undefined ? decode(row.result) : patch.result, cost: patch.cost ?? row.cost, error: patch.error ?? row.error };
        if (!['pending', 'running', 'done', 'failed', 'unknown', 'cancelled', 'obsolete'].includes(value.status) || !Number.isInteger(value.nextChunk) || value.nextChunk < 0 || !Number.isFinite(value.cost) || value.cost < 0) throw new Error('无效检查点');
        run('UPDATE jobs SET status=?,next_chunk=?,outputs=?,result=?,cost=?,error=? WHERE task_id=? AND document_id=?', value.status, value.nextChunk, encode(value.outputs), encode(value.result), value.cost, String(value.error).slice(0, 500), taskId, documentId);
        return true;
      });
    },
    recoverTasks() {
      transaction(() => {
        run("UPDATE jobs SET status='unknown',error='上次外部调用结果未知，重试可能重复收费' WHERE status='running' AND task_id IN (SELECT id FROM tasks WHERE json_extract(snapshot,'$.mode')='model')");
        run("UPDATE jobs SET status='pending' WHERE status='running'");
        // Restart is offline by default. Queued tasks also lost their in-memory
        // runner, so present a resumable pause while leaving unsent jobs pending.
        run("UPDATE tasks SET status='paused' WHERE status IN ('running','pending')");
      });
    },
    saveSettings(input) {
      const allowed = ['baseUrl', 'model', 'inputPrice', 'outputPrice'];
      const safe = Object.fromEntries(allowed.filter(k => input[k] !== undefined).map(k => [k, input[k]]));
      run('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', 'model', encode(safe));
      return safe;
    },
    getSettings() { return decode(get("SELECT value FROM settings WHERE key='model'")?.value, { baseUrl: 'https://api.openai.com/v1', model: '', inputPrice: 0, outputPrice: 0 }); },
    saveDraft(taskId, value, kind = 'manual') {
      store.getTask(taskId); const id = randomUUID();
      run('INSERT INTO drafts VALUES(?,?,?,?,?)', id, taskId, text(value, '草稿', 200000), kind, now());
      return { id, taskId, text: value, kind };
    },
    listDrafts(taskId) { return all('SELECT * FROM drafts WHERE task_id=? ORDER BY created_at DESC', taskId).map(r => ({ id: r.id, taskId: r.task_id, text: r.text, kind: r.kind, createdAt: r.created_at })); },
    close() { db.close(); }
  };
  return store;
}
