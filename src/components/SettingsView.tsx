import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { api } from '../bridge';
import type { PaperApi, Settings } from '../types';

type Props = { onMessage: (text: string) => void; onError: (error: unknown) => void };
type AppInfo = Awaited<ReturnType<PaperApi['appInfo']>>;
type FormValues = { baseUrl: string; model: string; inputPrice: string; outputPrice: string };
type Status = { text: string; error: boolean };

const emptyForm: FormValues = { baseUrl: '', model: '', inputPrice: '', outputPrice: '' };
const toForm = (settings: Settings): FormValues => ({
  baseUrl: settings.baseUrl,
  model: settings.model,
  inputPrice: String(settings.inputPrice),
  outputPrice: String(settings.outputPrice),
});

export default function SettingsView({ onMessage, onError }: Props) {
  const id = useId();
  const [saved, setSaved] = useState<Settings | null>(null);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [form, setForm] = useState<FormValues>(emptyForm);
  const [apiKey, setApiKey] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [exporting,setExporting]=useState(false);
  const mounted = useRef(false);
  const pending = useRef(false);
  const callbacks = useRef({ onMessage, onError });
  callbacks.current = { onMessage, onError };

  function reportError(error: unknown, secret = '') {
    if (!mounted.current) return;
    let message = error instanceof Error ? error.message : '操作失败，请重试。';
    // 主进程只返回受控错误；再防止新填密钥意外进入页面状态。
    if (secret) message = message.split(secret).join('［密钥已隐藏］');
    setStatus({ text: message || '操作失败，请重试。', error: true });
    callbacks.current.onError(error);
  }

  async function load() {
    if (pending.current) return;
    pending.current = true;
    setLoading(true);
    setStatus(null);
    try {
      const [settingsResult, infoResult] = await Promise.allSettled([api.getSettings(), api.appInfo()]);
      if (!mounted.current) return;
      if (settingsResult.status === 'fulfilled') {
        setSaved(settingsResult.value);
        setForm(toForm(settingsResult.value));
        setApiKey('');
      } else reportError(settingsResult.reason);
      if (infoResult.status === 'fulfilled') setInfo(infoResult.value);
      else reportError(infoResult.reason);
    } finally {
      pending.current = false;
      if (mounted.current) setLoading(false);
    }
  }

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => { mounted.current = false; };
  }, []);

  function update(key: keyof FormValues, value: string) {
    setForm(current => ({ ...current, [key]: value }));
    setStatus(null);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!saved || pending.current) return;
    const inputPrice = Number(form.inputPrice);
    const outputPrice = Number(form.outputPrice);
    if (!form.model.trim()) {
      reportError(new Error('请填写模型名称。'));
      return;
    }
    if (!form.inputPrice.trim() || !form.outputPrice.trim() ||
        !Number.isFinite(inputPrice) || !Number.isFinite(outputPrice) || inputPrice < 0 || outputPrice < 0) {
      reportError(new Error('请输入不小于 0 的有效单价。'));
      return;
    }
    if (apiKey.trim() && saved.encryptionAvailable !== true) {
      reportError(new Error('系统加密不可用，不能保存新密钥；不会回退明文。'));
      return;
    }
    pending.current = true;
    setBusy(true);
    setStatus(null);
    try {
      const result = await api.saveSettings({
        baseUrl: form.baseUrl.trim(), model: form.model.trim(), inputPrice, outputPrice,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      if (!mounted.current) return;
      setSaved(result);
      setForm(toForm(result));
      setApiKey('');
      setStatus({ text: '设置已保存。', error: false });
      callbacks.current.onMessage('设置已保存。');
    } catch (error) { reportError(error, apiKey); }
    finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function clearKey() {
    if (!saved?.hasKey || pending.current) return;
    pending.current = true;
    setBusy(true);
    setStatus(null);
    try {
      // 清除已保存地址的密钥；未保存的表单编辑不参与此次操作。
      const result = await api.saveSettings({ baseUrl: saved.baseUrl, model: saved.model, inputPrice: saved.inputPrice, outputPrice: saved.outputPrice, clearKey: true });
      if (!mounted.current) return;
      setSaved(result);
      setApiKey('');
      setStatus({ text: '已清除该服务的本地密钥。', error: false });
      callbacks.current.onMessage('已清除该服务的本地密钥。');
    } catch (error) { reportError(error, apiKey); }
    finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function exportLocal(kind:'backup'|'diagnostics'){
    setExporting(true);
    try{const result=await(kind==='backup'?api.exportBackup():api.exportDiagnostics());if(!result.cancelled){const message=kind==='backup'?'备份已导出，模型凭据未包含在备份中。':'脱敏诊断已导出，不包含原文、密钥或个人路径。';setStatus({text:message,error:false});callbacks.current.onMessage(message);}}
    catch(error){reportError(error);}finally{if(mounted.current)setExporting(false);}
  }

  const disabled = loading || busy || !saved;
  const encryptionAvailable = saved?.encryptionAvailable === true;
  const zeroRates = !!form.inputPrice.trim() && !!form.outputPrice.trim() && Number(form.inputPrice)===0 && Number(form.outputPrice)===0;

  return <section aria-labelledby={`${id}-title`}>
    <header className="view-header">
      <div><p className="eyebrow">本地与模型</p><h1 id={`${id}-title`}>设置</h1></div>
      <button type="button" className="secondary" disabled={loading || busy} onClick={() => void load()}>
        {loading ? '正在读取…' : '重新加载'}
      </button>
    </header>

    <div className="settings-grid">
      <section className="panel" aria-labelledby={`${id}-model-title`}>
        <h2 id={`${id}-model-title`}>模型服务</h2>
        <p className="hint">使用兼容 OpenAI 的接口。保存配置不会发送论文，也不会验证密钥是否可用。</p>
        <form className="form-stack" onSubmit={save} aria-busy={busy || loading}>
          <label htmlFor={`${id}-url`}>API 基础地址</label>
          <input id={`${id}-url`} type="url" required value={form.baseUrl} disabled={disabled}
            placeholder="https://api.example.com/v1" autoComplete="off"
            aria-describedby={`${id}-url-hint`} onChange={event => update('baseUrl', event.target.value)} />
          <p className="hint" id={`${id}-url-hint`}>使用 HTTPS；本地服务可用 localhost 或 127.0.0.1 的 HTTP 地址。</p>

          <label htmlFor={`${id}-model`}>模型名称</label>
          <input id={`${id}-model`} required value={form.model} disabled={disabled}
            autoComplete="off" placeholder="填写服务提供的模型名称"
            onChange={event => update('model', event.target.value)} />

          <label htmlFor={`${id}-input-price`}>输入单价（美元 / 百万 tokens）</label>
          <input id={`${id}-input-price`} type="number" inputMode="decimal" min="0" step="any" required
            value={form.inputPrice} disabled={disabled} aria-describedby={`${id}-price-hint`}
            onChange={event => update('inputPrice', event.target.value)} />
          <label htmlFor={`${id}-output-price`}>输出单价（美元 / 百万 tokens）</label>
          <input id={`${id}-output-price`} type="number" inputMode="decimal" min="0" step="any" required
            value={form.outputPrice} disabled={disabled} aria-describedby={`${id}-price-hint`}
            onChange={event => update('outputPrice', event.target.value)} />
          <p className="hint" id={`${id}-price-hint`}>单价由你填写，用于费用估计，并非官方现价。填 0 会按零单价计算，不代表服务免费。</p>
          {zeroRates && <p className="notice warning" role="note">输入与输出费率均为 0，供应商账单估算未知。应用会按当前零费率记为 $0，不代表供应商免费；请填写费率或核对供应商账单。</p>}

          <label htmlFor={`${id}-key`}>API 密钥</label>
          <input id={`${id}-key`} type="password" value={apiKey} disabled={disabled || !encryptionAvailable}
            autoComplete="new-password" maxLength={4096} aria-describedby={`${id}-key-hint`}
            placeholder={saved?.hasKey ? '留空保留该服务的已有密钥' : '本地免密服务可留空'}
            onChange={event => { setApiKey(event.target.value); setStatus(null); }} />
          <p className="hint" id={`${id}-key-hint`}>旧密钥不会回显。留空会保留目标地址已存的密钥；填写新密钥会替换该地址的密钥。</p>

          {saved && <div>
            <span className="pill">{saved.hasKey ? '已保存密钥' : '未保存密钥'}</span>
            <p className="hint" style={{ overflowWrap: 'anywhere' }}>对应已保存地址：{saved.baseUrl}</p>
            <button type="button" className="danger" disabled={disabled || !saved.hasKey} onClick={() => void clearKey()}>
              清除已保存服务的密钥
            </button>
          </div>}
          {saved && !encryptionAvailable && <p className="notice" role="note">
            系统凭据加密不可用，不能保存或使用密钥；不会回退明文。仍可保存模型配置，或使用本地免密服务。
          </p>}
          <button type="submit" className="primary" disabled={disabled}>{busy ? '正在保存…' : '保存设置'}</button>
        </form>
        {status && <p className={status.error ? 'notice' : 'hint'} role={status.error ? 'alert' : 'status'}>{status.text}</p>}
      </section>

      <section className="panel" aria-labelledby={`${id}-local-title`}>
        <h2 id={`${id}-local-title`}>本地数据</h2>
        <p><strong>应用版本：</strong>{info?.version ?? (loading ? '正在读取…' : '读取失败')}</p>
        <p><strong>数据目录：</strong></p>
        <p className="hint" style={{ overflowWrap: 'anywhere' }}>{info?.dataDir ?? (loading ? '正在读取…' : '读取失败，请重新加载。')}</p>
        <div className="button-row"><button type="button" className="secondary" disabled={exporting || loading} onClick={()=>void exportLocal('backup')}>导出本地备份</button><button type="button" className="secondary" disabled={exporting || loading} onClick={()=>void exportLocal('diagnostics')}>导出脱敏诊断</button></div>
        <p className="hint">备份包含一致的 SQLite 快照、论文 PDF、证据与任务检查点，不包含模型凭据。恢复时先关闭本应用，再将数据库与 documents 文件夹复制到新的数据目录；重新配置模型密钥。</p>
        <p className="hint">诊断仅导出版本、状态统计与费用账本，方便排查运行问题；不包含论文原文、个人路径或密钥。导出后由你决定是否分享。</p>
        <h2>运行与依赖</h2>
        <p className="hint">便携 Windows 运行包包含 Electron 运行时、PDF.js 本地解析资源与 SQLite；解压到可写目录后使用启动脚本，无需安装 Node.js。首次运行需有可写的数据目录。</p>
        <p className="hint">导入、全文查找、裁图、标签、人工证据与本地比较可以离线使用。问答、符号解释、模型提取和全局综述需要你配置可访问的兼容模型服务。扫描 PDF 的无文字页面暂不含 OCR，需手工补充证据。</p>
        <h2>内容发送边界</h2>
        <p className="hint">PDF、证据和可编辑稿保存在本机。本地解析与整理不调用模型。</p>
        <p className="hint">主动翻译或解释会发送选中文字。证据问答需确认本次原文范围与问题；裁图仅本地保存。确认模型抽取任务后，任务论文的可提取文字会分批发送；全局综述发送已有表格字段、来源标识与中间段落。内容发往你配置的服务，PDF 文件本身不上传。</p>
        <p className="notice">请先核对模型任务的发送预览与费用预算。取消任务无法撤回已经发送的请求，相关费用可能仍会产生。</p>
        <p className="hint">密钥仅由主进程交给指定模型服务，并通过系统凭据加密保存；设置页只读取是否已保存的标记。</p>
      </section>
    </div>
  </section>;
}
