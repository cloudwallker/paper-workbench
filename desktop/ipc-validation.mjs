import path from 'node:path';

export const METHODS = Object.freeze(['listDocuments', 'getDocument', 'importPdfs', 'readPdf', 'savePages', 'parseFailed', 'setReadPage', 'listProjects', 'createProject', 'addToProject', 'removeFromProject', 'listEvidence', 'getEvidence', 'saveEvidence', 'deleteEvidence', 'listTasks', 'getTask', 'previewTask', 'createTask', 'pauseTask', 'resumeTask', 'cancelTask', 'getSettings', 'saveSettings', 'explain', 'exportTask', 'listDrafts', 'saveDraft', 'generateDraft', 'appInfo','searchDocument','updateDocument','updateProject','setPaperMetadata','taskGroups','refreshTask','askEvidence','listAnswers','listReviewRuns','resumeReview','pauseReview','cancelReview','exportBackup','exportDiagnostics']);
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
  shape(value, ['projectId', 'search', 'offset', 'limit','tag','fullText','hasConfirmedEvidence','includeEvidenceCounts']);
  optional(value.hasConfirmedEvidence, boolean);
  optional(value.includeEvidenceCounts, boolean);
  optional(value.projectId, id); optional(value.search, v => string(v, 2000, true));
  optional(value.tag,v=>string(v,100,true));optional(value.fullText,v=>{if(typeof v==='string')string(v,2000,true);else boolean(v);});
  optional(value.offset, v => integer(v, 0)); optional(value.limit, v => integer(v, 1, 200));
}
function settings(value) {
  shape(value, ['baseUrl', 'model', 'inputPrice', 'outputPrice', 'apiKey', 'clearKey', 'hasKey', 'encryptionAvailable']);
  string(value.baseUrl, 2000); string(value.model, 200); optional(value.apiKey, v => string(v, 4096, true)); optional(value.clearKey, boolean);
  for (const key of ['inputPrice', 'outputPrice']) if (value[key] !== undefined && (typeof value[key] !== 'number' || !Number.isFinite(value[key]) || value[key] < 0)) throw invalid();
}
function rules(value){shape(value,['by']);if(!Array.isArray(value.by)||!value.by.length||new Set(value.by).size!==value.by.length||value.by.some(k=>!['topic','dataset','metric','condition'].includes(k)))throw invalid();}
function scope(value){optional(value.scopeMode,v=>{if(!['project','subset','incremental'].includes(v))throw invalid();});optional(value.filter,v=>{shape(v,['search','tag','fullText']);optional(v.search,s=>string(s,2000,true));optional(v.tag,s=>string(s,100,true));optional(v.fullText,s=>{if(typeof s==='string')string(s,2000,true);else boolean(s);});});optional(value.groupingRules,rules);}

export function validateCall(method, args) {
  if (!METHODS.includes(method) || !Array.isArray(args)) throw invalid();
  const count = (min, max = min) => { if (args.length < min || args.length > max) throw invalid(); };
  switch (method) {
    case 'importPdfs': case 'listProjects': case 'getSettings': case 'appInfo': case 'exportBackup': case 'exportDiagnostics': count(0); break;
    case 'listDocuments': count(0, 1); options(args[0]); break;
    case 'listTasks': count(0, 1); optional(args[0], id); break;
    case 'getDocument':count(1,2);id(args[0]);if(args[1]!==undefined){shape(args[1],['metadataOnly']);optional(args[1].metadataOnly,boolean);}break;
    case 'readPdf': case 'parseFailed': case 'listEvidence': case 'getEvidence': case 'deleteEvidence': case 'getTask': case 'pauseTask': case 'cancelTask': case 'listDrafts':case 'taskGroups':case 'listAnswers':case 'listReviewRuns':case 'pauseReview':case 'cancelReview': count(1); id(args[0]); break;
    case 'searchDocument':count(2);id(args[0]);string(args[1],2000);break;
    case 'updateDocument':count(2);id(args[0]);shape(args[1],['title','tags']);optional(args[1].title,v=>string(v,1000));optional(args[1].tags,v=>{if(!Array.isArray(v))throw invalid();v.forEach(s=>string(s,100));});break;
    case 'updateProject':count(2);id(args[0]);shape(args[1],['name','question','groupingRules']);optional(args[1].name,v=>string(v,200));optional(args[1].question,v=>string(v,4000));optional(args[1].groupingRules,rules);break;
    case 'setPaperMetadata':count(3);id(args[0]);id(args[1]);shape(args[2],['topic','dataset','metric','condition']);Object.values(args[2]).forEach(v=>string(v,2000,true));break;
    case 'setReadPage': count(2); id(args[0]); integer(args[1], 1); break;
    case 'savePages':
      count(3); id(args[0]); integer(args[2], 1);
      if (!Array.isArray(args[1]) || args[1].length !== args[2]) throw invalid();
      for (const page of args[1]) { shape(page, ['page', 'text','label']); integer(page.page, 1, args[2]); string(page.text, 4000000, true);optional(page.label,v=>string(v,200,true)); }
      if (new Set(args[1].map(p => p.page)).size !== args[1].length) throw invalid(); break;
    case 'createProject': count(1); shape(args[0], ['name', 'question']); string(args[0].name, 200); string(args[0].question, 4000); break;
    case 'addToProject': count(2); id(args[0]); ids(args[1]); break;
    case 'removeFromProject': count(2); id(args[0]); id(args[1]); break;
    case 'saveEvidence': {
      count(1); const input = shape(args[0], ['id', 'documentId', 'page', 'rect', 'text', 'field', 'value', 'condition', 'explanation', 'confirmed','unit','metric','topic','crop','pageLabel','parseVersion']);
      optional(input.id, id); id(input.documentId); integer(input.page, 1); string(input.text, 100000); string(input.value, 20000);
      if (!['question', 'method', 'dataset', 'result', 'limitation'].includes(input.field)) throw invalid();
      optional(input.condition, v => string(v, 5000, true)); optional(input.explanation, v => string(v, 20000, true)); optional(input.confirmed, boolean);
      for(const k of ['unit','metric','topic','pageLabel','parseVersion'])optional(input[k],v=>string(v,2000,true));
      optional(input.crop,v=>{string(v,6_000_000,true);if(v && (!/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(v)||!Buffer.from(v.split(',')[1],'base64').subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))))throw invalid();});
      if (input.rect != null && (!Array.isArray(input.rect) || input.rect.length !== 4 || input.rect.some(n => typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1) || input.rect[2] < input.rect[0] || input.rect[3] < input.rect[1])) throw invalid();
      break;
    }
    case 'previewTask': count(1, 3); id(args[0]); optional(args[1], ids);if(args[2]!==undefined){shape(args[2],['scopeMode','filter','groupingRules']);scope(args[2]);}break;
    case 'createTask': {
      count(1); const input = shape(args[0], ['projectId', 'documentIds', 'mode', 'budgetUsd', 'consent','scopeMode','filter']); id(input.projectId); optional(input.documentIds, ids);scope(input);
      if (!['evidence', 'model'].includes(input.mode)) throw invalid(); optional(input.budgetUsd, v => budget(v)); optional(input.consent, boolean); break;
    }
    case 'resumeTask':
      count(1, 2); id(args[0]); if (args[1] !== undefined) { shape(args[1], ['retryUnknown', 'retryFailed', 'budgetUsd']); optional(args[1].retryUnknown, boolean); optional(args[1].retryFailed, boolean); optional(args[1].budgetUsd, v => budget(v)); } break;
    case 'refreshTask':count(1,2);id(args[0]);if(args[1]!==undefined){shape(args[1],['consent','budgetUsd','expectedProjectRevision']);optional(args[1].consent,boolean);optional(args[1].budgetUsd,v=>budget(v));optional(args[1].expectedProjectRevision,v=>integer(v,1));}break;
    case 'resumeReview':count(1,2);id(args[0]);if(args[1]!==undefined){shape(args[1],['retryUnknown','budgetUsd']);optional(args[1].retryUnknown,boolean);optional(args[1].budgetUsd,v=>budget(v));}break;
    case 'askEvidence':count(2);id(args[0]);shape(args[1],['question','text','page','purpose','consent']);string(args[1].question,4000);optional(args[1].text,v=>string(v,100000,true));optional(args[1].page,v=>integer(v,1));optional(args[1].purpose,v=>{if(!['answer','symbol'].includes(v))throw invalid();});boolean(args[1].consent);break;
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
  const reviewMessages={REVIEW_STALE:'材料或项目规则已修订，旧综述结果未提交；已核实费用保留，请刷新比较快照。',REVIEW_BUDGET:'预算不足以预留下一次请求的估计费用，请提高预算后继续。',REVIEW_UNKNOWN:'本次模型调用结果和费用未知，请核查费用后明确重试；可能重复收费。',REVIEW_FAILED:'草稿生成失败，已核实费用已记录；请检查配置后从检查点继续。',REVIEW_PAUSED:'综述已暂停，已完成检查点和费用保留。',REVIEW_CANCELLED:'综述已取消；已发送请求可能仍产生费用，未发送步骤保留。',REVIEW_CAPACITY:'本层输入超过安全容量；完整材料与检查点保留，请调整分组后继续。',REVIEW_SOURCE:'来源无法核对，综述未生成；原始材料保留。',REVIEW_CREDENTIAL:'请检查模型凭据；本步尚未发送。'};
  if(reviewMessages[error?.code])return Object.assign(new Error(reviewMessages[error.code]),{code:error.code,runId:/^[A-Za-z0-9_-]+$/.test(error.runId ?? '')?error.runId:undefined,recoverable:true});
  const known = new Set(['输入参数无效，请检查后重试。', '此请求不是来自应用主窗口。', '请明确确认本次发送后再开始模型任务。', '请先保存模型 API 密钥。', '系统凭据加密不可用或失败；密钥未以明文保存。', '材料已修订，请创建新任务复核；历史结果仍保留。', '预算不足以预留下一次请求的估计费用，请提高预算后继续。', '本次模型调用结果未知，请核查费用后再明确重试。', '任务尚未完整完成，请先处理未完成项再生成草稿。', '此任务正在生成草稿，请等待当前调用结束。', '来源无法核对，草稿未生成。', 'PDF 导入失败，请确认文件是可读取的原版 PDF。', '此证据已删除，请新建证据卡；历史版本仍可查看。']);
  known.add('草稿生成失败，已核实的本次费用已记录；重试可能再次收费。');
  known.add('请选择数据目录以外的备份文件夹。');known.add('没有可核对的原始片段。');known.add('项目范围已改变，请重新预览刷新范围后再确认。');
  return new Error(known.has(error?.message) ? error.message : '操作失败，请检查输入、配置或任务状态后重试。');
}
