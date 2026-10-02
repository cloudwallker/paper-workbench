import { useEffect, useState } from 'react';
import { api } from '../bridge';
import type { GroupKey, Manifest, PaperDocument, PaperMetadata, Project, ScopeMode } from '../types';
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
  const [selected, setSelected] = useState(new Set(project.documentIds));
  const [items, setItems] = useState<PaperDocument[]>([]), [total, setTotal] = useState(0), [offset, setOffset] = useState(0);
  const [search, setSearch] = useState(''), [tag, setTag] = useState(''), [fullText, setFullText] = useState('');
  const [manifest, setManifest] = useState<Manifest | null>(null), [budget, setBudget] = useState('1'), [consent, setConsent] = useState(false), [busy, setBusy] = useState(false);
  const ids = [...selected], scopeMode: ScopeMode = incremental ? 'incremental' : ids.length === project.documentIds.length ? 'project' : 'subset';
  const filter = {search, tag, fullText}, previewKey = JSON.stringify([ids, filter, project.revision, project.groupingRules]);
  useEffect(() => { let active = true; api.listDocuments({ projectId: project.id, search, tag, fullText, offset, limit:40 }).then(r => { if (active) { setItems(r.items); setTotal(r.total); } }).catch(onError); return () => { active=false; }; }, [project.id,search,tag,fullText,offset]);
  useEffect(() => { let active = true; setManifest(null); setConsent(false); if (!ids.length) return; api.previewTask(project.id, ids, {scopeMode,filter,groupingRules:project.groupingRules}).then(m => { if (active) setManifest(m); }).catch(onError); return () => { active = false; }; }, [previewKey, project.id, scopeMode]);
  async function selectMatches() { setBusy(true); try { const matches:string[]=[]; for (let at=0;;) { const r=await api.listDocuments({projectId:project.id,...filter,offset:at,limit:200}); matches.push(...r.items.map(d=>d.id)); at+=r.items.length; if(at>=r.total || !r.items.length) break; } setSelected(old=>new Set([...old,...matches])); setIncremental(false); } catch(e) {onError(e);} finally {setBusy(false);} }
  return <Modal title="开始跨篇比较" onClose={onClose} wide><div className="form-stack">
    <p>{project.question}</p><div className="scope-box"><strong>本次范围：{ids.length} 篇论文</strong><p>运行后范围固定；分页不会改变范围，新增论文可在下次纳入。</p></div>
    <div className="filter-row"><input aria-label="比较标题筛选" placeholder="标题筛选" value={search} onChange={e=>{setSearch(e.target.value);setOffset(0);}}/><input aria-label="比较标签筛选" placeholder="标签筛选" value={tag} onChange={e=>{setTag(e.target.value);setOffset(0);}}/><input aria-label="比较全文筛选" placeholder="全文关键词" value={fullText} onChange={e=>{setFullText(e.target.value);setOffset(0);}}/></div>
    <div className="selection-tools"><span>已选择 {ids.length} 篇；选择跨分页保留</span><button className="text-button" onClick={()=>{setSelected(old=>new Set([...old,...items.map(d=>d.id)]));setIncremental(false);}}>选择本页全部</button><button className="text-button" disabled={busy} onClick={selectMatches}>选择全部筛选结果</button><button className="text-button" onClick={()=>{setSelected(new Set());setIncremental(false);}}>清空比较选择</button></div>
    <div className="choose-list">{items.map(d=><label className="choose-row" key={d.id}><input type="checkbox" data-document-id={d.id} checked={selected.has(d.id)} onChange={e=>{setSelected(old=>{const next=new Set(old);if(e.target.checked)next.add(d.id);else next.delete(d.id);return next;});setIncremental(false);}}/><span>{d.title}</span><small>{(d.tags || []).join(' · ')}</small></label>)}</div><Pagination total={total} offset={offset} onChange={setOffset}/>
    <div className="snapshot-summary"><strong>快照预览</strong><p>范围：{scopeMode==='project'?'项目全部':scopeMode==='incremental'?'新增论文':'任意子集'}；已选论文包括之前分页和筛选中保留的选择。</p><p>当前筛选记录：标题「{search || '不限'}」· 标签「{tag || '不限'}」· 全文「{fullText || '不限'}」</p><p>分组规则：{(project.groupingRules?.by || []).map(key=>groupLabels[key]).join(' / ') || '未设置'}；项目第 {project.revision || 1} 版。提交后固定这些规则与逐篇标注。</p></div>
    {!!incrementalIds.length && <label className="check-label"><input type="checkbox" checked={incremental} onChange={e => {setIncremental(e.target.checked);setSelected(new Set(e.target.checked?incrementalIds:project.documentIds));}}/>仅处理上次任务之后新增的 {incrementalIds.length} 篇</label>}
    <label>整理方式<select value={mode} onChange={e => setMode(e.target.value as 'evidence' | 'model')}><option value="evidence">已保存证据 · 本地整理</option><option value="model">模型逐篇提取 · 发送论文文本</option></select></label>
    {mode === 'evidence' ? <p className="notice">只整理已由用户确认的证据卡；没有证据的字段显示“证据不足”，无需密钥。</p> : <>
      <div className="notice"><strong>{manifest?.model || '尚未配置模型'}</strong><p>发送至 {manifest?.baseUrl}。选定论文的全部已解析文本分为 {manifest?.requests ?? '…'} 次请求，约 {manifest?.characters ?? '…'} 字符；缺文本 {manifest?.missingText ?? '…'} 篇。</p><p>估计费用 ${manifest?.estimatedCost.toFixed(4) ?? '…'}，根据你设置的 token 单价估算；不是账单保证。</p></div>
      <label>任务预算（USD）<input type="number" min="0.001" step="0.1" value={budget} onChange={e => setBudget(e.target.value)}/></label>
      <label className="check-label"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)}/>我确认向以上模型发送本次范围的论文文本</label>
    </>}
    <button className="primary" disabled={busy || !ids.length || !manifest || (mode === 'model' && (!consent || !manifest?.model))} onClick={async () => { setBusy(true); try { const task = await api.createTask({ projectId: project.id, documentIds: ids, mode, budgetUsd: Number(budget), consent, scopeMode, filter }); onCreated(task.id); } catch (e) { onError(e); } finally { setBusy(false); } }}>{busy ? '创建中…' : '创建比较任务'}</button>
  </div></Modal>;
}

export const groupLabels: Record<GroupKey,string> = {topic:'主题',dataset:'数据集',metric:'指标口径',condition:'实验条件'};

export function EditProjectDialog({project,onClose,onSaved,onError}:{project:Project;onClose:()=>void;onSaved:()=>void;onError:(e:unknown)=>void}) {
  const [name,setName]=useState(project.name),[question,setQuestion]=useState(project.question),[by,setBy]=useState<GroupKey[]>(project.groupingRules?.by || []),[busy,setBusy]=useState(false);
  return <Modal title="编辑项目与分组规则" onClose={onClose}><form className="form-stack" onSubmit={async e=>{e.preventDefault();setBusy(true);try{await api.updateProject(project.id,{name,question,groupingRules:{by}});onSaved();}catch(error){onError(error);}finally{setBusy(false);}}}><label>项目名称<input required aria-label="项目名称" value={name} onChange={e=>setName(e.target.value)}/></label><label>研究问题<textarea required aria-label="研究问题" value={question} onChange={e=>setQuestion(e.target.value)}/></label><p className="hint">依照所选字段的组合形成实际比较组。缺少条件、条件不同和同条件冲突会保留在结果中。</p>{(Object.keys(groupLabels) as GroupKey[]).map(key=><label className="check-label" key={key}><input type="checkbox" checked={by.includes(key)} onChange={e=>setBy(old=>e.target.checked?[...old,key]:old.filter(k=>k!==key))}/>{groupLabels[key]}</label>)}<button className="primary" disabled={busy || !by.length}>保存项目规则</button></form></Modal>;
}

export function PaperMetadataDialog({project,paper,onClose,onSaved,onError}:{project:Project;paper:PaperDocument;onClose:()=>void;onSaved:()=>void;onError:(e:unknown)=>void}) {
  const [metadata,setMetadata]=useState<PaperMetadata>(project.paperMetadata?.[paper.id] || {topic:'',dataset:'',metric:'',condition:''}),[busy,setBusy]=useState(false);
  return <Modal title={`标注分组条件 · ${paper.title}`} onClose={onClose}><form className="form-stack" onSubmit={async e=>{e.preventDefault();setBusy(true);try{await api.setPaperMetadata(project.id,paper.id,metadata);onSaved();}catch(error){onError(error);}finally{setBusy(false);}}}><p className="hint">这些标注只属于当前研究项目，不替代证据中的原文和事实。</p>{(Object.keys(groupLabels) as GroupKey[]).map(key=><label key={key}>{groupLabels[key]}<input aria-label={`论文${groupLabels[key]}`} value={metadata[key]} onChange={e=>setMetadata(old=>({...old,[key]:e.target.value}))} placeholder="留空表示尚未标注"/></label>)}<button className="primary" disabled={busy}>保存论文分组条件</button></form></Modal>;
}

export function DocumentInfoDialog({paper,onClose,onSaved,onError}:{paper:PaperDocument;onClose:()=>void;onSaved:(paper:PaperDocument)=>void;onError:(e:unknown)=>void}) {
  const [title,setTitle]=useState(paper.title),[tags,setTags]=useState((paper.tags || []).join(',')),[busy,setBusy]=useState(false);
  return <Modal title="编辑文献信息" onClose={onClose}><form className="form-stack" onSubmit={async e=>{e.preventDefault();setBusy(true);try{onSaved(await api.updateDocument(paper.id,{title,tags:[...new Set(tags.split(/[,，\n]/).map(t=>t.trim()).filter(Boolean))]}));}catch(error){onError(error);}finally{setBusy(false);}}}><label>文献标题<input aria-label="文献标题" required value={title} onChange={e=>setTitle(e.target.value)}/></label><label>文献标签<input aria-label="文献标签" value={tags} onChange={e=>setTags(e.target.value)} placeholder="逗号分隔，例如：已复核,检索"/></label><button className="primary" disabled={busy}>保存文献信息</button></form></Modal>;
}
