import { getDocument, GlobalWorkerOptions, type PDFDocumentLoadingTask, type PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { api } from './bridge';

GlobalWorkerOptions.workerSrc = workerUrl;

type Entry = { id: string; promise: Promise<PDFDocumentProxy>; task?: PDFDocumentLoadingTask; users: number; cached: boolean; destroyed: boolean };
const resident = new Map<string, Entry>();
const cache = new Map<string, Entry>();
const CACHE_SIZE = 2;

function dispose(entry: Entry) {
  if (entry.destroyed || entry.users > 0 || entry.cached) return;
  entry.destroyed = true;
  if (resident.get(entry.id) === entry) resident.delete(entry.id);
  // Active readers and extraction jobs hold users > 0. Never destroy their worker.
  if (entry.task) void entry.task.destroy().catch(() => {});
}

function touch(entry: Entry) {
  entry.cached = true;
  cache.delete(entry.id);
  cache.set(entry.id, entry);
  while (cache.size > CACHE_SIZE) {
    const [id, evicted] = cache.entries().next().value!;
    cache.delete(id);
    evicted.cached = false;
    dispose(evicted);
  }
}

function getEntry(id: string): Entry {
  if (!id) throw new Error('文档标识无效。');
  const existing = resident.get(id);
  if (existing && !existing.destroyed) {
    touch(existing);
    return existing;
  }
  const entry: Entry = { id, promise: undefined as unknown as Promise<PDFDocumentProxy>, users: 0, cached: false, destroyed: false };
  resident.set(id, entry);
  entry.promise = (async () => {
    const bytes = await api.readPdf(id);
    if (entry.destroyed) throw new Error('文档加载已取消。');
    // The PDF worker transfers this buffer; keep the IPC-owned bytes independent.
    entry.task = getDocument({ data: bytes.slice(), useWorkerFetch: false, disableAutoFetch: true,
      cMapUrl: new URL('pdf-assets/cmaps/',window.location.href).href, cMapPacked: true,
      standardFontDataUrl: new URL('pdf-assets/standard_fonts/',window.location.href).href,
      wasmUrl: new URL('pdf-assets/wasm/',window.location.href).href,
      iccUrl: new URL('pdf-assets/iccs/',window.location.href).href,
    });
    return entry.task.promise;
  })().catch(error => {
    if (cache.get(id) === entry) cache.delete(id);
    entry.cached = false;
    if (resident.get(id) === entry) resident.delete(id);
    if (entry.task) void entry.task.destroy().catch(() => {});
    entry.destroyed = true;
    throw error;
  });
  touch(entry);
  return entry;
}

function releaseEntry(entry: Entry) {
  entry.users = Math.max(0, entry.users - 1);
  dispose(entry);
}

/** Long-lived consumers must hold this lease until rendering/extraction has stopped.
 * At most two entries stay cached. Evicted entries still in use are disposed on release.
 */
export async function acquirePdf(id: string): Promise<{ pdf: PDFDocumentProxy; release: () => void }> {
  const entry = getEntry(id);
  entry.users += 1;
  try {
    const pdf = await entry.promise;
    touch(entry);
    let released = false;
    return { pdf, release: () => { if (!released) { released = true; releaseEntry(entry); } } };
  } catch (error) {
    releaseEntry(entry);
    throw error;
  }
}

/** One-off access. Readers and asynchronous page consumers use acquirePdf instead. */
export async function loadPdf(id: string): Promise<PDFDocumentProxy> {
  const lease = await acquirePdf(id);
  const pdf = lease.pdf;
  lease.release();
  return pdf;
}

export async function extractPages(id: string, onProgress?: (completed: number, total: number) => void): Promise<{ pageCount: number; pages: { page: number; label?: string; text: string }[] }> {
  const lease = await acquirePdf(id);
  try {
    const pages: { page: number; label?: string; text: string }[] = [];
    const labels = await lease.pdf.getPageLabels();
    for (let number = 1; number <= lease.pdf.numPages; number += 1) {
      const page = await lease.pdf.getPage(number);
      const content = await page.getTextContent();
      const text = content.items.map(item => 'str' in item ? `${item.str}${item.hasEOL ? '\n' : ' '}` : '').join('').trim();
      pages.push({ page: number, text, ...(labels?.[number - 1] ? { label: labels[number - 1] } : {}) });
      onProgress?.(number, lease.pdf.numPages);
    }
    return { pageCount: lease.pdf.numPages, pages };
  } finally { lease.release(); }
}
