import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { createStore } from './store.mjs';
import { createQueue } from './queue.mjs';
import { createVault } from './vault.mjs';
import * as defaultProvider from './provider.mjs';
import { buildSources, exportMarkdown, exportBibtex } from './domain.mjs';
import { METHODS, IPC_PREFIX, validateCall, validateSender, resolveStaticPath, isAppUrl, publicError } from './ipc-validation.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const APP_URL = 'paper://app/index.html';
const CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const problem = message => new Error(message);

function selectedDocuments(store, projectId, documentIds) {
  const project = store.getProject(projectId);
  const selected = documentIds === undefined ? project.documentIds : documentIds;
  if (!selected.length || selected.some(id => !project.documentIds.includes(id))) throw problem('输入参数无效，请检查后重试。');
  return selected.map(id => store.getDocument(id));
}
async function fingerprint(filename) {
  const hash = createHash('sha256');
  for await (const piece of createReadStream(filename)) hash.update(piece);
  return hash.digest('hex');
}
function currentTask(store, taskId) {
  const task = store.getTask(taskId);
  if (task.stale || task.documentIds.some(id => store.getDocument(id).revision !== task.revisions[id])) throw problem('材料已修订，请创建新任务复核；历史结果仍保留。');
  return task;
}
function meteredUsage(value) {
  return value && Number.isSafeInteger(value.inputTokens) && value.inputTokens >= 0 && Number.isSafeInteger(value.outputTokens) && value.outputTokens >= 0
    ? { inputTokens: value.inputTokens, outputTokens: value.outputTokens } : undefined;
}

/** All file/credential/model authority stays in this main-process service. */
export function createPaperService({ store, vault, dataDir, version = '0.1.0', provider = defaultProvider, queue, dialog, getWindow = () => undefined }) {
  const documentsDir = path.join(dataDir, 'documents');
  const draftJournal = path.join(dataDir, 'draft-requests.jsonl');
  const draftRunning = new Set();
  const queueEngine = queue ?? createQueue(store, { provider, getCredential: settings => credential(settings) });
  function settingsStatus() {
    const settings = store.getSettings();
    return { ...settings, hasKey: vault.has(settings.baseUrl), encryptionAvailable: vault.encryptionAvailable() };
  }
  function credential(settings) {
    const valid = defaultProvider.validateSettings(settings);
    const key = vault.get(valid.baseUrl);
    if (!key && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(valid.baseUrl).hostname)) return '';
    if (!key) throw problem('请先保存模型 API 密钥。');
    return key;
  }
  function dispatch(promise) { Promise.resolve(promise).catch(() => {}); }
  async function journal(entry) {
    await fs.mkdir(dataDir, { recursive: true });
    await fs.appendFile(draftJournal, `${JSON.stringify({ ...entry, at: new Date().toISOString() })}\n`, { mode: 0o600 });
  }
  const implementation = {
    listDocuments: options => store.listDocuments(options),
    getDocument: id => store.getDocument(id),
    async importPdfs() {
      const result = await dialog.showOpenDialog(getWindow(), { title: '导入原版 PDF', properties: ['openFile', 'multiSelections'], filters: [{ name: 'PDF 文档', extensions: ['pdf'] }] });
      if (result.canceled) return [];
      await fs.mkdir(documentsDir, { recursive: true });
      const imported = [];
      for (const filename of result.filePaths) {
        const temporary = path.join(documentsDir, `${randomUUID()}.importing`);
        try {
          const stat = await fs.stat(filename);
          if (!stat.isFile()) throw problem('PDF 导入失败，请确认文件是可读取的原版 PDF。');
          await fs.copyFile(filename, temporary);
          const file = await fs.open(temporary, 'r');
          let header;
          try { const bytes = Buffer.alloc(1024); const read = await file.read(bytes, 0, bytes.length, 0); header = bytes.subarray(0, read.bytesRead).toString('latin1'); }
          finally { await file.close(); }
          if (!header.includes('%PDF-')) throw problem('PDF 导入失败，请确认文件是可读取的原版 PDF。');
          const hash = await fingerprint(temporary);
          const destination = path.join(documentsDir, `${hash}.pdf`);
          // Hash the copied bytes rather than a source path that can change.
          try { await fs.copyFile(temporary, destination, fs.constants.COPYFILE_EXCL); }
          catch (error) { if (error.code !== 'EEXIST') throw error; }
          const basename = path.basename(filename);
          const document = store.addDocument({ id: hash, sha256: hash, title: basename.replace(/\.pdf$/i, '') || '未命名 PDF', fileName: basename, pageCount: 0 });
          if (!imported.some(item => item.id === document.id)) imported.push(document);
        } catch { throw problem('PDF 导入失败，请确认文件是可读取的原版 PDF。'); }
        finally { await fs.unlink(temporary).catch(() => {}); }
      }
      return imported;
    },
    async readPdf(id) {
      const document = store.getDocument(id);
      if (!/^[a-f0-9]{64}$/.test(document.sha256) || document.id !== document.sha256) throw problem('输入参数无效，请检查后重试。');
      const bytes = await fs.readFile(path.join(documentsDir, `${document.sha256}.pdf`));
      return new Uint8Array(bytes);
    },
    savePages: (id, pages, pageCount) => store.savePages(id, pages, pageCount),
    parseFailed: id => { store.getDocument(id); store.setParseError(id, 'PDF 文字解析失败，原文仍可阅读；请使用人工证据。'); },
    setReadPage: (id, page) => store.setReadPage(id, page),
    listProjects: () => store.listProjects(),
    createProject: input => store.createProject(input),
    addToProject: (projectId, ids) => store.addToProject(projectId, ids),
    removeFromProject: (projectId, id) => { store.getDocument(id); return store.removeFromProject(projectId, id); },
    listEvidence: id => { store.getDocument(id); return store.listEvidence(id); },
    getEvidence: id => store.getEvidence(id),
    saveEvidence: input => store.saveEvidence(input),
    deleteEvidence: id => store.deleteEvidence(id),
    listTasks: projectId => store.listTasks(projectId),
    getTask: id => store.getTask(id),
    previewTask(projectId, documentIds) {
      const documents = selectedDocuments(store, projectId, documentIds);
      const project = store.getProject(projectId), settings = store.getSettings();
      let requests = 0, characters = 0, missingText = 0, estimatedCost = 0;
      for (const document of documents) {
        const groups = buildSources(document);
        if (!groups.length) missingText++;
        for (const group of groups) {
          const length = group.reduce((sum, source) => sum + source.text.length, 0);
          characters += length; requests++;
          // Preview still works before a model name has been configured.
          estimatedCost += provider.estimateCost({ ...settings, model: settings.model || '尚未配置' }, length + project.question.length + 2000);
        }
      }
      return { documentCount: documents.length, requests, characters, missingText, estimatedCost, baseUrl: settings.baseUrl, model: settings.model };
    },
    createTask(input) {
      selectedDocuments(store, input.projectId, input.documentIds);
      let settings = null;
      if (input.mode === 'model') {
        if (input.consent !== true) throw problem('请明确确认本次发送后再开始模型任务。');
        settings = defaultProvider.validateSettings(store.getSettings()); credential(settings);
      }
      const task = store.createTask({ ...input, settings });
      dispatch(queueEngine.start(task.id));
      return task;
    },
    pauseTask: id => { store.getTask(id); queueEngine.pause(id); },
    resumeTask(id, options) {
      const task = currentTask(store, id);
      if (task.mode === 'model') credential(task.settings);
      dispatch(queueEngine.resume(id, options));
    },
    cancelTask: id => { store.getTask(id); queueEngine.cancel(id); },
    getSettings: settingsStatus,
    saveSettings(input) {
      const settings = defaultProvider.validateSettings(input);
      if (input.apiKey?.trim()) vault.set(settings.baseUrl, input.apiKey);
      else if (input.clearKey) vault.clear(settings.baseUrl);
      store.saveSettings(settings);
      return settingsStatus();
    },
    async explain(text, purpose) {
      const settings = defaultProvider.validateSettings(store.getSettings());
      const result = await provider.explainSelection(settings, { text, purpose }, { apiKey: credential(settings) });
      return { text: result.text, cost: result.cost };
    },
    async exportTask(id, format) {
      const task = store.getTask(id), documents = task.documentIds.map(documentId => store.getDocument(documentId));
      const latest = store.listDrafts(id)[0];
      const content = format === 'markdown' ? exportMarkdown(task, documents, latest?.text || '') : exportBibtex(documents);
      const extension = format === 'markdown' ? 'md' : 'bib';
      const result = await dialog.showSaveDialog(getWindow(), { title: '导出研究结果', defaultPath: `research-${id.slice(0, 8)}.${extension}`, filters: [{ name: format === 'markdown' ? 'Markdown' : 'BibTeX', extensions: [extension] }] });
      if (result.canceled || !result.filePath) return { cancelled: true };
      await fs.writeFile(result.filePath, content, 'utf8');
      return { cancelled: false, fileName: path.basename(result.filePath) };
    },
    listDrafts: taskId => { store.getTask(taskId); return store.listDrafts(taskId); },
    saveDraft(taskId, value) {
      const draft = store.saveDraft(taskId, value, 'manual');
      return store.listDrafts(taskId).find(item => item.id === draft.id);
    },
    async generateDraft(taskId, consent, budgetUsd) {
      if (consent !== true) throw problem('请明确确认本次发送后再开始模型任务。');
      if (draftRunning.has(taskId)) throw problem('此任务正在生成草稿，请等待当前调用结束。');
      const task = currentTask(store, taskId);
      if (task.items.some(item => item.status !== 'done')) throw problem('任务尚未完整完成，请先处理未完成项再生成草稿。');
      const settings = defaultProvider.validateSettings(task.settings ?? store.getSettings()), key = credential(settings);
      const cells = [];
      for (const item of task.items) {
        const document = store.getDocument(item.documentId);
        const sources = new Set((task.sources === undefined ? buildSources(document).flat() : task.sources[document.id] ?? []).map(source => source.id));
        for (const cell of item.result?.cells ?? []) {
          if (cell.status !== 'supported') continue;
          const facts = cell.facts === undefined ? [cell] : cell.facts;
          if (!Array.isArray(facts)) throw problem('来源无法核对，草稿未生成。');
          for (const fact of facts) {
          if (typeof fact.value !== 'string' || !fact.value.trim() || typeof (fact.condition ?? '') !== 'string' || !Array.isArray(fact.sourceIds) || !fact.sourceIds.length || fact.sourceIds.some(id => {
            if (sources.has(id)) return false;
            const match = /^ev:([A-Za-z0-9_-]+):r([1-9]\d*)$/.exec(id);
            if (!match) return true;
            try {
              const evidence = store.getEvidence(match[1]);
              return evidence.documentId !== document.id || !(evidence.revision === Number(match[2]) || evidence.history?.some(version => version.revision === Number(match[2])));
            } catch { return true; }
          })) throw problem('来源无法核对，草稿未生成。');
          const incoming = { paperTitle: document.title, field: cell.field, value: fact.value, sourceIds: fact.sourceIds, condition: fact.condition || '' };
          // Preserve long combined extraction cells by splitting with the same
          // allowed references. Never silently truncate a paper or field.
          if (incoming.value.length > 4000 || incoming.condition.length > 2000) {
            const values = Array.from({ length: Math.ceil(incoming.value.length / 4000) }, (_, i) => incoming.value.slice(i * 4000, (i + 1) * 4000));
            const conditions = Array.from({ length: Math.max(1, Math.ceil(incoming.condition.length / 2000)) }, (_, i) => incoming.condition.slice(i * 2000, (i + 1) * 2000));
            for (const value of values) for (const condition of conditions) cells.push({ ...incoming, value, condition });
          } else cells.push(incoming);
          }
        }
      }
      if (!cells.length) throw problem('来源无法核对，草稿未生成。');
      const groups = []; let group = [], length = 0;
      for (const cell of cells) {
        const size = JSON.stringify(cell).length;
        if (group.length && length + size > 16000) { groups.push(group); group = []; length = 0; }
        group.push(cell); length += size;
      }
      if (group.length) groups.push(group);
      const runId = randomUUID(), blocks = []; let cost = 0;
      draftRunning.add(taskId);
      try {
        await journal({ runId, taskId, status: 'started', groups: groups.length, budgetUsd, revisions: task.revisions });
        for (let index = 0; index < groups.length; index++) {
          currentTask(store, taskId);
          const batch = groups[index], sourceIds = [...new Set(batch.flatMap(cell => cell.sourceIds))];
          const input = { question: task.question, cells: batch, sourceIds };
          const estimate = provider.estimateCost(settings, JSON.stringify(input).length + 2000);
          if (cost + estimate > budgetUsd) throw problem('预算不足以预留下一次请求的估计费用，请提高预算后继续。');
          await journal({ runId, taskId, index, status: 'sending', estimate });
          let result;
          try { result = await provider.synthesize(settings, input, { apiKey: key }); }
          catch (error) {
            const knownCost = Number.isFinite(error.cost) && error.cost >= 0 ? error.cost : undefined;
            if (knownCost !== undefined) cost += knownCost;
            await journal({ runId, taskId, index, status: error.uncertain ? 'unknown' : 'failed', cost: knownCost, totalCost: cost, usage: meteredUsage(error.usage) });
            if (error.uncertain) throw problem('本次模型调用结果未知，请核查费用后再明确重试。');
            if (knownCost !== undefined) throw problem('草稿生成失败，已核实的本次费用已记录；重试可能再次收费。');
            throw error;
          }
          if (!Number.isFinite(result.cost) || result.cost < 0 || !Array.isArray(result.paragraphs)) throw problem('来源无法核对，草稿未生成。');
          cost += result.cost;
          await journal({ runId, taskId, index, status: 'received', cost: result.cost, totalCost: cost, usage: meteredUsage(result.usage) });
          currentTask(store, taskId);
          const allowed = new Set(sourceIds);
          for (const paragraph of result.paragraphs) if (typeof paragraph.text !== 'string' || !Array.isArray(paragraph.sourceIds) || paragraph.sourceIds.some(id => !allowed.has(id))) throw problem('来源无法核对，草稿未生成。');
          blocks.push(`## 分组 ${index + 1}/${groups.length}\n\n` + result.paragraphs.map(paragraph => `${paragraph.text}${paragraph.sourceIds.length ? `\n\n来源：[${paragraph.sourceIds.join(', ')}]` : '\n\n本段没有来源，请核对是否仅说明缺口。'}`).join('\n\n'));
          // Store all records so interruption never implies a free automatic retry.
          await journal({ runId, taskId, index, status: 'completed', sourceIds });
        }
        currentTask(store, taskId);
        const text = `# 证据分组草稿\n\n范围：任务快照 ${task.documentIds.length} 篇；全部已完成证据分为 ${groups.length} 组输入。\n\n状态：分组独立归纳，尚未进行全局综述；组间分歧需要人工整合。不会覆盖已有人工稿。\n\n模型：${settings.model}；本次用量按已配置单价折算 ${cost.toFixed(6)} USD（Token 用量来自供应商响应，实际账单由供应商决定）。\n\n${blocks.join('\n\n')}`;
        const draft = store.saveDraft(taskId, text, 'model-grouped');
        await journal({ runId, taskId, status: 'saved', draftId: draft.id, totalCost: cost });
        return store.listDrafts(taskId).find(item => item.id === draft.id);
      } finally { draftRunning.delete(taskId); }
    },
    appInfo: () => ({ version, dataDir }),
  };
  return Object.freeze(Object.fromEntries(METHODS.map(method => [method, async (...args) => {
    try { validateCall(method, args); return await implementation[method](...args); }
    catch (error) { throw publicError(error); }
  }])));
}

async function bootElectron() {
  const { app, BrowserWindow, ipcMain, protocol, session, safeStorage, dialog } = await import('electron');
  protocol.registerSchemesAsPrivileged([{ scheme: 'paper', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
  if (process.env.PAPER_DATA_DIR) {
    const isolatedDir = path.resolve(process.env.PAPER_DATA_DIR);
    await fs.mkdir(isolatedDir, { recursive: true });
    app.setPath('userData', isolatedDir);
  }
  // Registration/path setup must finish before ready, but awaiting ready in
  // this ESM entrypoint would make Electron wait on its own startup promise.
  app.whenReady().then(async () => {
  const dataDir = app.getPath('userData');
  await fs.mkdir(dataDir, { recursive: true });
  const store = createStore(path.join(dataDir, 'research.db'));
  const vault = createVault(dataDir, safeStorage);
  const queue = createQueue(store, { provider: defaultProvider, getCredential: settings => vault.get(settings.baseUrl) });
  queue.recover();
  let mainWindow;
  const service = createPaperService({ store, vault, queue, dataDir, version: app.getVersion(), dialog, getWindow: () => mainWindow });
  const staticRoot = path.resolve(here, '../dist/renderer');
  protocol.handle('paper', async request => {
    try {
      if (request.method !== 'GET' || request.initiatorOrigin && request.initiatorOrigin !== 'paper://app') return new Response('', { status: 403 });
      const filename = resolveStaticPath(request.url, staticRoot);
      const extension = path.extname(filename).toLowerCase();
      const contentTypes = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.pfb': 'application/octet-stream', '.bcmap': 'application/octet-stream', '.wasm': 'application/wasm', '.icc': 'application/octet-stream' };
      if (!contentTypes[extension]) return new Response('', { status: 404 });
      return new Response(await fs.readFile(filename), { headers: { 'Content-Type': contentTypes[extension], 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } });
    } catch { return new Response('', { status: 404 }); }
  });
  const appSession = session.defaultSession;
  appSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  appSession.setPermissionCheckHandler(() => false);
  appSession.on('will-download', event => event.preventDefault());
  // The renderer never needs HTTP/file access; model traffic uses Node fetch.
  appSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !isAppUrl(details.url) && !details.url.startsWith('blob:paper://app/') && !details.url.startsWith('data:') }));
  for (const method of METHODS) ipcMain.handle(`${IPC_PREFIX}${method}`, async (event, ...args) => {
    try { validateSender(event, mainWindow); return await service[method](...args); }
    catch (error) { throw publicError(error); }
  });
  function createWindow() {
    const hidden = process.env.PAPER_START_HIDDEN === '1';
    mainWindow = new BrowserWindow({ width: 1440, height: 960, minWidth: 1000, minHeight: 680, show: false, title: '论文 AI 阅读器', autoHideMenuBar: true, webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false } });
    mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    mainWindow.webContents.on('will-navigate', event => event.preventDefault());
    mainWindow.webContents.on('will-frame-navigate', event => event.preventDefault());
    mainWindow.webContents.on('will-attach-webview', event => event.preventDefault());
    mainWindow.webContents.on('will-redirect', event => event.preventDefault());
    if (!hidden) mainWindow.once('ready-to-show', () => mainWindow.show());
    mainWindow.on('closed', () => { mainWindow = null; });
    void mainWindow.loadURL(APP_URL).catch(() => {});
  }
  createWindow();
  app.on('activate', () => { if (!mainWindow) createWindow(); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('will-quit', () => { store.close(); });
  }).catch(error => {
    console.error(`应用窗口初始化失败：${publicError(error).message}`);
    process.exit(1);
  });
}

// Pure Node tests import the real service without loading Electron.
if (process.versions.electron) {
  // Keep Electron's ESM entrypoint alive until privileged protocol registration
  // and startup finish. A failed bootstrap must not retain an invisible app.
  await bootElectron().catch(error => {
    console.error(`应用启动失败：${publicError(error).message}`);
    process.exit(1);
  });
}
