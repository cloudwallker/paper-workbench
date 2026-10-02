import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { createStore } from './store.mjs';
import { createQueue } from './queue.mjs';
import { createReviewWorkflow, reviewBudgetStatus } from './review-workflow.mjs';
import { createVault } from './vault.mjs';
import * as defaultProvider from './provider.mjs';
import { buildSources, exportMarkdown, exportBibtex,taskGroups } from './domain.mjs';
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
export function createPaperService({ store, vault, dataDir, version = '0.2.0', provider = defaultProvider, queue, dialog, getWindow = () => undefined }) {
  const documentsDir = path.join(dataDir, 'documents');
  const draftJournal = path.join(dataDir, 'draft-requests.jsonl');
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
  const metadata = d => ({...d,pages:[],hasText:d.pages.some(p=>p.text.trim())});
  const reviewWorkflow=createReviewWorkflow(store,{provider,getCredential:credential,journal});
  function reviewSummary(run,task) {
    const {snapshot,...summary}=run;
    const affected=new Set(task.impacts.flatMap(impact=>[...impact.sourceIds,...task.items.filter(i=>i.documentId===impact.documentId).flatMap(i=>i.result?.cells.filter(c=>impact.fields.includes(c.field)).flatMap(c=>c.sourceIds ?? []) ?? [])]));
    return {...summary,...reviewBudgetStatus(run),steps:run.steps.map(({input,...step})=>({...step,sourceIds:input?.sourceIds ?? [],affectedParagraphs:(step.output?.paragraphs ?? []).flatMap((p,index)=>task.scopeChanged || p.sourceIds.some(id=>affected.has(id) || task.impacts.some(i=>i.kind==='parse' && id.startsWith(i.documentId+':')))?[index]:[])}))};
  }
  async function meteredRequest(kind,input,call) {
    const id=randomUUID(),start={kind,status:'sending',attempts:1,requestId:id,inputVersion:input.revision,documentId:input.documentId,sourceIds:input.sourceIds ?? []};store.saveRequest(id,start);
    try {const result=await call();store.saveRequest(id,{...start,status:'received',cost:result.cost,usage:meteredUsage(result.usage)});return {id,result};}
    catch(error){store.saveRequest(id,{...start,status:error.uncertain?'unknown':'failed',...(Number.isFinite(error.cost)&&error.cost>=0?{cost:error.cost}:{}),...(meteredUsage(error.usage)?{usage:meteredUsage(error.usage)}:{})});throw error;}
  }
  const implementation = {
    listDocuments: options => store.listDocuments({...options,metadataOnly:true}),
    getDocument: (id,options) => options?.metadataOnly?metadata(store.getDocument(id)):store.getDocument(id),
    searchDocument:(id,query)=>store.searchDocument(id,query),
    updateDocument:(id,input)=>store.updateDocument(id,input),
    updateProject:(id,input)=>store.updateProject(id,input),
    setPaperMetadata:(projectId,documentId,input)=>store.setPaperMetadata(projectId,documentId,input),
    taskGroups:id=>taskGroups(store.getTask(id)),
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
    listTasks: projectId => store.listTasks(projectId).map(({sources,...task})=>({...task,items:task.items.map(({outputs,...item})=>({...item,outputs:[]}))})),
    getTask: id => store.getTask(id),
    previewTask(projectId, documentIds,options={}) {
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
      if(options.groupingRules && JSON.stringify(options.groupingRules)!==JSON.stringify(project.groupingRules))throw problem('输入参数无效，请检查后重试。');
      return { documentCount: documents.length, documentIds:documents.map(d=>d.id),requests, characters, missingText, estimatedCost, baseUrl: settings.baseUrl, model: settings.model,groupingRules:project.groupingRules,scopeMode:options.scopeMode ?? 'project',filter:options.filter ?? {} };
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
    refreshTask(id,input={}) {
      const old=store.getTask(id);
      if(input.expectedProjectRevision!==undefined && store.getProject(old.projectId).revision!==input.expectedProjectRevision)throw problem('项目范围已改变，请重新预览刷新范围后再确认。');
      if(old.mode==='model'){if(input.consent!==true)throw problem('请明确确认本次发送后再开始模型任务。');credential(old.settings);}
      const next=store.refreshTask(id,input);dispatch(queueEngine.start(next.id));return next;
    },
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
      const {result} = await meteredRequest('selection',{},()=>provider.explainSelection(settings, { text, purpose }, { apiKey: credential(settings) }));
      return { text: result.text, cost: result.cost };
    },
    listAnswers:documentId=>store.listAnswers(documentId),
    async askEvidence(documentId,input) {
      if(input.consent!==true)throw problem('请明确确认本次发送后再开始模型任务。');
      const document=store.getDocument(documentId), all=buildSources(document).flat();
      let sources=[];
      if(input.text?.trim()) {
        if(!input.page)throw problem('输入参数无效，请检查后重试。');
        const normalize=s=>s.replace(/\s+/g,' ').trim();
        const page=document.pages.find(p=>p.page===input.page);
        if(!page || !normalize(page.text).includes(normalize(input.text)))throw problem('来源无法核对，草稿未生成。');
        // A selection is its own original excerpt; do not send surrounding page text.
        const pattern=normalize(input.text).split(' ').map(word=>word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('\\s+');
        const match=new RegExp(pattern,'u').exec(page.text);if(!match)throw problem('来源无法核对，草稿未生成。');
        const start=match.index,end=start+match[0].length;
        sources=all.filter(s=>s.page===input.page).flatMap(source=>{const offset=Number(/:c(\d+)$/.exec(source.id)[1])*4000,left=Math.max(start,offset),right=Math.min(end,offset+source.text.length);return right>left?[{...source,text:page.text.slice(left,right),excerpt:true}]:[];});
        if(sources.length===1)sources[0].text=input.text;
      } else {
        const words=input.question.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
        const scored=all.map((s,index)=>({s,index,score:words.reduce((n,w)=>n+(s.text.toLowerCase().includes(w)?1:0),0)})).sort((a,b)=>b.score-a.score||a.index-b.index);
        let length=0;for(const {s} of scored){if(length+s.text.length>12000)continue;sources.push(s);length+=s.text.length;}
      }
      if(!sources.length)throw problem('没有可核对的原始片段。');
      const settings=defaultProvider.validateSettings(store.getSettings()),sourceIds=sources.map(s=>s.id);
      const {id,result}=await meteredRequest('evidence-answer',{documentId,revision:document.revision,sourceIds},()=>provider.answerEvidence(settings,{question:input.question,purpose:input.purpose,sources},{apiKey:credential(settings)}));
      const allowed=new Set(sourceIds);
      if(store.getDocument(documentId).revision!==document.revision || typeof result.answer!=='string' || typeof result.background!=='string' || !Array.isArray(result.sourceIds) || result.sourceIds.some(s=>!allowed.has(s)) || new Set(result.sourceIds).size!==result.sourceIds.length || !result.sourceIds.length && !/^证据不足[：:]/u.test(result.answer) || !Number.isFinite(result.cost) || result.cost<0){store.saveRequest(id,{kind:'evidence-answer',status:'rejected',sourceIds,cost:result.cost,usage:meteredUsage(result.usage)});throw problem('来源无法核对，草稿未生成。');}
      const answer={question:input.question,answer:result.answer,background:result.background,sourceIds:result.sourceIds,cost:result.cost,usage:meteredUsage(result.usage),sources,revision:document.revision,retrieved:sources.length,totalSources:all.length,excerpt:!!input.text};
      store.saveAnswer(documentId,answer);return answer;
    },
    async exportBackup() {
      const selection=await dialog.showOpenDialog(getWindow(),{title:'选择备份目标文件夹',properties:['openDirectory','createDirectory']});if(selection.canceled || !selection.filePaths[0])return {cancelled:true};
      const parent=path.resolve(selection.filePaths[0]),relative=path.relative(path.resolve(dataDir),parent);
      if(!relative || !relative.startsWith('..') && !path.isAbsolute(relative))throw problem('请选择数据目录以外的备份文件夹。');
      const fileName=`paper-backup-${new Date().toISOString().replace(/[:.]/g,'-')}-${randomUUID().slice(0,8)}`,target=path.join(parent,fileName);await fs.mkdir(target);await fs.mkdir(path.join(target,'documents'));
      store.backupTo(path.join(target,'research.db'));
      const snapshot=createStore(path.join(target,'research.db'));
      try{let offset=0;for(;;){const list=snapshot.listDocuments({offset,limit:200});for(const doc of list.items){if(!/^[a-f0-9]{64}$/.test(doc.sha256))throw problem('PDF 导入失败，请确认文件是可读取的原版 PDF。');await fs.copyFile(path.join(documentsDir,doc.sha256+'.pdf'),path.join(target,'documents',doc.sha256+'.pdf'));}offset+=list.items.length;if(offset>=list.total)break;}}finally{snapshot.close();}
      await fs.writeFile(path.join(target,'backup.json'),JSON.stringify({format:'paper-workbench-backup-v1',version,createdAt:new Date().toISOString(),credentials:false},null,2));return {cancelled:false,fileName};
    },
    async exportDiagnostics() {
      const result=await dialog.showSaveDialog(getWindow(),{title:'导出脱敏诊断',defaultPath:'paper-diagnostics.json',filters:[{name:'JSON',extensions:['json']}]});if(result.canceled || !result.filePath)return {cancelled:true};
      const tasks=store.listTasks().map(t=>({id:t.id,status:t.status,stale:t.stale,scopeChanged:t.scopeChanged,coverage:t.coverage,totalCost:t.totalCost,items:t.items.map(i=>({documentId:i.documentId,status:i.status,nextChunk:i.nextChunk,cost:i.cost}))}));
      const requests=store.listRequests().map(r=>({requestId:r.requestId ?? r.id,kind:r.kind,status:r.status,cost:r.cost,usage:r.usage,attempts:r.attempts}));
      const reviews=store.listTasks().flatMap(t=>store.listReviewRuns(t.id).map(r=>({id:r.id,taskId:r.taskId,status:r.status,totalCost:r.totalCost,hasUnknownBilling:r.hasUnknownBilling,steps:r.steps.map(s=>({id:s.id,kind:s.kind,status:s.status,cost:s.cost,usage:s.usage,attempts:s.attempts,attemptHistory:s.attemptHistory.map(a=>({requestId:a.requestId,status:a.status,cost:a.cost,usage:a.usage}))}))})));
      await fs.writeFile(result.filePath,JSON.stringify({version,platform:process.platform,architecture:process.arch,node:process.versions.node,electron:process.versions.electron,hardware:{cpu:os.cpus()[0]?.model,memoryBytes:os.totalmem()},tasks,requests,reviews},null,2));return {cancelled:false,fileName:path.basename(result.filePath)};
    },
    async exportTask(id, format) {
      const task = store.getTask(id), documents = task.documentIds.map(documentId => store.getDocument(documentId));
      const drafts=store.listDrafts(id),latest=drafts.find(d=>d.kind==='manual') ?? drafts[0];
      const run=store.listReviewRuns(id)[0],sourceRecords={...(run?.snapshot.originalSources ?? {})};
      const partial=run && run.status!=='done'?run.steps.filter(s=>s.status==='done' && s.output).map(s=>`### ${s.kind} / ${s.id}\n\n`+s.output.paragraphs.map(p=>`${p.text}\n\n来源：[${p.sourceIds.join(', ')}]`).join('\n\n')).join('\n\n'):'';
      const additionalSourceIds=run?.steps.flatMap(s=>s.output?.paragraphs.flatMap(p=>p.sourceIds) ?? []) ?? [];
      const refs=[...new Set([...additionalSourceIds,...task.items.flatMap(i=>i.result?.cells.flatMap(c=>[...(c.sourceIds ?? []),...(c.facts ?? []).flatMap(f=>f.sourceIds ?? [])]) ?? [])])];
      for(const ref of refs){const match=/^ev:(.+):r(\d+)$/.exec(ref);if(!match)continue;try{const current=store.getEvidence(match[1]),frozen=current.revision===Number(match[2])?current:current.history.find(e=>e.revision===Number(match[2]));if(frozen)sourceRecords[ref]=frozen;}catch{}}
      const content = format === 'markdown' ? exportMarkdown(task, documents, latest?.text || '',{sourceRecords,partialReview:partial,additionalSourceIds,draftKind:latest?.kind}) : exportBibtex(documents);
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
    listReviewRuns:taskId=>{const task=store.getTask(taskId);return store.listReviewRuns(taskId).map(run=>reviewSummary(run,task));},
    resumeReview:(id,options)=>reviewWorkflow.resume(id,options),
    pauseReview:id=>{reviewWorkflow.pause(id);},
    cancelReview:id=>{reviewWorkflow.cancel(id);},
    generateDraft:(taskId,consent,budgetUsd)=>reviewWorkflow.generate(taskId,consent,budgetUsd),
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
