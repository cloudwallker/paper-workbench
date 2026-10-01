import { useEffect, useState } from 'react';
import { api } from '../bridge';
import type { Draft, Job, PaperDocument, Settings, Task } from '../types';
import { Modal, Pagination, fieldLabels, statusText } from './Ui';

type Props = { task: Task; documents: Record<string, PaperDocument>; onSource: (id: string, job: Job) => void; onRefresh: () => void; onMessage: (text: string) => void; onError: (e: unknown) => void };
export default function TaskView({ task, documents, onSource, onRefresh, onMessage, onError }: Props) {
  const [offset, setOffset] = useState(0), [drafts, setDrafts] = useState<Draft[]>([]), [text, setText] = useState('');
  const [modal, setModal] = useState<'resume' | 'draft' | null>(null), [retryUnknown, setRetryUnknown] = useState(false);
  const [budget, setBudget] = useState('1'), [consent, setConsent] = useState(false), [busy, setBusy] = useState(false), [group, setGroup] = useState(false);
  const [draftTarget, setDraftTarget] = useState<Settings | null>(null);
  useEffect(() => { setOffset(0); setText(''); let active = true; api.listDrafts(task.id).then(d => { if (active) { setDrafts(d); setText(d[0]?.text || ''); } }).catch(onError); return () => { active = false; }; }, [task.id]);
  async function run(fn: () => Promise<unknown>) { setBusy(true); try { await fn(); onRefresh(); } catch (e) { onError(e); } finally { setBusy(false); } }
  const c = task.coverage;
  const items = group ? [...task.items].sort((a,b) => (a.result?.cells.find(c => c.field === 'dataset')?.value || '未建立数据集证据').localeCompare(b.result?.cells.find(c => c.field === 'dataset')?.value || '未建立数据集证据')) : task.items;
  return <section className="task-workspace">
    <div className="task-summary"><div><span className="eyebrow">比较任务 · {task.mode === 'model' ? '模型提取' : '本地证据'}</span><h2>{task.question}</h2><div className="task-meta"><span className={`pill ${task.status}`}>{statusText[task.status] || task.status}</span><strong>处理完成 {c.done} / {c.total}</strong><span>失败 {c.failed} · 结果未知 {c.unknown} · 未处理 {c.pending + c.running}</span><span>记录费用 ${task.totalCost.toFixed(4)}{task.mode === 'model' ? ` / 预算 $${task.budgetUsd}` : ''}</span></div></div><div className="button-row">
      {task.status === 'running' && <button className="secondary small" onClick={() => run(() => api.pauseTask(task.id))}>暂停</button>}
      {['paused','failed'].includes(task.status) && !task.stale && <button className="secondary small" onClick={() => { setBudget(String(task.budgetUsd || 1)); setRetryUnknown(false); setModal('resume'); }}>继续任务</button>}
      {['running','paused','pending'].includes(task.status) && <button className="text-button" onClick={() => run(() => api.cancelTask(task.id))}>取消任务</button>}
      <button className="secondary small" onClick={() => run(async () => { const result = await api.exportTask(task.id, 'markdown'); if (!result.cancelled) onMessage(`已导出 ${result.fileName}`); })}>导出 Markdown</button>
      <button className="secondary small" onClick={() => run(async () => { const result = await api.exportTask(task.id, 'bibtex'); if (!result.cancelled) onMessage(`已导出 ${result.fileName}；作者、年份与 DOI 请补全。`); })}>BibTeX</button>
    </div></div>
    {task.stale && <p className="notice warning">材料或证据已修订。这份历史结果待复核，请新建比较任务；来源仍可回到当时保存的证据版本。</p>}
    <div className="coverage-grid">{fieldLabels.map(f => <div key={f.key}><span>{f.label}</span><strong>{c.fields[f.key]?.supported ?? 0}<small> / {c.total}</small></strong><p>未报告 {c.fields[f.key]?.notReported ?? 0} · 证据不足 {c.fields[f.key]?.insufficient ?? 0}</p></div>)}</div>
    <div className="table-tools"><h3>证据矩阵</h3><label className="check-label"><input type="checkbox" checked={group} onChange={e => { setGroup(e.target.checked); setOffset(0); }}/>按数据集字段归组</label></div>
    <p className="hint">条件不同的指标不能直接排名。“未报告”仅指已处理文本；扫描 PDF 的空文本需要 OCR 或手工证据。</p>
    <div className="matrix-scroll"><table className="matrix"><thead><tr><th>论文 / 状态</th>{fieldLabels.map(f => <th key={f.key}>{f.label}</th>)}</tr></thead><tbody>{items.slice(offset, offset+40).map(job => <tr key={job.documentId}><th><span className="paper-title">{documents[job.documentId]?.title || '加载论文标题…'}</span><small>{statusText[job.status] || job.status} · 第 {job.revision} 版</small>{job.error && <p className="job-error">{job.error}</p>}</th>{fieldLabels.map(f => {
      const cell = job.result?.cells.find(c => c.field === f.key);
      return <td key={f.key}>{cell?.status === 'supported' ? (cell.facts || [cell]).map((fact,index) => <div className="fact-entry" key={index}><p className="cell-value">{fact.value}</p>{fact.condition && <p className="condition">条件：{fact.condition}</p>}<details className="source-details"><summary>核对 {fact.sourceIds.length} 处来源</summary>{fact.sourceIds.map((id,i) => <button className="source-link" key={id} onClick={() => onSource(id,job)}>{id.startsWith('ev:') ? `证据卡 ${i+1}` : `PDF 第 ${/:p(\d+):/.exec(id)?.[1] || '?'} 页 · 片段 ${i+1}`}</button>)}</details></div>) : <span className="missing-cell">{!cell ? statusText[job.status] || job.status : cell.status === 'not_reported' ? '未报告' : '证据不足'}</span>}</td>;
    })}</tr>)}</tbody></table></div>
    <Pagination total={items.length} offset={offset} onChange={setOffset}/>
    <section className="panel draft-panel"><div className="section-heading"><div><span className="eyebrow">写作工作台</span><h3>综述草稿</h3></div><button className="secondary small" disabled={task.stale || !c.done || c.done !== c.total || busy} onClick={async () => { try { setDraftTarget(task.settings || await api.getSettings()); setConsent(false); setBudget('1'); setModal('draft'); } catch(e) { onError(e); } }}>生成分组草稿</button></div>
      <p className="hint">先核对矩阵中的证据，再写结论。模型初稿按证据容量独立分组生成，尚未进行全局综述；每次保存都保留版本。</p>
      <textarea aria-label="综述草稿" className="draft-editor" rows={7} value={text} onChange={e => setText(e.target.value)} placeholder="在这里整理结论、冲突和仍缺失的证据…"/>
      <div className="draft-footer"><select aria-label="草稿版本" value="" onChange={e => { const d = drafts.find(d => d.id === e.target.value); if (d) setText(d.text); }}><option value="">历史版本（{drafts.length}）</option>{drafts.map((d,i) => <option key={d.id} value={d.id}>第 {drafts.length-i} 版 · {new Date(d.createdAt).toLocaleString('zh-CN')}</option>)}</select><button className="primary small" disabled={!text.trim() || busy} onClick={() => run(async () => { await api.saveDraft(task.id,text); setDrafts(await api.listDrafts(task.id)); onMessage('草稿新版本已保存，Markdown 导出会包含最新版本。'); })}>保存草稿版本</button></div>
    </section>
    {modal === 'resume' && <Modal title="继续比较任务" onClose={() => setModal(null)}><div className="form-stack"><p>保留已完成的论文和分块检查点，只重试失败或未完成的项。</p>{!!c.unknown && <label className="check-label warning"><input type="checkbox" checked={retryUnknown} onChange={e => setRetryUnknown(e.target.checked)}/>重试 {c.unknown} 个结果未知项（服务商可能已收费，再次请求可能重复计费）</label>}{task.mode === 'model' && <label>调整预算（USD）<input type="number" min="0.001" step="0.1" value={budget} onChange={e => setBudget(e.target.value)}/></label>}<button className="primary" disabled={busy} onClick={() => run(async () => { await api.resumeTask(task.id,{ retryUnknown, retryFailed: true, ...(task.mode === 'model' ? {budgetUsd:Number(budget)} : {}) }); setModal(null); })}>从检查点继续</button></div></Modal>}
    {modal === 'draft' && <Modal title="生成分组综述草稿" onClose={() => setModal(null)}><div className="form-stack"><div className="notice"><strong>{draftTarget?.model || '尚未配置模型'}</strong><p>发送至 {draftTarget?.baseUrl}；任务快照 {c.total} 篇的支持字段、实验条件和来源标识。</p></div><p>独立分组生成并保存为新草稿；本次生成目前不支持自动续跑。已有模型任务使用其冻结配置，本地证据任务使用当前设置。</p><label>本次草稿预算（USD）<input type="number" min="0.001" step="0.1" value={budget} onChange={e => setBudget(e.target.value)}/></label><label className="check-label"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)}/>确认发送已核对字段与来源标识</label><button className="primary" disabled={!consent || busy || !draftTarget?.model} onClick={() => run(async () => { const d = await api.generateDraft(task.id,true,Number(budget)); setDrafts(await api.listDrafts(task.id)); setText(d.text); setModal(null); onMessage('分组草稿已保存，请核对来源并继续编辑。'); })}>{busy ? '正在生成…' : '发送并生成'}</button></div></Modal>}
  </section>;
}
