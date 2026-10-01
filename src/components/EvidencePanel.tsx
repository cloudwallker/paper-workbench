import { useEffect, useRef, useState } from 'react';
import { api } from '../bridge';
import type { Evidence, FieldKey, PaperDocument, SelectionSource } from '../types';
import { fieldLabels, Icon } from './Ui';

export default function EvidencePanel({ document, selection, evidence, onSave, onFocus, onError, settings }: {
  document: PaperDocument; selection: SelectionSource | null; evidence: Evidence[]; onSave: () => Promise<void>;
  onFocus: (evidence: Evidence) => void; onError: (error: unknown) => void; settings: { model: string; baseUrl: string } | null;
}) {
  const [field, setField] = useState<FieldKey>('method');
  const [value, setValue] = useState(''), [condition, setCondition] = useState('');
  const [quote, setQuote] = useState(''), [explanation, setExplanation] = useState('');
  const [confirmed, setConfirmed] = useState(true), [editing, setEditing] = useState<Evidence | null>(null);
  const [busy, setBusy] = useState(false), [aiBusy, setAiBusy] = useState(false);
  const requestVersion = useRef(0);
  useEffect(() => { requestVersion.current++; setEditing(null); setQuote(selection?.text ?? ''); setValue(''); setCondition(''); setExplanation(''); }, [selection, document.id]);
  useEffect(() => { if (editing && !evidence.some(e => e.id === editing.id)) { requestVersion.current++; setEditing(null); setValue(''); setCondition(''); setExplanation(''); } }, [evidence,editing]);
  async function save() {
    const source = editing ?? selection;
    if (!source) return;
    setBusy(true);
    try {
      await api.saveEvidence({ ...(editing ? { id: editing.id } : {}), documentId: document.id, page: source.page, rect: source.rect,
        text: quote, field, value, condition, confirmed, explanation });
      await onSave(); setEditing(null); setValue(''); setCondition('');
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  async function explain(purpose: 'translate' | 'explain') {
    const version = requestVersion.current; setAiBusy(true);
    try { const result = await api.explain(quote, purpose); if (version === requestVersion.current) setExplanation(result.text + `\n\n本次费用（配置单价）：$${result.cost.toFixed(6)}`); }
    catch (e) { onError(e); } finally { setAiBusy(false); }
  }
  function edit(e: Evidence) { requestVersion.current++; setEditing(e); setQuote(e.text); setValue(e.value); setCondition(e.condition); setField(e.field); setExplanation(e.explanation); setConfirmed(e.confirmed); onFocus(e); }
  return <aside className="evidence-panel"><div className="panel-heading"><h2>阅读证据</h2><span className="pill">{evidence.length}</span></div>
    {(selection || editing) ? <div className="evidence-form form-stack">
      <div className="eyebrow">{editing ? `修订证据 · 第 ${editing.revision} 版` : `新证据 · PDF 第 ${selection!.page} 页`}</div>
      <label>原文片段<textarea aria-label="原文片段" rows={4} value={quote} onChange={e => { requestVersion.current++; setQuote(e.target.value); setExplanation(''); }} placeholder="框选无文字区域时，请手工填写原文或图表描述"/></label>
      <div className="button-row"><button className="secondary small" disabled={!quote.trim() || aiBusy} onClick={() => explain('translate')}>翻译选区</button><button className="secondary small" disabled={!quote.trim() || aiBusy} onClick={() => explain('explain')}>解释选区</button></div>
      <p className="hint">{aiBusy ? '模型正在处理选区…' : settings?.model ? `点选解释会将上方片段发送到 ${settings.baseUrl}，模型 ${settings.model}。` : '翻译与解释需要先在模型设置中配置；证据保存可离线使用。'}</p>
      {explanation && <div className="ai-note"><div className="eyebrow">AI 辅助说明 · 待核对</div><p>{explanation}</p></div>}
      <label>比较字段<select value={field} onChange={e => setField(e.target.value as FieldKey)}>{fieldLabels.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}</select></label>
      <label>证据结论<textarea aria-label="证据结论" value={value} onChange={e => setValue(e.target.value)} rows={3} placeholder="用自己的话写下这段证据支持的事实"/></label>
      <label>实验条件<input aria-label="实验条件" value={condition} onChange={e => setCondition(e.target.value)} placeholder="数据集、指标口径、单位与限定条件"/></label>
      <label className="check-label"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/>我已核对原文和结论</label>
      <button className="primary" disabled={busy || !quote.trim() || !value.trim()} onClick={save}>{busy ? '保存中…' : '保存证据'}</button>
    </div> : <div className="selection-help"><Icon name="book" size={30}/><h3>从原文留下依据</h3><p>选择一段文字，或框选公式与图表，把结论和实验条件一起保存。</p><span>解释、比较和综述共享同一份来源。</span></div>}
    <div className="evidence-list">{evidence.map(e => <article className="evidence-card" key={e.id}>
      <div className="card-meta"><span>{fieldLabels.find(f => f.key === e.field)?.label} · 第 {e.page} 页</span><span className={`pill ${e.confirmed ? 'green' : ''}`}>{e.confirmed ? '用户确认' : '待确认'}</span></div>
      <p className="evidence-value">{e.value}</p>{e.condition && <p className="hint">{e.condition}</p>}
      <div className="button-row"><button className="text-button" onClick={() => onFocus(e)}>回到原文</button><button className="text-button" onClick={() => edit(e)}>修订</button><button className="text-button danger-text" onClick={async () => { try { await api.deleteEvidence(e.id); await onSave(); } catch (error) { onError(error); } }}>移除</button></div>
      {(e.history?.length ?? 0) > 1 && <details className="history"><summary>修订历史（{e.history!.length}）</summary>{e.history!.map(v => <p key={v.revision}>第 {v.revision} 版：{v.value}</p>)}</details>}
    </article>)}</div>
  </aside>;
}
