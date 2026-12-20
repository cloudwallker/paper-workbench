import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './bridge';
import { extractPages } from './pdf';
import type { Evidence, EvidenceCounts, Job, PaperDocument, Project, SelectionSource, Settings, Task } from './types';
import PaperReader from './components/PaperReader';
import EvidencePanel from './components/EvidencePanel';
import SettingsView from './components/SettingsView';
import TaskView from './components/TaskView';
import { AddPapersDialog, CompareDialog, DocumentInfoDialog, EditProjectDialog, NewProjectDialog, PaperMetadataDialog, groupLabels } from './components/ProjectDialogs';
import { Icon, Pagination, statusText } from './components/Ui';

type View = 'library' | 'projects' | 'tasks' | 'settings';
export default function App() {
  const [view, setView] = useState<View>('library');
  const [documents, setDocuments] = useState<PaperDocument[]>([]), [total, setTotal] = useState(0), [offset, setOffset] = useState(0), [search, setSearch] = useState('');
  const [evidenceCounts, setEvidenceCounts] = useState<EvidenceCounts>();
  const [hasConfirmedEvidence,setHasConfirmedEvidence] = useState<boolean | undefined>();
  const [tag,setTag]=useState(''),[fullText,setFullText]=useState('');
  const [known, setKnown] = useState<Record<string, PaperDocument>>({}), [projects, setProjects] = useState<Project[]>([]), [tasks, setTasks] = useState<Task[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null), [taskId, setTaskId] = useState<string | null>(null);
  const [document, setDocument] = useState<PaperDocument | null>(null), [evidence, setEvidence] = useState<Evidence[]>([]), [selection, setSelection] = useState<SelectionSource | null>(null), [focus, setFocus] = useState<{page:number;rect?:SelectionSource['rect'];text?:string}|null>(null);
  const [sourceSnapshot, setSourceSnapshot] = useState<{text:string;label:string}|null>(null);
  const [settings, setSettings] = useState<Settings | null>(null), [notice, setNotice] = useState(''), [error, setError] = useState(''), [progress, setProgress] = useState(''), [importing, setImporting] = useState(false);
  const [dialog, setDialog] = useState<'new'|'add'|'compare'|'edit'|'document'|null>(null), [projectPapers, setProjectPapers] = useState<PaperDocument[]>([]), [projectOffset, setProjectOffset] = useState(0);
  const [metadataPaper,setMetadataPaper]=useState<PaperDocument|null>(null),[selectedTask,setSelectedTask]=useState<Task|null>(null);
  const [projectSearch,setProjectSearch]=useState(''),[projectTag,setProjectTag]=useState(''),[projectFullText,setProjectFullText]=useState(''),[projectTotal,setProjectTotal]=useState(0);
  const openVersion = useRef(0);
  const onError = useCallback((e: unknown) => { setError(e instanceof Error ? e.message : String(e)); }, []);
  const onMessage = useCallback((text: string) => { setNotice(text); setError(''); }, []);
  const remember = useCallback((papers: PaperDocument[]) => setKnown(old => ({...old,...Object.fromEntries(papers.map(d => [d.id,{...d,hasText:d.hasText ?? d.pages.some(p=>!!p.text.trim()),pages:[]}]))})), []);
  const libraryFiltered = Boolean(search || tag || fullText || hasConfirmedEvidence!==undefined);
  const [libraryRevision, setLibraryRevision] = useState(0);
  const refreshLibrary = () => setLibraryRevision(revision => revision + 1);
  const refresh = useCallback(async () => { const [p,t,s] = await Promise.all([api.listProjects(),api.listTasks(),api.getSettings()]); setProjects(p); setTasks(t); setSettings(s); }, []);
  useEffect(() => { refresh().catch(onError); }, []);
  useEffect(() => {
    let active = true;
    api.listDocuments({search,tag,fullText,hasConfirmedEvidence,includeEvidenceCounts:true,offset,limit:40}).then(result => {
      if (!active) return;
      if (offset && offset >= result.total) {
        setOffset(Math.max(0, Math.ceil(result.total / 40) - 1) * 40);
        return;
      }
      setDocuments(result.items);
      setTotal(result.total);
      setEvidenceCounts(result.evidenceCounts);
      remember(result.items);
    }).catch(error => { if (active) onError(error); });
    return () => { active = false; };
  }, [search,tag,fullText,hasConfirmedEvidence,offset,remember,onError,libraryRevision]);
  useEffect(() => { const timer = setInterval(() => { if (tasks.some(t => ['running','pending'].includes(t.status))) refresh().catch(onError); },1000); return () => clearInterval(timer); }, [tasks,refresh,onError]);
  const project = projects.find(p => p.id === projectId) || null;
  const task = selectedTask?.id===taskId ? selectedTask : tasks.find(t => t.id === taskId) || null;
  const projectTasks = tasks.filter(t => t.projectId === projectId);
  const includedBefore = new Set(projectTasks.flatMap(t => t.documentIds));
  const incrementalIds = project ? project.documentIds.filter(id => !includedBefore.has(id)) : [];
  useEffect(() => { if (!projectId) { setProjectPapers([]); return; } let active=true; api.listDocuments({projectId,search:projectSearch,tag:projectTag,fullText:projectFullText,offset:projectOffset,limit:40}).then(r => { if(active) { setProjectPapers(r.items);setProjectTotal(r.total);remember(r.items); } }).catch(onError); return () => {active=false;}; }, [projectId,projectOffset,project?.revision,project?.documentCount,projectSearch,projectTag,projectFullText]);
  useEffect(()=>{if(!taskId){setSelectedTask(null);return;}let active=true;api.getTask(taskId).then(t=>{if(active)setSelectedTask(t);}).catch(onError);return()=>{active=false;};},[taskId,tasks]);
  useEffect(() => { if (!task) return; let active=true; Promise.all(task.documentIds.filter(id => !known[id]).map(id => api.getDocument(id,{metadataOnly:true}))).then(d => { if(active) remember(d); }).catch(onError); return () => {active=false;}; }, [taskId,task?.documentIds.length]);
  async function openDocument(id: string, target?: {page:number;rect?:SelectionSource['rect'];text?:string}) {
    const version = ++openVersion.current;
    try { const [d,e] = await Promise.all([api.getDocument(id),api.listEvidence(id)]); if (version !== openVersion.current) return; setDocument(d); setEvidence(e); setSelection(null); setFocus(target || null); setSourceSnapshot(null); setView('library'); remember([d]); }
    catch(e) { onError(e); }
  }
  async function importPapers() {
    setImporting(true); setError('');
    try {
      const imported = await api.importPdfs();
      if (!imported.length) return;
      setOffset(0); setSearch('');setTag('');setFullText('');setHasConfirmedEvidence(undefined);refreshLibrary();
      const unique = [...new Map(imported.map(d => [d.id,d])).values()];
      for(let i=0; i<unique.length; i++) {
        const d=unique[i]; if(d.pages.length && !d.parseError) continue;
        setProgress(`正在提取文本 · ${i+1} / ${unique.length} · ${d.title}`);
        try { const parsed = await extractPages(d.id,(done,count) => setProgress(`正在提取文本 · ${i+1} / ${unique.length} · 第 ${done} / ${count} 页`)); const updated = await api.savePages(d.id,parsed.pages,parsed.pageCount); remember([updated]); if (document?.id === d.id) setDocument(updated); }
        catch(e) { await api.parseFailed(d.id); onError(e); }
      }
      refreshLibrary(); await refresh(); onMessage(`已导入 ${unique.length} 篇；相同内容的 PDF 会自动去重。`);
    } catch(e) { onError(e); } finally { setProgress('');setImporting(false); }
  }
  async function evidenceSaved() { if(document) { const [d,e] = await Promise.all([api.getDocument(document.id),api.listEvidence(document.id)]); setDocument(d);setEvidence(e);remember([d]); } refreshLibrary(); await refresh(); onMessage('证据已保存；关联的历史比较会显示待复核。'); }
  async function showSource(id:string,job:Job) {
    try {
      if(id.startsWith('ev:')) { const match=/^ev:(.+):r(\d+)$/.exec(id); if(!match) throw new Error('来源标识无效'); const current=await api.getEvidence(match[1]); const version=current.history?.find(e => e.revision === Number(match[2])) || (current.revision === Number(match[2]) ? current : null); if(!version) throw new Error('该证据版本不存在'); await openDocument(version.documentId,{page:version.page,...(version.rect ? {rect:version.rect} : {}),text:version.text}); setSourceSnapshot({text:version.text,label:`证据第 ${version.revision} 版原文`}); onMessage(`正在核对证据第 ${version.revision} 版。`); }
      else { const match=/:p(\d+):c(\d+)$/.exec(id); if(!match || !id.startsWith(`${job.documentId}:`)) throw new Error('来源标识与论文不匹配'); const d=await api.getDocument(job.documentId); const original=task?.sources?.[job.documentId]?.find(source=>source.id===id); const page=Number(match[1]); const text=original?.text || (d.revision === job.revision ? d.pages.find(p => p.page === page)?.text.slice(Number(match[2])*4000,(Number(match[2])+1)*4000) : undefined); await openDocument(job.documentId,{page,text}); setSourceSnapshot({text:text || '该旧任务没有保存历史文本快照，不能把当前解析片段当作历史依据。',label:`任务来源 · 第 ${job.revision} 版 · PDF 第 ${page} 页`}); onMessage('已打开原页；下方保留任务当时的来源文本，片段匹配唯一时才高亮。'); }
    } catch(e) { onError(e); }
  }
  async function questionSource(id:string,original?:{page:number;text:string}){if(!document)return;try{if(id.startsWith('ev:')){const match=/^ev:(.+):r(\d+)$/.exec(id);if(!match)throw new Error('来源标识无效');const e=await api.getEvidence(match[1]);const source=e.history?.find(v=>v.revision===Number(match[2])) || e;setFocus({page:source.page,...(source.rect?{rect:source.rect}:{}),text:source.text});setSourceSnapshot({text:source.text,label:'问答原文依据'});}else{const match=/:p(\d+):/.exec(id);if(!match || !id.startsWith(`${document.id}:`))throw new Error('来源不属于当前论文');const page=original?.page ?? Number(match[1]);setFocus({page,text:original?.text});setSourceSnapshot({text:original?.text || document.pages.find(p=>p.page===page)?.text || '该页没有解析文字',label:`问答来源 · PDF 第 ${page} 页`});}}catch(e){onError(e);}}
  function selectProject(p:Project) { setProjectId(p.id);setProjectOffset(0);setTaskId(null);setProjectSearch('');setProjectTag('');setProjectFullText(''); }
  function createdTask(id:string){setTaskId(id);refresh().catch(onError);}
  function nav(next:View) { setView(next); setError(''); if(next==='library') { setDocument(null);setFocus(null);openVersion.current++; } if(next==='settings' || next==='tasks' || next==='projects') refresh().catch(onError); }
  const navigation = [{id:'library',label:'我的文献库',icon:'book'},{id:'projects',label:'研究项目',icon:'folder'},{id:'tasks',label:'任务队列',icon:'queue'},{id:'settings',label:'模型设置',icon:'settings'}] as const;
  return <div className="app-shell"><aside className="sidebar"><div className="brand"><div className="brand-mark"><Icon name="book" size={25}/></div><div><strong>研读</strong><span>PAPER WORKBENCH</span></div></div><nav>{navigation.map(n => <button key={n.id} className={`nav-button ${view===n.id?'active':''}`} onClick={() => nav(n.id)}><Icon name={n.icon}/>{n.label}{n.id==='tasks' && tasks.some(t=>t.status==='running') && <span className="live-dot"/>}</button>)}</nav><div className="sidebar-projects"><div className="sidebar-label">最近项目</div>{projects.slice(0,6).map(p => <button key={p.id} onClick={() => {selectProject(p);setView('projects');}}><span className="project-dot"/>{p.name}</button>)}</div><div className="sidebar-foot"><span className="offline-dot"/>本地文献 · 可追溯证据<p>阅读、比较、写作</p></div></aside>
    <main className={`main-view ${document && view==='library' ? 'reading-view':''}`}>
      {(notice || error) && <div role={error?'alert':'status'} className={`toast ${error?'error':''}`}><span>{error || notice}</span><button aria-label="关闭提示" onClick={() => {setError('');setNotice('');}}><Icon name="close" size={16}/></button></div>}
      {progress && <div role="status" className="parse-progress"><span className="live-dot"/>{progress}</div>}
      {view==='library' && !document && <><header className="view-header"><div><span className="eyebrow">你的研究，从一篇论文开始</span><h1>我的文献库</h1><p>读原文，留下证据，再把论文连接成观点。</p></div><button className="primary" disabled={importing} onClick={importPapers}><Icon name="upload" size={17}/>{importing?'导入处理中…':'导入 PDF'}</button></header><div className="library-toolbar"><strong>{total} 篇论文</strong><div className="search-box"><Icon name="search" size={18}/><input aria-label="搜索论文" placeholder="搜索论文标题" value={search} onChange={e => {setSearch(e.target.value);setOffset(0);}}/></div></div><div className="filter-row library-filters"><input aria-label="标签筛选" placeholder="按标签筛选" value={tag} onChange={e=>{setTag(e.target.value);setOffset(0);}}/><input aria-label="全文筛选" placeholder="在全部论文的解析全文中筛选" value={fullText} onChange={e=>{setFullText(e.target.value);setOffset(0);}}/><button className="secondary" aria-pressed={hasConfirmedEvidence===true} onClick={() => {
        setHasConfirmedEvidence(hasConfirmedEvidence===true ? undefined : true); setOffset(0);
      }}>{hasConfirmedEvidence===true?'✓ ':''}已有确认的证据{evidenceCounts && `（${evidenceCounts.withConfirmed} 篇）`}</button>
      <button className="secondary" aria-pressed={hasConfirmedEvidence===false} onClick={() => {
        setHasConfirmedEvidence(hasConfirmedEvidence===false ? undefined : false); setOffset(0);
      }}>{hasConfirmedEvidence===false?'✓ ':''}暂无确认的证据{evidenceCounts && `（${evidenceCounts.withoutConfirmed} 篇）`}</button>
      {libraryFiltered && <button className="secondary" onClick={() => {
        setSearch(''); setTag(''); setFullText(''); setHasConfirmedEvidence(undefined); setOffset(0);
      }}>清除筛选</button>}</div>
        {documents.length ? <div className="paper-grid">{documents.map((d,i) => <button className="paper-card" aria-label={`打开 ${d.title}`} key={d.id} onClick={() => openDocument(d.id)}><div className={`paper-cover tone-${i%4}`}><Icon name="file" size={34}/><span>PDF</span><div className="cover-lines"><i/><i/><i/></div><small>{d.pageCount || '待解析'} 页</small></div><div className="paper-card-content"><h3>{d.title}</h3><p>{d.parseError?'文本提取失败，可重导重试':!d.pageCount?'准备提取文本':(d.hasText ?? d.pages.some(p=>p.text.trim()))?'可选择原文 · 本地保存':'未提取到文字 · 可框选记录'}</p><p className="paper-tags">{(d.tags || []).join(" · ")}</p><div><span>第 {d.revision} 版</span><span>阅读到 {d.readPage} 页 <Icon name="arrow" size={14}/></span></div></div></button>)}</div> : <div className="empty-state"><div className="empty-icon"><Icon name="book" size={42}/></div><h2>{libraryFiltered?'没有匹配的论文':'把第一篇论文放进来'}</h2><p>{libraryFiltered?'调整筛选条件继续查找。':'导入 PDF 后可以选中原文、记录结论与实验条件。'}<br/>所有论文保存在本机；项目可持续增加材料。</p>{!libraryFiltered && <button className="secondary" disabled={importing} onClick={importPapers}>选择 PDF 文件</button>}</div>}<Pagination total={total} offset={offset} onChange={setOffset}/><div className="library-note"><Icon name="check" size={15}/>论文数量开放；每页 40 条用于浏览，比较始终处理任务完整范围。</div>
      </>}
      {view==='library' && document && <><div className="reader-heading"><button className="text-button" onClick={() => {setDocument(null);setFocus(null);openVersion.current++;}}>← 返回文献库</button><strong>{document.title}</strong><span className="pill">{document.pageCount} 页</span><button className="secondary small" onClick={()=>setDialog("document")}>编辑文献信息</button></div>{sourceSnapshot && <details className="source-snapshot"><summary>{sourceSnapshot.label}</summary><p>{sourceSnapshot.text}</p></details>}<div className="reading-layout"><PaperReader document={document} focus={focus} onSelection={setSelection}/><EvidencePanel document={document} selection={selection} evidence={evidence} onSave={evidenceSaved} onQuestionSource={questionSource} onFocus={e => setFocus({page:e.page,...(e.rect?{rect:e.rect}:{}),text:e.text})} onError={onError} settings={settings}/></div></>}
      {view==='projects' && <><header className="view-header"><div><span className="eyebrow">围绕问题，积累知识</span><h1>研究项目</h1><p>把论文放进同一个问题，逐步建立可核对的比较。</p></div><button className="primary" onClick={() => setDialog('new')}><Icon name="plus" size={17}/>新建项目</button></header><div className="project-layout"><aside className="project-list">{projects.map(p => <button key={p.id} className={projectId===p.id?'selected':''} onClick={() => selectProject(p)}><Icon name="folder" size={19}/><span><strong>{p.name}</strong><small>{p.documentCount} 篇论文</small></span><Icon name="arrow" size={14}/></button>)}{!projects.length && <p className="hint">新建项目后，添加需要研究的论文。</p>}</aside><div className="project-content">{project ? <><div className="project-heading"><div><h2>{project.name}</h2><p>{project.question}</p><span className="pill">项目共 {project.documentCount} 篇</span></div><div className="button-row"><button className="secondary" onClick={()=>setDialog("edit")}>编辑项目规则</button><button className="secondary" onClick={() => setDialog('add')}>添加论文</button><button className="primary" disabled={!project.documentCount} onClick={() => setDialog('compare')}>开始比较</button></div></div>{projectTasks.length>0 && <div className="task-tabs"><button className={!taskId?'selected':''} onClick={() => setTaskId(null)}>项目论文</button>{projectTasks.map((t,i) => <button key={t.id} className={taskId===t.id?'selected':''} onClick={() => setTaskId(t.id)}>比较 {projectTasks.length-i} · {t.documentIds.length} 篇{t.stale?' · 待复核':''}</button>)}</div>}{task ? <TaskView key={task.id} task={task} documents={known} onSource={showSource} onRefresh={() => refresh().catch(onError)} onCreated={createdTask} onMessage={onMessage} onError={onError}/> : <><div className="filter-row"><input aria-label="项目标题筛选" placeholder="标题筛选" value={projectSearch} onChange={e=>{setProjectSearch(e.target.value);setProjectOffset(0);}}/><input aria-label="项目标签筛选" placeholder="标签筛选" value={projectTag} onChange={e=>{setProjectTag(e.target.value);setProjectOffset(0);}}/><input aria-label="项目全文筛选" placeholder="全文筛选" value={projectFullText} onChange={e=>{setProjectFullText(e.target.value);setProjectOffset(0);}}/>{(projectSearch || projectTag || projectFullText) && <button className="secondary" onClick={() => {
        setProjectSearch(''); setProjectTag(''); setProjectFullText(''); setProjectOffset(0);
      }}>清除项目筛选</button>}</div><p className="hint project-rule-hint">当前规则：{(project.groupingRules?.by || []).map(k=>groupLabels[k]).join(" / ") || "尚未设置"}；每篇论文可单独标注条件。</p><div className="project-paper-list">{projectPapers.map(d => <div className="project-paper" key={d.id}><Icon name="file" size={22}/><button className="paper-name" onClick={() => openDocument(d.id)}>{d.title}</button><span>{d.pageCount} 页</span><button className="text-button" onClick={()=>setMetadataPaper(d)}>标注分组条件</button><button className="text-button" onClick={async () => {try{await api.removeFromProject(project.id,d.id);await refresh();}catch(e){onError(e);}}}>移出项目</button></div>)}{!project.documentCount && <div className="empty-state compact"><Icon name="folder" size={40}/><h3>添加这个问题需要的论文</h3><p>同一篇论文可加入多个项目。</p></div>}</div><Pagination total={projectTotal} offset={projectOffset} onChange={setProjectOffset}/></>}</> : <div className="empty-state"><Icon name="folder" size={40}/><h2>为一个问题建立项目</h2><p>选择已有项目，或创建一个新的研究问题。</p></div>}</div></div></>}
      {view==='tasks' && <><header className="view-header"><div><span className="eyebrow">范围、进度与检查点</span><h1>任务队列</h1><p>完成的结果保留下来，未完成的部分可以继续处理。</p></div></header><div className="task-list">{tasks.map(t => <button key={t.id} className={`task-list-card ${taskId===t.id?'selected':''}`} onClick={() => setTaskId(t.id)}><div><strong>{projects.find(p=>p.id===t.projectId)?.name || '研究项目'}</strong><p>{t.question}</p></div><span>{t.coverage.done} / {t.coverage.total} 篇</span><span className={`pill ${t.status}`}>{statusText[t.status]}{t.stale?' · 待复核':''}</span></button>)}</div>{task ? <TaskView key={task.id} task={task} documents={known} onSource={showSource} onRefresh={() => refresh().catch(onError)} onCreated={createdTask} onMessage={onMessage} onError={onError}/> : <div className="empty-state compact"><Icon name="queue" size={40}/><h2>{tasks.length?'选择任务查看结果':'还没有比较任务'}</h2><p>进入研究项目，添加论文后开始比较。</p></div>}</>}
      {view==='settings' && <SettingsView onMessage={text => {onMessage(text);refresh().catch(onError);}} onError={onError}/>}
    </main>
    {dialog==='new' && <NewProjectDialog onClose={() => setDialog(null)} onError={onError} onCreated={p => {setDialog(null);setProjects(old=>[p,...old]);selectProject(p);}}/>}
    {dialog==='edit' && project && <EditProjectDialog project={project} onClose={()=>setDialog(null)} onError={onError} onSaved={()=>{setDialog(null);refresh().catch(onError);}}/>}
    {dialog==='document' && document && <DocumentInfoDialog paper={document} onClose={()=>setDialog(null)} onError={onError} onSaved={d=>{setDocument(d.pages.length?d:{...document,...d,pages:document.pages});remember([d]);setDialog(null);refreshLibrary();refresh().catch(onError);}}/>}
    {metadataPaper && project && <PaperMetadataDialog paper={metadataPaper} project={project} onClose={()=>setMetadataPaper(null)} onError={onError} onSaved={()=>{setMetadataPaper(null);refresh().catch(onError);}}/>}
    {dialog==='add' && project && <AddPapersDialog project={project} onClose={() => setDialog(null)} onError={onError} onAdded={() => {setDialog(null);refresh().catch(onError);}}/>}
    {dialog==='compare' && project && <CompareDialog project={project} incrementalIds={incrementalIds} onClose={() => setDialog(null)} onError={onError} onCreated={id => {setDialog(null);createdTask(id);}}/>}
  </div>;
}
