export type NormalizedRect = [number, number, number, number];
export type ClientRectLike = { left: number; top: number; right: number; bottom: number };
export type PageBox = { left: number; top: number; width: number; height: number };

function dimensions(width: number, height: number) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) throw new RangeError('页面尺寸无效。');
}

function validRect(rect: NormalizedRect) {
  if (rect.length !== 4 || rect.some(value => !Number.isFinite(value) || value < 0 || value > 1) || rect[2] <= rect[0] || rect[3] <= rect[1]) throw new RangeError('选区坐标无效。');
}

/** Coordinates are relative to the displayed page WITH the PDF's native rotation.
 * No user rotation is applied in v1. A future manual rotation must transform saved anchors.
 */
export function toNormalizedRect(rect: ClientRectLike, page: PageBox): NormalizedRect | null {
  dimensions(page.width, page.height);
  if (![rect.left, rect.top, rect.right, rect.bottom, page.left, page.top].every(Number.isFinite)) throw new RangeError('选区坐标无效。');
  const x0 = Math.max(page.left, Math.min(rect.left, rect.right));
  const y0 = Math.max(page.top, Math.min(rect.top, rect.bottom));
  const x1 = Math.min(page.left + page.width, Math.max(rect.left, rect.right));
  const y1 = Math.min(page.top + page.height, Math.max(rect.top, rect.bottom));
  if (x1 <= x0 || y1 <= y0) return null;
  return [(x0 - page.left) / page.width, (y0 - page.top) / page.height, (x1 - page.left) / page.width, (y1 - page.top) / page.height];
}

export function fromNormalizedRect(rect: NormalizedRect, width: number, height: number) {
  dimensions(width, height);
  validRect(rect);
  return { left: rect[0] * width, top: rect[1] * height, width: rect[2] * width - rect[0] * width, height: rect[3] * height - rect[1] * height };
}

export function unionRects(rects: NormalizedRect[]): NormalizedRect | null {
  if (!rects.length) return null;
  rects.forEach(validRect);
  return [Math.min(...rects.map(rect => rect[0])), Math.min(...rects.map(rect => rect[1])), Math.max(...rects.map(rect => rect[2])), Math.max(...rects.map(rect => rect[3]))];
}

export function pdfRectToNormalized(rect: [number, number, number, number], viewport: { width: number; height: number; convertToViewportPoint: (x: number, y: number) => number[] }): NormalizedRect | null {
  const points = [viewport.convertToViewportPoint(rect[0], rect[1]), viewport.convertToViewportPoint(rect[0], rect[3]), viewport.convertToViewportPoint(rect[2], rect[1]), viewport.convertToViewportPoint(rect[2], rect[3])];
  return toNormalizedRect({ left: Math.min(...points.map(point => point[0])), top: Math.min(...points.map(point => point[1])), right: Math.max(...points.map(point => point[0])), bottom: Math.max(...points.map(point => point[1])) }, { left: 0, top: 0, width: viewport.width, height: viewport.height });
}

export function clampPage(page: number, pageCount: number) {
  return Math.max(1, Math.min(Math.max(1, Math.trunc(pageCount)), Number.isFinite(page) ? Math.trunc(page) : 1));
}
