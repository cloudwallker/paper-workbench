import { useEffect, useRef, useState } from 'react';
import { api } from '../bridge';
import type { Evidence, EvidenceAnswer, FieldKey, PaperDocument, SelectionSource } from '../types';
import { fieldLabels, Icon } from './Ui';

export default function EvidencePanel({ document, selection, evidence, onSave, onFocus, onQuestionSource, onError, settings }: {
  document: PaperDocument; selection: SelectionSource | null; evidence: Evidence[]; onSave: () => Promise<void>;
  onFocus: (evidence: Evidence) => void; onError: (error: unknown) => void; settings: { model: string; baseUrl: string } | null;
  onQuestionSource: (id:string,source?:{page:number;text:string}) => void;
}) {
  const [field, setField] = useState<FieldKey>('method');
  const [value, setValue] = useState(''), [condition, setCondition] = useState('');
  const [quote, setQuote] = useState(''), [explanation, setExplanation] = useState('');
  const [confirmed, setConfirmed] = useState(true), [editing, setEditing] = useState<Evidence | null>(null);
  const [busy, setBusy] = useState(false), [aiBusy, setAiBusy] = useState(false);
  const [unit,setUnit]=useState(''),[metric,setMetric]=useState(''),[topic,setTopic]=useState('');
  const [question,setQuestion]=useState(''),[purpose,setPurpose]=useState<'answer'|'symbol'>('answer'),[consent,setConsent]=useState(false);
  const [answer,setAnswer]=useState<EvidenceAnswer|null>(null),[asking,setAsking]=useState(false);
  const [answers,setAnswers]=useState<EvidenceAnswer[]>([]);
  const requestVersion = useRef(0);
  const currentSource=editing || selection;
  useEffect(()=>()=>{requestVersion.current++;},[]);
  useEffect(()=>{let active=true;setAnswers([]);api.listAnswers(document.id).then(value=>{if(active)setAnswers(value);}).catch(onError);return()=>{active=false;};},[document.id]);
  useEffect(() => { requestVersion.current++; setEditing(null); setQuote(selection?.text ?? ''); setValue(''); setCondition(''); setExplanation(''); setUnit('');setMetric('');setTopic('');setConsent(false);setAnswer(null);setAsking(false); }, [selection, document.id]);
  useEffect(() => { if (editing && !evidence.some(e => e.id === editing.id)) { requestVersion.current++; setEditing(null); setValue(''); setCondition(''); setExplanation(''); } }, [evidence,editing]);
  async function save() {
    const source = editing ?? selection;
    if (!source) return;
    setBusy(true);
    try {
      await api.saveEvidence({ ...(editing ? { id: editing.id } : {}), documentId: document.id, page: source.page, rect: source.rect,
        text: quote, field, value, condition, confirmed, explanation, unit, metric, topic,
        crop: source.crop, pageLabel: source.pageLabel || document.pages.find(p=>p.page===source.page)?.label, parseVersion: source.parseVersion ?? document.parseVersion });
      await onSave(); setEditing(null); setValue(''); setCondition('');
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  async function explain(purpose: 'translate' | 'explain') {
    const version = requestVersion.current; setAiBusy(true);
    try { const result = await api.explain(quote, purpose); if (version === requestVersion.current) setExplanation(result.text + `\n\n本次费用（配置单价）：$${result.cost.toFixed(6)}`); }
    catch (e) { onError(e); } finally { setAiBusy(false); }
  }
  async function ask() {
    if(currentSource && !quote.trim())return;
    const version=requestVersion.current;setAsking(true);
    try { const source=editing || selection;const result=await api.askEvidence(document.id,{question:question.trim(),...(source?{text:quote,page:source.page}:{}),purpose,consent});if(version===requestVersion.current){setAnswer(result);setConsent(false);const history=await api.listAnswers(document.id);if(version===requestVersion.current)setAnswers(history);} }
    catch(e){if(version===requestVersion.current)onError(e);}finally{if(version===requestVersion.current)setAsking(false);}
  }
  function edit(e: Evidence) { requestVersion.current++; setEditing(e); setQuote(e.text); setValue(e.value); setCondition(e.condition); setField(e.field); setExplanation(e.explanation); setConfirmed(e.confirmed); setUnit(e.unit || '');setMetric(e.metric || '');setTopic(e.topic || '');setConsent(false);setAnswer(null);onFocus(e); }
  return <aside className="evidence-panel"><div className="panel-heading"><h2>阅读证据</h2><span className="pill">{evidence.length}</span></div>
    {(selection || editing) ? <div className="evidence-form form-stack">
      <div className="eyebrow">{editing ? `修订证据 · 第 ${editing.revision} 版` : `新证据 · PDF 第 ${selection!.page} 页`}</div>
      {currentSource?.crop && <figure className="crop-preview"><img alt="待保存的本地裁图" src={currentSource.crop}/><figcaption>PNG 选区仅保存在本机；不会自动发送给模型。</figcaption></figure>}
      <label>原文片段<textarea aria-label="原文片段" rows={4} value={quote} onChange={e => { requestVersion.current++; setQuote(e.target.value); setExplanation(''); setConsent(false);setAsking(false); }} placeholder="框选无文字区域时，请手工填写原文或图表描述"/></label>
      <div className="button-row"><button className="secondary small" disabled={!quote.trim() || aiBusy} onClick={() => explain('translate')}>翻译选区</button><button className="secondary small" disabled={!quote.trim() || aiBusy} onClick={() => explain('explain')}>解释选区</button></div>
      <p className="hint">{aiBusy ? '模型正在处理选区…' : settings?.model ? `点选解释会将上方片段发送到 ${settings.baseUrl}，模型 ${settings.model}。` : '翻译与解释需要先在模型设置中配置；证据保存可离线使用。'}</p>
      {explanation && <div className="ai-note"><div className="eyebrow">AI 辅助说明 · 待核对</div><p>{explanation}</p></div>}
      <div className="eyebrow">人工定稿 · 独立保存</div>
      <label>比较字段<select value={field} onChange={e => setField(e.target.value as FieldKey)}>{fieldLabels.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}</select></label>
      <label>证据结论<textarea aria-label="证据结论" value={value} onChange={e => setValue(e.target.value)} rows={3} placeholder="用自己的话写下这段证据支持的事实"/></label>
      <label>实验条件<input aria-label="实验条件" value={condition} onChange={e => setCondition(e.target.value)} placeholder="数据集、指标口径、单位与限定条件"/></label>
      <div className="evidence-metadata"><label>指标口径<input aria-label="证据指标" value={metric} onChange={e=>setMetric(e.target.value)}/></label><label>单位<input aria-label="证据单位" value={unit} onChange={e=>setUnit(e.target.value)}/></label><label>主题<input aria-label="证据主题" value={topic} onChange={e=>setTopic(e.target.value)}/></label></div>
      <label className="check-label"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/>我已核对原文和结论</label>
      <button className="primary" disabled={busy || !quote.trim() || !value.trim()} onClick={save}>{busy ? '保存中…' : '保存证据'}</button>
    </div> : <div className="selection-help"><Icon name="book" size={30}/><h3>从原文留下依据</h3><p>选择一段文字，或框选公式与图表，把结论和实验条件一起保存。</p><span>解释、比较和综述共享同一份来源。</span></div>}
    <section className="evidence-question form-stack" aria-label="带来源的自定义问答"><h3>向这篇论文提问</h3><label>问题<textarea aria-label="证据问题" rows={2} value={question} onChange={e=>{requestVersion.current++;setQuestion(e.target.value);setConsent(false);setAsking(false);}} placeholder="这个结论依据是什么？或某个符号表示什么？"/></label><label>用途<select aria-label="问答用途" value={purpose} onChange={e=>{requestVersion.current++;setPurpose(e.target.value as 'answer'|'symbol');setConsent(false);setAsking(false);}}><option value="answer">基于原文回答</option><option value="symbol">公式与符号解释</option></select></label><p className="hint">{selection || editing ? '本次发送：上方原文片段、页码与问题。' : `本次发送：从这篇论文的 ${document.pages.length} 页解析文字中按问题检索的原始片段（最多 12,000 字符）与问题；可能不足以覆盖全部相关证据。`}目标：{settings?.baseUrl || '请先配置模型'} · {settings?.model || '未配置'}。裁图不参与发送。</p><label className="check-label"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>确认发送本次问答的原文与问题</label><button className="secondary" disabled={!question.trim() || !consent || asking || !settings?.model || (!!currentSource && !quote.trim())} onClick={ask}>{asking?'回答中…':'提交证据问答'}</button>{answer && <div className="ai-note"><div className="eyebrow">AI 回答 · 待核对</div><p>{answer.answer}</p>{!!answer.background?.length && <><h4>背景知识 · 与原文依据分开</h4><p>{Array.isArray(answer.background)?answer.background.join('\n'):answer.background}</p></>}<details open><summary>原始来源（{answer.sourceIds.length}）</summary>{answer.sourceIds.map(id=><button key={id} className="source-link" onClick={()=>onQuestionSource(id,answer.sources?.find(s=>s.id===id))}>{id}</button>)}</details><p className="hint">本次引用 {answer.sourceIds.length} 处原始来源；检索范围 {answer.retrieved ?? answer.sources?.length ?? "未知"} / {answer.totalSources ?? "未知"} 个片段。</p><p className="hint">记录费用 ${answer.cost.toFixed(6)}；用量：输入 {answer.usage?.prompt_tokens ?? answer.usage?.inputTokens ?? '未知'} / 输出 {answer.usage?.completion_tokens ?? answer.usage?.outputTokens ?? '未知'} tokens。</p><p className="hint">回答不会覆盖上方人工结论；缺少来源时须保留证据不足。</p></div>}<details className="answer-history"><summary>独立问答历史（{answers.length}）</summary>{answers.map((saved,index)=><button className="text-button" key={saved.id || index} onClick={()=>setAnswer(saved)}>{saved.question || "查看回答"} · ${saved.cost.toFixed(6)}</button>)}</details></section>
    <div className="evidence-list">{evidence.map(e => <article className="evidence-card" key={e.id}>
      <div className="card-meta"><span>{fieldLabels.find(f => f.key === e.field)?.label} · PDF 第 {e.page} 页{e.pageLabel ? ` · 印刷页 ${e.pageLabel}`:''}</span><span className={`pill ${e.confirmed ? 'green' : ''}`}>{e.confirmed ? '用户确认' : '待确认'}</span></div>
      <p className="evidence-value">{e.value}</p>{e.condition && <p className="hint">{e.condition}</p>}
      <div className="button-row"><button className="text-button" onClick={() => onFocus(e)}>回到原文</button><button className="text-button" onClick={() => edit(e)}>修订</button><button className="text-button danger-text" onClick={async () => { try { await api.deleteEvidence(e.id); await onSave(); } catch (error) { onError(error); } }}>移除</button></div>
      {(e.history?.length ?? 0) > 1 && <details className="history"><summary>修订历史（{e.history!.length}）</summary>{e.history!.map(v => <p key={v.revision}>第 {v.revision} 版：{v.value}</p>)}</details>}
    </article>)}</div>
  </aside>;
}
