import { useEffect, useRef, useState } from 'react';
import { api } from '../bridge';
import type { Draft, Job, PaperDocument, Project, ReviewRun, Settings, Task, TaskGroup } from '../types';
import { Modal, Pagination, fieldLabels, statusText } from './Ui';
import { groupLabels } from './ProjectDialogs';

const zeroRates = (settings:Settings|null|undefined) => !!settings && settings.inputPrice===0 && settings.outputPrice===0;
const zeroRateMessage = '输入与输出费率均为 0，供应商账单估算未知；按当前零费率记为 $0，不代表供应商免费。';

function affectedParagraphs(step:ReviewRun['steps'][number],scopeChanged:boolean){
  const paragraphs=step.output?.paragraphs ?? step.paragraphs ?? [];
  const indices=scopeChanged?paragraphs.map((_,index)=>index):step.affectedParagraphs ?? [];
  return [...new Set(indices)].filter(index=>Number.isInteger(index) && index>=0 && index<paragraphs.length).map(index=>({index,paragraph:paragraphs[index]}));
}

function ReservationNote({value,hasUnknown}:{value:number|null|undefined;hasUnknown:boolean}){
  if(!hasUnknown && (value===undefined || value===0))return null;
  const amount=typeof value==='number' && Number.isFinite(value) && value>=0 ? `预算预留 $${value.toFixed(6)}` : '预算预留无法核实';
  return <p className="notice warning">未核实调用的{amount}。预留用于约束后续请求，不是已核实账单；请核查供应商计费后再决定是否重试。</p>;
}

type Props = { task: Task; documents: Record<string, PaperDocument>; onSource: (id: string, job: Job) => void; onRefresh: () => void; onCreated: (taskId:string)=>void; onMessage: (text: string) => void; onError: (e: unknown) => void };
export default function TaskView({ task, documents, onSource, onRefresh, onCreated, onMessage, onError }: Props) {
  const [offset, setOffset] = useState(0), [drafts, setDrafts] = useState<Draft[]>([]), [text, setText] = useState('');
  const [modal, setModal] = useState<'resume' | 'draft' | 'refresh' | 'reviewResume' | null>(null), [retryUnknown, setRetryUnknown] = useState(false);
  const [budget, setBudget] = useState('1'), [consent, setConsent] = useState(false), [busy, setBusy] = useState(false), [group, setGroup] = useState(false);
  const [draftTarget, setDraftTarget] = useState<Settings | null>(null);
  const [groups,setGroups]=useState<TaskGroup[]>([]),[runs,setRuns]=useState<ReviewRun[]>([]),[resumeId,setResumeId]=useState(''),[parent,setParent]=useState<Task|null>(null);
  const [dirty,setDirty]=useState(false),dirtyRef=useRef(false),mounted=useRef(true);
  const [refreshPreview,setRefreshPreview]=useState<{project:Project;ids:string[]}|null>(null),[refreshLoading,setRefreshLoading]=useState(false),[refreshError,setRefreshError]=useState('');
  const refreshVersion=useRef(0),currentTaskId=useRef(task.id);
  currentTaskId.current=task.id;
  const editVersion=useRef(0);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>()=>{refreshVersion.current++;},[task.id]);
  useEffect(() => { setOffset(0); setText(''); dirtyRef.current=false;setDirty(false);let active = true; api.listDrafts(task.id).then(d => { if (active) { setDrafts(d); if(!dirtyRef.current)setText(d[0]?.text || ''); } }).catch(onError); return () => { active = false; }; }, [task.id]);
  useEffect(()=>{let active=true;api.taskGroups(task.id).then(value=>{if(active)setGroups(value);}).catch(onError);if(task.parentTaskId)api.getTask(task.parentTaskId).then(value=>{if(active)setParent(value);}).catch(onError);return()=>{active=false;};},[task.id,task.status,task.totalCost,task.stale]);
  async function loadRuns(){const value=await api.listReviewRuns(task.id);if(mounted.current)setRuns(value);}
  useEffect(()=>{let active=true;const load=()=>api.listReviewRuns(task.id).then(value=>{if(active)setRuns(value);}).catch(onError);void load();const timer=setInterval(()=>void load(),1500);return()=>{active=false;clearInterval(timer);};},[task.id]);
  async function receiveGenerated(d:Draft){const history=await api.listDrafts(task.id);if(!mounted.current)return;setDrafts(history);if(!dirtyRef.current){setText(d.text);setDirty(false);}onMessage(dirtyRef.current?'全局综述已保存为独立新版本；编辑区保留未保存的人工文字。':'全局综述已保存，请核对原始来源。');}
  async function run(fn: () => Promise<unknown>) { setBusy(true); try { await fn(); onRefresh(); } catch (e) { onError(e); } finally { setBusy(false); } }
  function closeRefresh(){refreshVersion.current++;setModal(null);setRefreshLoading(false);setRefreshPreview(null);setRefreshError('');}
  async function openRefresh(){
    const version=++refreshVersion.current,id=task.id;
    setModal('refresh');setRefreshPreview(null);setRefreshError('');setRefreshLoading(true);setConsent(false);setBudget(String(task.budgetUsd || 1));
    try{
      const project=(await api.listProjects()).find(p=>p.id===task.projectId);
      if(!mounted.current || version!==refreshVersion.current || currentTaskId.current!==id)return;
      if(!project)throw new Error('当前研究项目不存在，无法预览刷新范围。');
      const ids=['subset','incremental'].includes(task.scopeMode)?task.documentIds.filter(documentId=>project.documentIds.includes(documentId)):project.documentIds;
      setRefreshPreview({project,ids});
    }catch(error){if(mounted.current && version===refreshVersion.current && currentTaskId.current===id)setRefreshError(error instanceof Error?error.message:'刷新范围读取失败，请关闭后重新打开。');}
    finally{if(mounted.current && version===refreshVersion.current && currentTaskId.current===id)setRefreshLoading(false);}
  }
  const c = task.coverage;
  const items = group ? groups.flatMap(g=>g.documentIds.map(id=>task.items.find(j=>j.documentId===id)).filter((j):j is Job=>!!j)) : task.items;
  const activeRun=runs.find(r=>r.id===resumeId);
  const affected=(task.impacts || []).flatMap(i=>i.fields);
  const refreshAdded=refreshPreview?.ids.filter(id=>!task.documentIds.includes(id)) ?? [],refreshRemoved=task.documentIds.filter(id=>refreshPreview && !refreshPreview.ids.includes(id));
  const questionChanged=!!refreshPreview && refreshPreview.project.question!==task.question;
  const changedCells=parent?task.items.flatMap(job=>{const old=parent.items.find(j=>j.documentId===job.documentId);return fieldLabels.filter(f=>JSON.stringify(old?.result?.cells.find(c=>c.field===f.key))!==JSON.stringify(job.result?.cells.find(c=>c.field===f.key))).map(f=>({documentId:job.documentId,field:f.label,before:old?.result?.cells.find(c=>c.field===f.key)?.value || '无已支持事实',after:job.result?.cells.find(c=>c.field===f.key)?.value || '无已支持事实'}));}):[];
  return <section className="task-workspace">
    <div className="task-summary"><div><span className="eyebrow">比较任务 · {task.mode === 'model' ? '模型提取' : '本地证据'}</span><h2>{task.question}</h2><div className="task-meta"><span className={`pill ${task.status}`}>{statusText[task.status] || task.status}</span><strong>处理完成 {c.done} / {c.total}</strong><span>失败 {c.failed} · 结果未知 {c.unknown} · 未处理 {c.pending + c.running}</span><span>记录费用 ${task.totalCost.toFixed(4)}{task.mode === 'model' ? ` / 预算 $${task.budgetUsd}` : ''}</span></div></div><div className="button-row">
      {task.status === 'running' && <button className="secondary small" onClick={() => run(() => api.pauseTask(task.id))}>暂停</button>}
      {['paused','failed'].includes(task.status) && !task.stale && <button className="secondary small" onClick={() => { setBudget(String(task.budgetUsd || 1)); setRetryUnknown(false); setModal('resume'); }}>继续任务</button>}
      {['running','paused','pending'].includes(task.status) && <button className="text-button" onClick={() => run(() => api.cancelTask(task.id))}>取消任务</button>}
      <button className="secondary small" onClick={() => run(async () => { const result = await api.exportTask(task.id, 'markdown'); if (!result.cancelled) onMessage(`已导出 ${result.fileName}`); })}>导出 Markdown</button>
      <button className="secondary small" onClick={() => run(async () => { const result = await api.exportTask(task.id, 'bibtex'); if (!result.cancelled) onMessage(`已导出 ${result.fileName}；作者、年份与 DOI 请补全。`); })}>BibTeX</button>
      <button className="secondary small" disabled={busy || ['running','pending'].includes(task.status)} onClick={()=>void openRefresh()}>刷新比较快照</button>
    </div></div>
    <ReservationNote value={task.reservedEstimatedCostUsd} hasUnknown={c.unknown>0}/>
    {task.mode==='model' && zeroRates(task.settings) && <p className="notice warning">{zeroRateMessage}</p>}
    <div className="snapshot-summary"><strong>固定快照 · {task.documentIds.length} 篇 · 项目第 {task.projectRevision || 1} 版</strong><p>范围：{task.scopeMode==='subset'?'任意子集':task.scopeMode==='incremental'?'新增论文':'项目全部'}；筛选：标题「{task.filter?.search || '不限'}」· 标签「{task.filter?.tag || '不限'}」· 全文「{task.filter?.fullText || '不限'}」</p><p>分组：{(task.groupingRules?.by || []).map(k=>groupLabels[k]).join(' / ') || '未设置规则'}</p></div>
    {task.stale && <p className="notice warning">材料或证据已修订，这份历史结果待复核。查看下方影响后，可由你创建新快照；旧来源与人工稿保留。</p>}
    {task.scopeChanged && <p className="notice warning">项目范围或规则已变更。项目新增 {task.scopeDifference?.added.length || 0} 篇、移出 {task.scopeDifference?.removed.length || 0} 篇；本任务仍固定为 {c.total} 篇，不改变分母。新加入论文需另行选择建立比较。</p>}
    {!!task.impacts?.length && <section className="panel impact-panel"><h3>变更影响</h3><p className="hint">受影响字段：{[...new Set(affected)].map(key=>fieldLabels.find(f=>f.key===key)?.label || key).join('、') || '项目范围与规则'}。具体受影响段落的序号与摘要见下方综述运行记录。</p>{task.impacts.map((impact,index)=><article key={index}><strong>{impact.documentId?documents[impact.documentId]?.title || '论文来源':'项目范围'} · {({evidence:"证据修订",parse:"解析修订",membership:"论文成员变化",rules:"分组规则变化"} as Record<string,string>)[impact.kind] || "材料变化"}</strong><p>{impact.reason}</p><p className="hint">字段：{impact.fields.map(key=>fieldLabels.find(f=>f.key===key)?.label || key).join('、') || '范围'}；关联来源：{impact.sourceIds.length} 处。段落影响由冻结的原始引用对应，范围或规则变化时所有模型段落待复核。</p><details><summary>受影响原始来源</summary>{impact.sourceIds.map(id=>{const job=task.items.find(j=>j.documentId===impact.documentId || id.startsWith(`${j.documentId}:`));return <button className="source-link" key={id} disabled={!job} onClick={()=>job&&onSource(id,job)}>{id}</button>;})}</details></article>)}</section>}
    {parent && <section className="panel diff-panel"><h3>与上一快照的差异</h3><p>上一快照 {parent.documentIds.length} 篇 → 当前快照 {task.documentIds.length} 篇；新增 {task.documentIds.filter(id=>!parent.documentIds.includes(id)).length}，移出 {parent.documentIds.filter(id=>!task.documentIds.includes(id)).length}。</p><p className="hint">新结果保留旧任务及草稿；只请求受影响的模型字段，人工文字不会被自动替换。</p>{changedCells.length?changedCells.map((d,i)=><p key={i}><strong>{documents[d.documentId]?.title || d.documentId} · {d.field}</strong>：{d.before} → {d.after}</p>):<p className="hint">比较事实暂无变化；分组规则、来源版本或项目元数据可能已更新。</p>}</section>}
    <div className="coverage-grid">{fieldLabels.map(f => <div key={f.key}><span>{f.label}</span><strong>{c.fields[f.key]?.supported ?? 0}<small> / {c.total}</small></strong><p>未报告 {c.fields[f.key]?.notReported ?? 0} · 证据不足 {c.fields[f.key]?.insufficient ?? 0}</p><p>用户确认 {c.fields[f.key]?.confirmed ?? 0} · 待复核 {c.fields[f.key]?.needsReview ?? 0}</p></div>)}</div>
    <section className="comparison-groups" aria-label="规则分组与可比性">{groups.map(g=><article key={g.id}><strong>{g.label}</strong><span className={`pill ${g.comparable?'green':''}`}>{g.documentIds.length} 篇 · {g.comparable?'可按条件比较':'条件不足或不可直接比较'}</span>{g.notes.map((note,i)=><p key={i}>{note}</p>)}</article>)}</section>
    <div className="table-tools"><h3>证据矩阵</h3><label className="check-label"><input type="checkbox" checked={group} onChange={e => { setGroup(e.target.checked); setOffset(0); }}/>按冻结规则分组显示</label></div>
    <p className="hint">条件不同的指标不能直接排名。“未报告”仅指已处理文本；扫描 PDF 的空文本需要 OCR 或手工证据。</p>
    <div className="matrix-scroll"><table className="matrix"><thead><tr><th>论文 / 状态</th>{fieldLabels.map(f => <th key={f.key}>{f.label}</th>)}</tr></thead><tbody>{items.slice(offset, offset+40).map(job => <tr key={job.documentId}><th><span className="paper-title">{documents[job.documentId]?.title || '加载论文标题…'}</span>{group&&<p className="hint">{groups.find(g=>g.documentIds.includes(job.documentId))?.label}</p>}<small>{statusText[job.status] || job.status} · 第 {job.revision} 版</small>{job.error && <p className="job-error">{job.error}</p>}</th>{fieldLabels.map(f => {
      const cell = job.result?.cells.find(c => c.field === f.key);
      return <td key={f.key}>{cell?.status === 'supported' ? (cell.facts || [cell]).map((fact,index) => <div className="fact-entry" key={index}><p className="cell-value">{fact.value}</p>{fact.condition && <p className="condition">条件：{fact.condition}</p>}<details className="source-details"><summary>核对 {fact.sourceIds.length} 处来源</summary>{fact.sourceIds.map((id,i) => <button className="source-link" key={id} onClick={() => onSource(id,job)}>{id.startsWith('ev:') ? `证据卡 ${i+1}` : `PDF 第 ${/:p(\d+):/.exec(id)?.[1] || '?'} 页 · 片段 ${i+1}`}</button>)}</details></div>) : <span className="missing-cell">{!cell ? statusText[job.status] || job.status : cell.status === 'not_reported' ? '未报告' : '证据不足'}</span>}</td>;
    })}</tr>)}</tbody></table></div>
    <Pagination total={items.length} offset={offset} onChange={setOffset}/>
    <section className="panel draft-panel"><div className="section-heading"><div><span className="eyebrow">写作工作台</span><h3>综述草稿</h3></div><button className="secondary small" disabled={task.stale || !c.done || c.done !== c.total || busy || runs.some(r=>['running','pending'].includes(r.status))} onClick={async () => { try { setDraftTarget(task.settings || await api.getSettings()); setConsent(false); setBudget('1'); setModal('draft'); } catch(e) { onError(e); } }}>生成分组草稿</button></div>
      <p className="hint">按冻结规则与容量分块，再递归合并为全局综述。中间步骤、费用与原始来源持久保存，可暂停或恢复；模型生成稿与人工稿独立保留。</p>
      <textarea aria-label="综述草稿" className="draft-editor" rows={7} value={text} onChange={e => {setText(e.target.value);editVersion.current++;dirtyRef.current=true;setDirty(true);}} placeholder="在这里整理结论、冲突和仍缺失的证据…"/>
      {dirty&&<p className="hint">编辑区有未保存人工内容；新模型稿会进入历史版本，不覆盖这里。</p>}
      <div className="draft-footer"><select aria-label="草稿版本" value="" onChange={e => { const d = drafts.find(d => d.id === e.target.value); if (d) {setText(d.text);editVersion.current++;dirtyRef.current=false;setDirty(false);} }}><option value="">载入历史版本（{drafts.length}；会替换编辑区）</option>{drafts.map((d,i) => <option key={d.id} value={d.id}>第 {drafts.length-i} 版 · {d.kind==='manual'?'人工稿':'模型稿'} · {new Date(d.createdAt).toLocaleString('zh-CN')}</option>)}</select><button className="primary small" disabled={!text.trim() || busy} onClick={() => run(async () => { const version=editVersion.current;await api.saveDraft(task.id,text); setDrafts(await api.listDrafts(task.id));if(version===editVersion.current){dirtyRef.current=false;setDirty(false);}onMessage('人工草稿版本已保存，Markdown 导出优先采用已保存的人工稿。'); })}>保存草稿版本</button></div>
    </section>
    <section className="panel review-runs"><div className="section-heading"><h3>全局综述运行记录</h3><button className="text-button" onClick={()=>loadRuns().catch(onError)}>刷新综述状态</button></div>{!runs.length&&<p className="hint">生成后保留每一步检查点。预算不足、暂停、失败和结果未知均显示在这里。</p>}{runs.map(r=><article key={r.id}><div className="button-row"><strong>{statusText[r.status] || r.status} · {r.steps.filter(s=>s.status==='done').length} / {r.steps.length} 步</strong><span>记录费用 ${r.totalCost.toFixed(6)} / 预算 ${r.budgetUsd}</span>{r.status==='running'&&<button className="secondary small" onClick={async()=>{try{await api.pauseReview(r.id);await loadRuns();}catch(e){onError(e);}}}>暂停综述</button>}{['paused','failed','unknown','budget_exceeded','budget'].includes(r.status)&&!task.stale&&<button className="secondary small" disabled={busy} onClick={()=>{setResumeId(r.id);setRetryUnknown(false);setBudget(String(r.budgetUsd || 1));setModal('reviewResume');}}>继续综述</button>}{!['done','cancelled','obsolete'].includes(r.status)&&<button className="text-button danger-text" onClick={async()=>{try{await api.cancelReview(r.id);await loadRuns();}catch(e){onError(e);}}}>取消综述</button>}</div><ReservationNote value={r.reservedEstimatedCostUsd} hasUnknown={r.steps.some(step=>['unknown','sending'].includes(step.status))}/>{zeroRates(r.settings || task.settings)&&<p className="notice warning">{zeroRateMessage}</p>}{task.scopeChanged&&<p className="notice warning">项目范围或规则已改变，这次运行已生成的全部段落都需复核。</p>}<p className="hint">暂停或取消只阻止尚未发送的步骤；在途结果未知时须显式选择重试，可能重复计费。</p><details><summary>分组、层次与来源检查点</summary>{r.steps.map(s=><div className="review-step" key={s.id}><strong>{s.label || s.id} · 第 {s.level} 层</strong><p>{statusText[s.status] || s.status} · 尝试 {s.attempts} 次 · ${s.cost.toFixed(6)} · 原始来源 {s.sourceIds.length} 处</p>{s.error&&<p className="job-error">{s.error}</p>}{affectedParagraphs(s,task.scopeChanged).length>0&&<div aria-label="受影响综述段落"><p className="warning">待复核段落：{affectedParagraphs(s,task.scopeChanged).map(({index})=>`第 ${index+1} 段`).join("、")}</p>{affectedParagraphs(s,task.scopeChanged).map(({index,paragraph})=><p key={index}><strong>第 {index+1} 段：</strong>{paragraph.text.slice(0,180)}{paragraph.text.length>180?"…":""}</p>)}</div>}<small>{s.sourceIds.join(' · ')}</small></div>)}</details></article>)}</section>
    {modal === 'resume' && <Modal title="继续比较任务" onClose={() => setModal(null)}><div className="form-stack"><p>保留已完成的论文和分块检查点，只重试失败或未完成的项。</p>{!!c.unknown && <label className="check-label warning"><input type="checkbox" checked={retryUnknown} onChange={e => setRetryUnknown(e.target.checked)}/>重试 {c.unknown} 个结果未知项（服务商可能已收费，再次请求可能重复计费）</label>}{task.mode === 'model' && <label>调整预算（USD）<input type="number" min="0.001" step="0.1" value={budget} onChange={e => setBudget(e.target.value)}/></label>}<button className="primary" disabled={busy} onClick={() => run(async () => { await api.resumeTask(task.id,{ retryUnknown, retryFailed: true, ...(task.mode === 'model' ? {budgetUsd:Number(budget)} : {}) }); setModal(null); })}>从检查点继续</button></div></Modal>}
    {modal === 'draft' && <Modal title="生成分组综述草稿" onClose={() => setModal(null)}><div className="form-stack"><div className="notice"><strong>{draftTarget?.model || '尚未配置模型'}</strong><p>发送至 {draftTarget?.baseUrl}；任务快照 {c.total} 篇的支持字段、实验条件、原始来源标识与中间模型段落。</p></div>{zeroRates(draftTarget)&&<p className="notice warning">{zeroRateMessage}</p>}<p>先分组再多层合并为全局综述。运行配置被冻结；已有模型任务使用其冻结配置，本地证据任务使用当前设置。生成后编辑区保留未保存人工内容。</p><label>本次草稿预算（USD）<input type="number" min="0.001" step="0.1" value={budget} onChange={e => setBudget(e.target.value)}/></label><label className="check-label"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)}/>确认发送已核对字段与来源标识</label><button className="primary" disabled={!consent || busy || !draftTarget?.model || !(Number(budget)>0)} onClick={()=>{setModal(null);void run(async()=>{try{await receiveGenerated(await api.generateDraft(task.id,true,Number(budget)));}finally{await loadRuns();}});}}>发送并生成</button></div></Modal>}
    {modal==='refresh'&&<Modal title="刷新比较快照" onClose={closeRefresh}><div className="form-stack">
      {refreshLoading&&<p role="status">正在读取项目最新范围与研究问题…</p>}
      {refreshError&&<p className="notice warning" role="alert">{refreshError}</p>}
      {refreshPreview&&<>
        <div className="scope-box"><strong>本次范围：{refreshPreview.ids.length} 篇论文</strong><p>项目第 {refreshPreview.project.revision} 版；新增纳入 {refreshAdded.length} 篇，移出 {refreshRemoved.length} 篇。</p><p>{!['subset','incremental'].includes(task.scopeMode)?'本任务为全项目范围，按当前完整项目纳入新增论文，并复用未变论文与字段。':'本任务保留原子集或增量选择，仅剔除已移出项目的论文；不会扩大原选择。'}</p></div>
        <p><strong>研究问题：</strong>{refreshPreview.project.question}</p>
        {questionChanged&&<p className="notice warning">研究问题已改变，新的问题会影响所有比较字段；模型任务将为本次范围重新提取全部字段。</p>}
        <p className="hint">分组规则：{refreshPreview.project.groupingRules.by.map(key=>groupLabels[key]).join(' / ')}。旧快照与人工稿保留，完成后显示差异。</p>
        <details open><summary>本次完整论文名单（{refreshPreview.ids.length} 篇）</summary><div className="choose-list">{refreshPreview.ids.map(id=><div className="choose-row" key={id}><span>{documents[id]?.title || id}</span><small>{id}{refreshAdded.includes(id)?' · 新纳入':''}</small></div>)}</div></details>
        {!!refreshRemoved.length&&<details><summary>移出本次范围（{refreshRemoved.length} 篇）</summary>{refreshRemoved.map(id=><p className="hint" key={id}>{documents[id]?.title || id} · {id}</p>)}</details>}
        {!questionChanged&&<p className="hint">涉及字段：{[...new Set(affected)].map(key=>fieldLabels.find(f=>f.key===key)?.label || key).join('、') || '修订字段及新纳入论文的完整字段'}。</p>}
        {!refreshPreview.ids.length&&<p className="notice warning">原选择中的论文均已移出项目，无法建立空快照。请重新选择论文建立比较。</p>}
      </>}
      {task.mode==='model'&&<><div className="notice"><strong>{task.settings?.model}</strong><p>发送至 {task.settings?.baseUrl}；{questionChanged?'发送本次范围论文的原文并重新提取全部字段。':'发送修订字段所需来源及新纳入论文的完整解析文本；未变事实复用。'}</p></div>{zeroRates(task.settings)&&<p className="notice warning">{zeroRateMessage}</p>}<label>新快照预算（USD）<input type="number" min="0.001" step="0.1" value={budget} onChange={e=>setBudget(e.target.value)}/></label><label className="check-label"><input type="checkbox" checked={consent} disabled={refreshLoading || !refreshPreview} onChange={e=>setConsent(e.target.checked)}/>确认发送刷新涉及的论文原文</label></>}
      <button className="primary" disabled={busy || refreshLoading || !refreshPreview?.ids.length || (task.mode==='model'&&(!consent || !(Number(budget)>0)))} onClick={()=>{if(!refreshPreview)return;const expectedProjectRevision=refreshPreview.project.revision,id=task.id,version=refreshVersion.current;void run(async()=>{const next=await api.refreshTask(id,{consent,budgetUsd:Number(budget),expectedProjectRevision});if(!mounted.current || currentTaskId.current!==id || version!==refreshVersion.current)return;closeRefresh();onCreated(next.id);});}}>创建新快照</button>
    </div></Modal>}
    {modal==='reviewResume'&&activeRun&&<Modal title="继续全局综述" onClose={()=>setModal(null)}><div className="form-stack"><p>从已保存的步骤继续，不重新请求已完成部分。</p>{zeroRates(activeRun.settings || task.settings)&&<p className="notice warning">{zeroRateMessage}</p>}{activeRun.steps.some(s=>s.status==='unknown')&&<label className="check-label warning"><input type="checkbox" checked={retryUnknown} onChange={e=>setRetryUnknown(e.target.checked)}/>重试结果未知步骤（可能重复计费）</label>}<label>综述预算（USD）<input type="number" min="0.001" step="0.1" value={budget} onChange={e=>setBudget(e.target.value)}/></label><button className="primary" disabled={busy || !(Number(budget)>0)} onClick={()=>{setModal(null);void run(async()=>{try{await receiveGenerated(await api.resumeReview(activeRun.id,{retryUnknown,budgetUsd:Number(budget)}));}finally{await loadRuns();}});}}>从综述检查点继续</button></div></Modal>}
  </section>;
}
