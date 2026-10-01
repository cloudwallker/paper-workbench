import test from 'node:test';
import assert from 'node:assert/strict';

let geometry = {};
try { geometry = await import('../src/pdf-geometry.ts'); }
catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }
function api(name) {
  assert.equal(typeof geometry[name], 'function', `缺少几何函数 ${name}`);
  return geometry[name];
}

test('client selections become zoom-independent normalized page rectangles', () => {
  const normalize = api('toNormalizedRect');
  assert.deepEqual(normalize({ left: 140, top: 260, right: 340, bottom: 360 }, { left: 40, top: 160, width: 1000, height: 500 }), [0.1, 0.2, 0.3, 0.4]);
  assert.deepEqual(normalize({ left: 240, top: 360, right: 640, bottom: 560 }, { left: 40, top: 160, width: 2000, height: 1000 }), [0.1, 0.2, 0.3, 0.4]);
});

test('reverse drags are ordered and clipped but entirely outside selections are absent', () => {
  const normalize = api('toNormalizedRect');
  const box = { left: 0, top: 0, width: 200, height: 100 };
  assert.deepEqual(normalize({ left: 100, top: 50, right: -50, bottom: -10 }, box), [0, 0, 0.5, 0.5]);
  assert.equal(normalize({ left: 250, top: 0, right: 300, bottom: 50 }, box), null);
  assert.equal(normalize({ left: 100, top: 20, right: 100, bottom: 40 }, box), null);
  assert.throws(() => normalize({ left: 0, top: 0, right: 1, bottom: 1 }, { ...box, width: 0 }));
});

test('selection line rectangles retain their union and render correctly after zoom', () => {
  const union = api('unionRects');
  const render = api('fromNormalizedRect');
  const result = union([[0.1, 0.1, 0.7, 0.2], [0.2, 0.25, 0.6, 0.3]]);
  assert.deepEqual(result, [0.1, 0.1, 0.7, 0.3]);
  assert.deepEqual(render(result, 1000, 2000), { left: 100, top: 200, width: 600, height: 400 });
  assert.equal(union([]), null);
  assert.throws(() => render([NaN, 0, 1, 1], 100, 100));
});

test('native 90 degree rotation transforms all PDF corners into displayed page coordinates', () => {
  const convert = api('pdfRectToNormalized');
  const viewport = { width: 800, height: 600, convertToViewportPoint: (x, y) => [y, x] };
  assert.deepEqual(convert([60, 160, 180, 400], viewport), [0.2, 0.1, 0.5, 0.3]);
});

test('PDF crop offsets and bottom-left origin do not cause silent wrong regions', () => {
  const convert = api('pdfRectToNormalized');
  const viewport = { width: 600, height: 800, convertToViewportPoint: (x, y) => [x - 30, 850 - y] };
  assert.deepEqual(convert([90, 610, 210, 770], viewport), [0.1, 0.1, 0.3, 0.3]);
});

test('physical page inputs are integer and clamped to actual document page count', () => {
  const clamp = api('clampPage');
  assert.equal(clamp(200, 17), 17);
  assert.equal(clamp(-1, 17), 1);
  assert.equal(clamp(2.9, 17), 2);
  assert.equal(clamp(NaN, 17), 1);
});
