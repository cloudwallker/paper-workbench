import { useEffect, useState } from 'react';
import { api } from '../bridge';
import type { Manifest, PaperDocument, Project } from '../types';
import { Modal, Pagination } from './Ui';

export function NewProjectDialog({ onClose, onCreated, onError }: { onClose: () => void; onCreated: (project: Project) => void; onError: (e: unknown) => void }) {
  const [name, setName] = useState(''), [question, setQuestion] = useState(''), [busy, setBusy] = useState(false);
  return <Modal title="新建研究项目" onClose={onClose}><form className="form-stack" onSubmit={async e => { e.preventDefault(); setBusy(true); try { onCreated(await api.createProject({ name, question })); } catch (error) { onError(error); } finally { setBusy(false); } }}>
    <p className="hint">用一个研究问题组织论文，后续可以继续添加材料。</p>
    <label>项目名称<input aria-label="项目名称" required maxLength={200} value={name} onChange={e => setName(e.target.value)} placeholder="例如：RAG 检索成本"/></label>
    <label>研究问题<textarea aria-label="研究问题" required rows={3} value={question} onChange={e => setQuestion(e.target.value)} placeholder="希望从这些论文中回答什么？"/></label>
    <button className="primary" disabled={busy}>{busy ? '创建中…' : '创建项目'}</button>
  </form></Modal>;
}

export function AddPapersDialog({ project, onClose, onAdded, onError }: { project: Project; onClose: () => void; onAdded: () => void; onError: (e: unknown) => void }) {
  const [items, setItems] = useState<PaperDocument[]>([]), [total, setTotal] = useState(0), [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState(new Set<string>()), [search, setSearch] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => { let active = true; api.listDocuments({ search, offset, limit: 40 }).then(result => { if (active) { setItems(result.items); setTotal(result.total); } }).catch(onError); return () => { active = false; }; }, [search, offset]);
  function addIds(ids: string[]) { setSelected(old => new Set([...old, ...ids.filter(id => !project.documentIds.includes(id))])); }
  async function selectAll() {
    setBusy(true);
    try { const ids = []; let index = 0; for (;;) { const result = await api.listDocuments({ search, offset: index, limit: 200 }); ids.push(...result.items.map(d => d.id)); index += result.items.length; if (index >= result.total || !result.items.length) break; } addIds(ids); }
    catch (e) { onError(e); } finally { setBusy(false); }
  }
  return <Modal title={`向「${project.name}」添加论文`} onClose={onClose} wide>
    <input aria-label="搜索待添加论文" className="search-input" placeholder="按标题搜索文献库" value={search} onChange={e => { setSearch(e.target.value); setOffset(0); }}/>
    <div className="selection-tools"><span>已选择 {selected.size} 篇</span><button className="text-button" onClick={() => addIds(items.map(d => d.id))}>选择本页全部</button><button className="text-button" onClick={selectAll} disabled={busy}>选择全部匹配文献</button><button className="text-button" onClick={() => setSelected(new Set())}>清空选择</button></div>
    <div className="choose-list">{items.map(d => <label className="choose-row" key={d.id}><input type="checkbox" disabled={project.documentIds.includes(d.id)} checked={selected.has(d.id) || project.documentIds.includes(d.id)} onChange={e => setSelected(old => { const next = new Set(old); if (e.target.checked) next.add(d.id); else next.delete(d.id); return next; })}/><span>{d.title}</span><small>{project.documentIds.includes(d.id) ? '已在项目中' : `${d.pageCount || '待解析'} 页`}</small></label>)}</div>
    <Pagination total={total} offset={offset} onChange={setOffset}/><div className="modal-actions"><button className="primary" disabled={!selected.size || busy} onClick={async () => { setBusy(true); try { await api.addToProject(project.id, [...selected]); onAdded(); } catch (e) { onError(e); } finally { setBusy(false); } }}>加入项目</button></div>
  </Modal>;
}

export function CompareDialog({ project, incrementalIds, onClose, onCreated, onError }: { project: Project; incrementalIds: string[]; onClose: () => void; onCreated: (taskId: string) => void; onError: (e: unknown) => void }) {
  const [mode, setMode] = useState<'evidence' | 'model'>('evidence'), [incremental, setIncremental] = useState(false);
  const [manifest, setManifest] = useState<Manifest | null>(null), [budget, setBudget] = useState('1'), [consent, setConsent] = useState(false), [busy, setBusy] = useState(false);
  const ids = incremental ? incrementalIds : project.documentIds;
  useEffect(() => { let active = true; setManifest(null); api.previewTask(project.id, ids).then(m => { if (active) setManifest(m); }).catch(onError); return () => { active = false; }; }, [incremental, project.id]);
  return <Modal title="开始跨篇比较" onClose={onClose}><div className="form-stack">
    <p>{project.question}</p><div className="scope-box"><strong>本次范围：{ids.length} 篇论文</strong><p>运行后范围固定；分页不会改变范围，新增论文可在下次纳入。</p></div>
    {!!incrementalIds.length && <label className="check-label"><input type="checkbox" checked={incremental} onChange={e => setIncremental(e.target.checked)}/>仅处理上次任务之后新增的 {incrementalIds.length} 篇</label>}
    <label>整理方式<select value={mode} onChange={e => setMode(e.target.value as 'evidence' | 'model')}><option value="evidence">已保存证据 · 本地整理</option><option value="model">模型逐篇提取 · 发送论文文本</option></select></label>
    {mode === 'evidence' ? <p className="notice">只整理已由用户确认的证据卡；没有证据的字段显示“证据不足”，无需密钥。</p> : <>
      <div className="notice"><strong>{manifest?.model || '尚未配置模型'}</strong><p>发送至 {manifest?.baseUrl}。选定论文的全部已解析文本分为 {manifest?.requests ?? '…'} 次请求，约 {manifest?.characters ?? '…'} 字符；缺文本 {manifest?.missingText ?? '…'} 篇。</p><p>估计费用 ${manifest?.estimatedCost.toFixed(4) ?? '…'}，根据你设置的 token 单价估算；不是账单保证。</p></div>
      <label>任务预算（USD）<input type="number" min="0.001" step="0.1" value={budget} onChange={e => setBudget(e.target.value)}/></label>
      <label className="check-label"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)}/>我确认向以上模型发送本次范围的论文文本</label>
    </>}
    <button className="primary" disabled={busy || !ids.length || (mode === 'model' && (!consent || !manifest?.model))} onClick={async () => { setBusy(true); try { const task = await api.createTask({ projectId: project.id, documentIds: ids, mode, budgetUsd: Number(budget), consent }); onCreated(task.id); } catch (e) { onError(e); } finally { setBusy(false); } }}>{busy ? '创建中…' : '创建比较任务'}</button>
  </div></Modal>;
}
