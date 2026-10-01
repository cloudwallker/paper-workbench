import path from 'node:path';

export const METHODS = Object.freeze(['listDocuments', 'getDocument', 'importPdfs', 'readPdf', 'savePages', 'parseFailed', 'setReadPage', 'listProjects', 'createProject', 'addToProject', 'removeFromProject', 'listEvidence', 'getEvidence', 'saveEvidence', 'deleteEvidence', 'listTasks', 'getTask', 'previewTask', 'createTask', 'pauseTask', 'resumeTask', 'cancelTask', 'getSettings', 'saveSettings', 'explain', 'exportTask', 'listDrafts', 'saveDraft', 'generateDraft', 'appInfo']);
export const IPC_PREFIX = 'paper:';
const invalid = () => new Error('输入参数无效，请检查后重试。');
function shape(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw invalid();
  return value;
}
function string(value, max = 200000, empty = false) {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim()) || value.includes('\0')) throw invalid();
}
function id(value) { string(value, 200); if (!/^[A-Za-z0-9_-]+$/.test(value)) throw invalid(); }
function ids(value) { if (!Array.isArray(value)) throw invalid(); value.forEach(id); if (new Set(value).size !== value.length) throw invalid(); }
function integer(value, min, max = Number.MAX_SAFE_INTEGER) { if (!Number.isSafeInteger(value) || value < min || value > max) throw invalid(); }
function budget(value, optional = false) { if (optional && value === undefined) return; if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw invalid(); }
function boolean(value) { if (typeof value !== 'boolean') throw invalid(); }
function optional(value, fn) { if (value !== undefined) fn(value); }
function options(value) {
  if (value === undefined) return;
  shape(value, ['projectId', 'search', 'offset', 'limit']);
  optional(value.projectId, id); optional(value.search, v => string(v, 2000, true));
  optional(value.offset, v => integer(v, 0)); optional(value.limit, v => integer(v, 1, 200));
}
function settings(value) {
  shape(value, ['baseUrl', 'model', 'inputPrice', 'outputPrice', 'apiKey', 'clearKey', 'hasKey', 'encryptionAvailable']);
  string(value.baseUrl, 2000); string(value.model, 200); optional(value.apiKey, v => string(v, 4096, true)); optional(value.clearKey, boolean);
  for (const key of ['inputPrice', 'outputPrice']) if (value[key] !== undefined && (typeof value[key] !== 'number' || !Number.isFinite(value[key]) || value[key] < 0)) throw invalid();
}

export function validateCall(method, args) {
  if (!METHODS.includes(method) || !Array.isArray(args)) throw invalid();
  const count = (min, max = min) => { if (args.length < min || args.length > max) throw invalid(); };
  switch (method) {
    case 'importPdfs': case 'listProjects': case 'getSettings': case 'appInfo': count(0); break;
    case 'listDocuments': count(0, 1); options(args[0]); break;
    case 'listTasks': count(0, 1); optional(args[0], id); break;
    case 'getDocument': case 'readPdf': case 'parseFailed': case 'listEvidence': case 'getEvidence': case 'deleteEvidence': case 'getTask': case 'pauseTask': case 'cancelTask': case 'listDrafts': count(1); id(args[0]); break;
    case 'setReadPage': count(2); id(args[0]); integer(args[1], 1); break;
    case 'savePages':
      count(3); id(args[0]); integer(args[2], 1);
      if (!Array.isArray(args[1]) || args[1].length !== args[2]) throw invalid();
      for (const page of args[1]) { shape(page, ['page', 'text']); integer(page.page, 1, args[2]); string(page.text, 4000000, true); }
      if (new Set(args[1].map(p => p.page)).size !== args[1].length) throw invalid(); break;
    case 'createProject': count(1); shape(args[0], ['name', 'question']); string(args[0].name, 200); string(args[0].question, 4000); break;
    case 'addToProject': count(2); id(args[0]); ids(args[1]); break;
    case 'removeFromProject': count(2); id(args[0]); id(args[1]); break;
    case 'saveEvidence': {
      count(1); const input = shape(args[0], ['id', 'documentId', 'page', 'rect', 'text', 'field', 'value', 'condition', 'explanation', 'confirmed']);
      optional(input.id, id); id(input.documentId); integer(input.page, 1); string(input.text, 100000); string(input.value, 20000);
      if (!['question', 'method', 'dataset', 'result', 'limitation'].includes(input.field)) throw invalid();
      optional(input.condition, v => string(v, 5000, true)); optional(input.explanation, v => string(v, 20000, true)); optional(input.confirmed, boolean);
      if (input.rect != null && (!Array.isArray(input.rect) || input.rect.length !== 4 || input.rect.some(n => typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1) || input.rect[2] < input.rect[0] || input.rect[3] < input.rect[1])) throw invalid();
      break;
    }
    case 'previewTask': count(1, 2); id(args[0]); optional(args[1], ids); break;
    case 'createTask': {
      count(1); const input = shape(args[0], ['projectId', 'documentIds', 'mode', 'budgetUsd', 'consent']); id(input.projectId); optional(input.documentIds, ids);
      if (!['evidence', 'model'].includes(input.mode)) throw invalid(); optional(input.budgetUsd, v => budget(v)); optional(input.consent, boolean); break;
    }
    case 'resumeTask':
      count(1, 2); id(args[0]); if (args[1] !== undefined) { shape(args[1], ['retryUnknown', 'retryFailed', 'budgetUsd']); optional(args[1].retryUnknown, boolean); optional(args[1].retryFailed, boolean); optional(args[1].budgetUsd, v => budget(v)); } break;
    case 'saveSettings': count(1); settings(args[0]); break;
    case 'explain': count(2); string(args[0], 100000); if (!['translate', 'explain'].includes(args[1])) throw invalid(); break;
    case 'exportTask': count(2); id(args[0]); if (!['markdown', 'bibtex'].includes(args[1])) throw invalid(); break;
    case 'saveDraft': count(2); id(args[0]); string(args[1]); break;
    case 'generateDraft': count(3); id(args[0]); boolean(args[1]); budget(args[2]); break;
    default: throw invalid();
  }
  return args;
}

export function isAppUrl(value) {
  try { const url = new URL(value); return url.protocol === 'paper:' && url.host === 'app' && !url.username && !url.password; }
  catch { return false; }
}
export function validateSender(event, window) {
  if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || !isAppUrl(event.senderFrame?.url)) throw new Error('此请求不是来自应用主窗口。');
}
export function resolveStaticPath(value, root) {
  if (!isAppUrl(value)) throw invalid();
  const url = new URL(value);
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { throw invalid(); }
  if (/[\\:\0]/.test(pathname) || pathname.split('/').some(p => p === '..' || p === '.')) throw invalid();
  const filename = path.resolve(root, `.${pathname === '/' ? '/index.html' : pathname}`);
  const relative = path.relative(root, filename);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw invalid();
  return filename;
}

/** Never echo filesystem/provider exception text or credential fragments. */
export function publicError(error) {
  const known = new Set(['输入参数无效，请检查后重试。', '此请求不是来自应用主窗口。', '请明确确认本次发送后再开始模型任务。', '请先保存模型 API 密钥。', '系统凭据加密不可用或失败；密钥未以明文保存。', '材料已修订，请创建新任务复核；历史结果仍保留。', '预算不足以预留下一次请求的估计费用，请提高预算后继续。', '本次模型调用结果未知，请核查费用后再明确重试。', '任务尚未完整完成，请先处理未完成项再生成草稿。', '此任务正在生成草稿，请等待当前调用结束。', '来源无法核对，草稿未生成。', 'PDF 导入失败，请确认文件是可读取的原版 PDF。', '此证据已删除，请新建证据卡；历史版本仍可查看。']);
  known.add('草稿生成失败，已核实的本次费用已记录；重试可能再次收费。');
  return new Error(known.has(error?.message) ? error.message : '操作失败，请检查输入、配置或任务状态后重试。');
}
