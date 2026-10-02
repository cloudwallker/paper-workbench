import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { TextLayer, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import { acquirePdf } from '../pdf';
import { api } from '../bridge';
import { clampPage, fromNormalizedRect, toNormalizedRect, unionRects, type NormalizedRect } from '../pdf-geometry';
import type { PaperDocument, SelectionSource, PaperApi } from '../types';
import './PaperReader.css';

type Focus = { page: number; rect?: NormalizedRect; text?: string } | null;
type Props = { document: PaperDocument | null; focus: Focus; onSelection: (selection: SelectionSource) => void };
type Loaded = { id: string; pdf: PDFDocumentProxy; release: () => void };
type Ready = { id: string; page: number; width: number; height: number };
type Drag = { x: number; y: number; pointerId: number };

function selectedText(layer: HTMLDivElement, page: DOMRect) {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount || !layer.contains(selection.anchorNode) || !layer.contains(selection.focusNode)) return null;
  const text = selection.toString().trim();
  if (!text) return null;
  const rects = Array.from(selection.getRangeAt(0).getClientRects()).map(rect => toNormalizedRect(rect, page)).filter((rect): rect is NormalizedRect => rect !== null);
  const rect = unionRects(rects);
  return rect ? { text, rect } : null;
}

function textInsideRegion(layer: HTMLDivElement, rect: NormalizedRect, page: DOMRect) {
  const area = fromNormalizedRect(rect, page.width, page.height);
  const bounds = { left: page.left + area.left, top: page.top + area.top, right: page.left + area.left + area.width, bottom: page.top + area.top + area.height };
  const walker = window.document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  const range = window.document.createRange();
  const fragments: string[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.textContent || '';
    range.selectNodeContents(node);
    const block = range.getBoundingClientRect();
    if (block.right <= bounds.left || block.left >= bounds.right || block.bottom <= bounds.top || block.top >= bounds.bottom) continue;
    if (block.left >= bounds.left && block.right <= bounds.right && block.top >= bounds.top && block.bottom <= bounds.bottom) { fragments.push(value); continue; }
    let fragment = '';
    // Partially included text runs are measured character by character rather
    // than expanding the source text to an entire line outside the chosen box.
    for (let offset = 0; offset < value.length;) {
      const length = (value.codePointAt(offset) || 0) > 0xffff ? 2 : 1;
      range.setStart(node, offset);
      range.setEnd(node, offset + length);
      const box = range.getBoundingClientRect();
      const x = (box.left + box.right) / 2;
      const y = (box.top + box.bottom) / 2;
      if (x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom) fragment += value.slice(offset, offset + length);
      offset += length;
    }
    if (fragment) fragments.push(fragment);
  }
  return fragments.join(' ').trim();
}

function findTextRegion(layer: HTMLDivElement, value: string, page: DOMRect): NormalizedRect | null {
  const target = value.trim();
  if (!target) return null;
  const hits: { node: Node; offset: number }[] = [];
  const walker = window.document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const content = node.textContent || '';
    for (let offset = content.indexOf(target); offset >= 0; offset = content.indexOf(target, offset + 1)) hits.push({ node, offset });
  }
  // A repeated passage or a fragment spanning multiple runs has no guessed box.
  if (hits.length !== 1) return null;
  const range = window.document.createRange();
  range.setStart(hits[0].node, hits[0].offset);
  range.setEnd(hits[0].node, hits[0].offset + target.length);
  return unionRects(Array.from(range.getClientRects()).map(rect => toNormalizedRect(rect, page)).filter((rect): rect is NormalizedRect => rect !== null));
}

export default function PaperReader({ document: paper, focus: externalFocus, onSelection }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const highlightRef = useRef<HTMLDivElement>(null);
  const renderQueue = useRef<Promise<void>>(Promise.resolve());
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const dragRef = useRef<Drag | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [page, setPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [zoom, setZoom] = useState(1);
  const [availableWidth, setAvailableWidth] = useState(700);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [ready, setReady] = useState<Ready | null>(null);
  const [loading, setLoading] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [error, setError] = useState('');
  const [mode, setMode] = useState<'text' | 'area'>('text');
  const [dragRect, setDragRect] = useState<NormalizedRect | null>(null);
  const [selectionRect, setSelectionRect] = useState<NormalizedRect | null>(null);
  const [focusRect, setFocusRect] = useState<NormalizedRect | null>(null);
  const [focusNotice, setFocusNotice] = useState('');
  const [search, setSearch] = useState(''), [searching, setSearching] = useState(false);
  const [hits, setHits] = useState<Awaited<ReturnType<PaperApi['searchDocument']>>>([]);
  const [searched, setSearched] = useState(false), [searchFocus, setSearchFocus] = useState<Focus>(null);
  const [labels, setLabels] = useState<string[] | null>(null);
  const searchVersion = useRef(0);
  const focus = searchFocus || externalFocus;
  const pageLabel = paper?.pages.find(p => p.page === page)?.label || labels?.[page - 1];
  const pageCount = loaded && loaded.id === paper?.id ? loaded.pdf.numPages : paper?.pageCount || 0;
  const usable = ready?.id === paper?.id && ready?.page === page && !rendering;

  useEffect(() => {
    let cancelled = false;
    let current: Loaded | null = null;
    setLoaded(null);
    setReady(null);
    setSize({ width: 0, height: 0 });
    setSelectionRect(null);
    setFocusRect(null);
    setFocusNotice('');
    setRendering(false);
    setError('');
    setMode('text');
    searchVersion.current++; setHits([]); setSearch(''); setSearched(false); setSearchFocus(null); setLabels(null);
    setZoom(1);
    if (!paper) { setLoading(false); return; }
    setLoading(true);
    void acquirePdf(paper.id).then(lease => {
      if (cancelled) { lease.release(); return; }
      current = { id: paper.id, ...lease };
      setLoaded(current);
      void lease.pdf.getPageLabels().then(value => { if (!cancelled) setLabels(value); }).catch(() => {});
      const requested = focus && Number.isInteger(focus.page) && focus.page >= 1 && focus.page <= lease.pdf.numPages ? focus.page : paper.readPage;
      setPage(clampPage(requested ?? 1, lease.pdf.numPages));
      setLoading(false);
    }).catch(() => { if (!cancelled) { setLoading(false); setError('无法打开此 PDF。请检查文件是否损坏或需要密码。'); } });
    return () => {
      cancelled = true;
      if (current) {
        const lease = current;
        // Cleanup of the render effect cancels its work. Release after the
        // queued canvas/text work settles, including getPage/getTextContent.
        void renderQueue.current.finally(() => lease.release());
      }
    };
    // The saved position is read only on document change; metadata updates
    // must not snap a reader back to a previously persisted page.
  }, [paper?.id]);
  useEffect(() => { setSearchFocus(null); }, [externalFocus]);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    const update = () => setAvailableWidth(Math.max(200, container.clientWidth - 48));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(container);
    return () => observer.disconnect();
  }, [paper?.id]);

  useEffect(() => {
    setPageInput(String(page));
    setSelectionRect(null);
    setFocusRect(null);
    setFocusNotice('');
    setDragRect(null);
    dragRef.current = null;
    if (!loaded || loaded.id !== paper?.id) return;
    const control: { cancelled: boolean; task: RenderTask | null; layer: TextLayer | null } = { cancelled: false, task: null, layer: null };
    setRendering(true);
    setReady(null);
    setError('');
    renderQueue.current = renderQueue.current.catch(() => {}).then(async () => {
      if (control.cancelled) return;
      const pdfPage = await loaded.pdf.getPage(page);
      if (control.cancelled) return;
      const canvas = canvasRef.current;
      const layer = textRef.current;
      if (!canvas || !layer) return;
      const base = pdfPage.getViewport({ scale: 1 });
      const scale = Math.max(0.05, availableWidth / base.width) * zoom;
      const viewport = pdfPage.getViewport({ scale }); // includes native page.rotate
      const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(16_000_000 / (viewport.width * viewport.height)), 8192 / viewport.width, 8192 / viewport.height);
      // This happens only after the previous RenderTask has settled. There
      // is never more than one PDF.js render using this canvas.
      canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
      canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      layer.replaceChildren();
      layer.style.setProperty('--total-scale-factor', String(scale * pdfPage.userUnit));
      setSize({ width: viewport.width, height: viewport.height });
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas unavailable');
      control.task = pdfPage.render({ canvas, canvasContext: context, viewport, transform: [ratio, 0, 0, ratio, 0, 0] });
      await control.task.promise;
      if (control.cancelled) return;
      const content = await pdfPage.getTextContent();
      if (control.cancelled) return;
      control.layer = new TextLayer({ textContentSource: content, container: layer, viewport });
      await control.layer.render();
      if (control.cancelled) return;
      setReady({ id: loaded.id, page, width: viewport.width, height: viewport.height });
      setRendering(false);
      saveQueue.current = saveQueue.current.catch(() => {}).then(() => api.setReadPage(loaded.id, page)).catch(() => {});
    }).catch(() => {
      if (!control.cancelled) { setRendering(false); setError('此页渲染失败，请尝试切换页面或重新打开文档。'); }
    });
    return () => { control.cancelled = true; control.task?.cancel(); control.layer?.cancel(); };
  }, [loaded, paper?.id, page, zoom, availableWidth]);

  useEffect(() => {
    setFocusRect(null);
    setFocusNotice('');
    if (focus && loaded && loaded.id === paper?.id) {
      if (Number.isInteger(focus.page) && focus.page >= 1 && focus.page <= loaded.pdf.numPages) setPage(focus.page);
      else setFocusNotice('来源页码超出文件范围，未猜测页面位置。');
    }
  }, [focus, loaded, paper?.id]);

  useEffect(() => {
    if (!focus || !ready || ready.id !== paper?.id || ready.page !== focus.page || !pageRef.current || !textRef.current) return;
    if (focus.rect) {
      try { fromNormalizedRect(focus.rect, ready.width, ready.height); setFocusRect(focus.rect); }
      catch { setFocusNotice('此来源区域无效，已打开原页。'); }
    } else if (focus.text) {
      const rect = findTextRegion(textRef.current, focus.text, pageRef.current.getBoundingClientRect());
      setFocusRect(rect);
      if (!rect) setFocusNotice('片段未能唯一定位，已打开原页。');
    }
    scrollRef.current?.scrollTo({ top: 0, behavior: 'instant' });
  }, [focus, ready, paper?.id]);

  useEffect(() => {
    if (focusRect) highlightRef.current?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
  }, [focusRect, ready]);

  const changePage = (number: number) => { if (pageCount) setPage(clampPage(number, pageCount)); };
  const areaAt = (event: PointerEvent<HTMLDivElement>): NormalizedRect | null => {
    const start = dragRef.current;
    const box = pageRef.current?.getBoundingClientRect();
    return start && box ? toNormalizedRect({ left: start.x, top: start.y, right: event.clientX, bottom: event.clientY }, box) : null;
  };
  const captureText = () => {
    if (!usable || !paper || !pageRef.current || !textRef.current) return;
    const selection = selectedText(textRef.current, pageRef.current.getBoundingClientRect());
    if (selection) { setSelectionRect(selection.rect); onSelection({ documentId: paper.id, page, pageLabel, parseVersion: paper.parseVersion, ...selection }); }
  };
  const pointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (mode !== 'area' || !usable || event.button !== 0) return;
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    dragRef.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragRect(null);
  };
  const pointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (mode === 'text') { captureText(); return; }
    const rect = areaAt(event);
    const box = pageRef.current?.getBoundingClientRect();
    const start = dragRef.current;
    dragRef.current = null;
    setDragRect(null);
    if (start && event.currentTarget.hasPointerCapture(start.pointerId)) event.currentTarget.releasePointerCapture(start.pointerId);
    if (!usable || !paper || !rect || !box || !textRef.current || (rect[2] - rect[0]) * box.width < 3 || (rect[3] - rect[1]) * box.height < 3) return;
    setSelectionRect(rect);
    const canvas = canvasRef.current;
    let crop: string | undefined;
    if (canvas) {
      const cut = window.document.createElement('canvas');
      const x = Math.floor(rect[0] * canvas.width), y = Math.floor(rect[1] * canvas.height);
      cut.width = Math.max(1, Math.min(canvas.width - x, Math.ceil((rect[2] - rect[0]) * canvas.width)));
      cut.height = Math.max(1, Math.min(canvas.height - y, Math.ceil((rect[3] - rect[1]) * canvas.height)));
      cut.getContext('2d')?.drawImage(canvas, x, y, cut.width, cut.height, 0, 0, cut.width, cut.height);
      crop = cut.toDataURL('image/png');
    }
    onSelection({ documentId: paper.id, page, pageLabel, parseVersion: paper.parseVersion, rect, crop, text: textInsideRegion(textRef.current, rect, box) });
  };
  const overlayStyle = (rect: NormalizedRect): CSSProperties => fromNormalizedRect(rect, size.width, size.height);

  if (!paper) return <section className="paper-reader paper-reader-empty"><p>选择一篇论文，打开原版 PDF。</p></section>;
  return <section className="paper-reader" aria-label="原版 PDF 阅读器">
    <div className="paper-reader-toolbar">
      <button type="button" onClick={() => changePage(page - 1)} disabled={!loaded || page <= 1}>上一页</button>
      <form onSubmit={event => { event.preventDefault(); changePage(Number(pageInput)); }}>
        <input aria-label="页码" type="number" min="1" max={pageCount || 1} value={pageInput} onChange={event => setPageInput(event.target.value)} disabled={!loaded} />
        <span>/ {pageCount || '—'}</span>
      </form>
      <button type="button" onClick={() => changePage(page + 1)} disabled={!loaded || page >= pageCount}>下一页</button>
      {pageLabel && <span className="paper-reader-page-label">印刷页 {pageLabel}</span>}
      <span className="paper-reader-toolbar-divider" />
      <button type="button" aria-label="缩小" onClick={() => setZoom(value => Math.max(0.4, +(value - 0.2).toFixed(2)))} disabled={!loaded || zoom <= 0.4}>−</button>
      <span className="paper-reader-zoom">{Math.round(zoom * 100)}%</span>
      <button type="button" aria-label="放大" onClick={() => setZoom(value => Math.min(3, +(value + 0.2).toFixed(2)))} disabled={!loaded || zoom >= 3}>+</button>
      <button type="button" onClick={() => setZoom(1)} disabled={!loaded}>适宽</button>
      <span className="paper-reader-toolbar-divider" />
      <button type="button" aria-pressed={mode === 'text'} onClick={() => setMode('text')}>选文字</button>
      <button type="button" aria-pressed={mode === 'area'} onClick={() => { setMode('area'); window.getSelection()?.removeAllRanges(); }}>框选区域</button>
    </div>
    <form className="reader-search" onSubmit={async event => {
      event.preventDefault(); const version = ++searchVersion.current; setSearching(true); setError('');
      try { const found = await api.searchDocument(paper.id, search.trim()); if (version === searchVersion.current) { setHits(found); setSearched(true); } }
      catch (e) { if (version === searchVersion.current) setError(e instanceof Error ? e.message : '全文检索失败'); }
      finally { if (version === searchVersion.current) setSearching(false); }
    }}><input aria-label="全文检索" value={search} onChange={e => { searchVersion.current++; setSearch(e.target.value); setSearching(false); setSearched(false); setHits([]); }} placeholder="在这篇论文的解析全文中查找"/><button className="secondary small" disabled={!search.trim() || searching}>{searching ? '查找中…' : '查找全文'}</button></form>
    {searched && <div className="reader-search-results" aria-label="全文检索结果"><p className="hint">{hits.length} 处命中；点击回到原页。命中数不代表文献覆盖率。</p>{hits.map((hit, index) => <button key={`${hit.page}:${hit.offset}:${index}`} onClick={() => { setSearchFocus({page: hit.page, text: search.trim()}); changePage(hit.page); }}><strong>PDF 第 {hit.page} 页{hit.label ? ` · 印刷页 ${hit.label}` : ''}</strong><span>{hit.text}</span></button>)}</div>}
    <div className="paper-reader-scroll" ref={scrollRef}>
      {loading && <p className="paper-reader-status" role="status">正在打开原版 PDF…</p>}
      {error && <p className="paper-reader-status paper-reader-error" role="alert">{error}</p>}
      <div className={`paper-reader-page${mode === 'area' ? ' paper-reader-area-mode' : ''}`} ref={pageRef} style={{ width: size.width || undefined, height: size.height || undefined, visibility: loaded ? 'visible' : 'hidden' }} onPointerDown={pointerDown} onPointerMove={event => { if (dragRef.current) setDragRect(areaAt(event)); }} onPointerUp={pointerUp} onPointerCancel={() => { dragRef.current = null; setDragRect(null); }} onKeyUp={captureText}>
        <canvas ref={canvasRef} aria-label={`原文第 ${page} 页`} />
        <div ref={textRef} className="paper-reader-text-layer" />
        {size.width > 0 && selectionRect && <div className="paper-reader-selection-mark" style={overlayStyle(selectionRect)} />}
        {size.width > 0 && focusRect && <div ref={highlightRef} className="paper-reader-focus-mark" style={overlayStyle(focusRect)} />}
        {size.width > 0 && dragRect && <div className="paper-reader-drag-mark" style={overlayStyle(dragRect)} />}
      </div>
    </div>
    <div className="paper-reader-hint" role="status">{rendering ? '正在渲染页面…' : focusNotice || (mode === 'area' ? '拖动框选公式或图表；没有文字的区域可在侧栏补充。' : '拖动选择原文，侧栏可翻译、解释或保存证据。')}</div>
  </section>;
}
