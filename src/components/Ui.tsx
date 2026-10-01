import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

export function Icon({ name, size = 20 }: { name: string; size?: number }) {
  const paths: Record<string, ReactNode> = {
    book: <><path d="M12 5c-3-2-6-2-9-1v15c3-1 6-1 9 1 3-2 6-2 9-1V4c-3-1-6-1-9 1Z"/><path d="M12 5v15"/></>,
    folder: <path d="M3 7V5a1 1 0 0 1 1-1h6l2 3h8a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z"/>,
    queue: <><path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3" cy="6" r="1"/><circle cx="3" cy="12" r="1"/><circle cx="3" cy="18" r="1"/></>,
    settings: <><circle cx="12" cy="12" r="4"/><path d="m10 2-1 3-3 1-3-1-2 4 2 2v3l-2 2 2 4 3-1 3 1 1 3h4l1-3 3-1 3 1 2-4-2-2v-3l2-2-2-4-3 1-3-1-1-3Z"/></>,
    plus: <path d="M12 4v16M4 12h16"/>,
    arrow: <path d="m9 5 7 7-7 7"/>,
    upload: <><path d="M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5"/></>,
    file: <><path d="M5 2h9l5 5v15H5Z"/><path d="M14 2v6h5M8 13h8M8 17h6"/></>,
    search: <><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></>,
    check: <path d="m4 12 5 5L20 6"/>,
    close: <path d="m5 5 14 14M19 5 5 19"/>
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] ?? paths.file}</svg>;
}

export function Modal({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('input,button,select,textarea')?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
      if (e.key === 'Tab') {
        const nodes = ref.current?.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),select,textarea,a[href]');
        if (!nodes?.length) return;
        const first = nodes[0], last = nodes[nodes.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); previous?.focus(); };
  }, []);
  return <div className="modal-shade" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}><div ref={ref} className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
    <div className="modal-header"><h2>{title}</h2><button className="icon-button" onClick={onClose} aria-label="关闭窗口"><Icon name="close"/></button></div>{children}
  </div></div>;
}

export function Pagination({ total, offset, size = 40, onChange }: { total: number; offset: number; size?: number; onChange: (offset: number) => void }) {
  return <div className="pagination"><span>{total ? `${offset + 1}–${Math.min(offset + size, total)} / ${total}` : '0 条'}</span><div><button className="secondary small" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset-size))}>上一页</button><button className="secondary small" disabled={offset + size >= total} onClick={() => onChange(offset+size)}>下一页</button></div></div>;
}

export const statusText: Record<string, string> = { pending: '排队中', running: '处理中', paused: '已暂停', cancelled: '已取消', done: '已完成', failed: '有失败项', unknown: '结果未知', obsolete: '输入已修订' };
export const fieldLabels = [{ key: 'question', label: '研究问题' }, { key: 'method', label: '方法' }, { key: 'dataset', label: '数据集' }, { key: 'result', label: '结果' }, { key: 'limitation', label: '局限' }] as const;
