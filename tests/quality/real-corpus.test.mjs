import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { buildSources, sourcePage } from '../../desktop/domain.mjs';
import { fromNormalizedRect, toNormalizedRect, clampPage } from '../../src/pdf-geometry.ts';

const root = fileURLToPath(new URL('../../research/quality-v2/', import.meta.url));
const manifest = JSON.parse(await fs.readFile(path.join(root,'corpus-manifest.json'),'utf8'));
const pythonBaseline = JSON.parse(await fs.readFile(path.join(root,'extraction-baseline.json'),'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const outcomes = [];
async function cacheDirectoryAbsent(directory) {
  try { await fs.stat(path.join(root,directory)); return false; }
  catch (error) { if (error.code === 'ENOENT') return true; throw error; }
}
const noLocalPdfs = await cacheDirectoryAbsent('local-pdfs');
const noLocalFixture = await cacheDirectoryAbsent('local-generated');

test('20 real public papers preserve all physical pages and round-trip application source IDs',
  {skip:noLocalPdfs ? 'Local PDF cache is not distributed; run download_public_corpus.py first' : false}, async () => {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  await fs.mkdir(path.join(root,'local-extracts'),{recursive:true});
  assert.equal(manifest.papers.length,20);
  for (const paper of manifest.papers) {
    const bytes = await fs.readFile(path.join(root,paper.local_pdf));
    assert.equal(hash(bytes),paper.sha256);
    const started = performance.now();
    const task = getDocument({data:new Uint8Array(bytes),useSystemFonts:true,disableFontFace:true,isEvalSupported:false});
    const pdf = await task.promise;
    try {
      const expected = pythonBaseline.papers.find(p=>p.paper_id===paper.id);
      assert.equal(pdf.numPages,expected.page_count,`${paper.id}: PDF.js vs pypdf physical page count`);
      const labels = await pdf.getPageLabels();
      const pages = [];
      for (let number=1;number<=pdf.numPages;number++) {
        const page = await pdf.getPage(number);
        const content = await page.getTextContent();
        const text = content.items.map(item=>'str' in item ? `${item.str}${item.hasEOL?'\n':' '}`:'').join('').trim();
        pages.push({page:number,text,...(labels?.[number-1]?{label:labels[number-1]}:{})});
        assert.equal(clampPage(number,pdf.numPages),number);
      }
      const document = {id:paper.id,sha256:paper.sha256,parseVersion:'pdfjs-quality-v2',pages};
      const sources = buildSources(document).flat();
      for (const source of sources) {
        assert.equal(sourcePage(source.id),source.page);
        assert.equal(source.fingerprint,paper.sha256);
        assert.equal(source.label,pages[source.page-1].label ?? '','缺少PDF原生标签时不能把物理页号冒称印刷页码');
      }
      for (const page of pages) {
        assert.equal(sources.filter(s=>s.page===page.page).map(s=>s.text).join(''),page.text,`${paper.id}:p${page.page} is not truncated`);
      }
      await fs.writeFile(path.join(root,'local-extracts',`${paper.id}-pdfjs-pages.json`),JSON.stringify(pages));
      outcomes.push({paper_id:paper.id,page_count:pdf.numPages,text_layer_pages:pages.filter(p=>p.text.trim()).length,
        empty_text_pages:pages.filter(p=>!p.text.trim()).map(p=>p.page),source_chunks:sources.length,
        source_id_roundtrip_pass:sources.length,text_chars:pages.reduce((n,p)=>n+p.text.length,0),
        elapsed_seconds:+((performance.now()-started)/1000).toFixed(3)});
    } finally {await task.destroy();}
  }
  await fs.writeFile(path.join(root,'pdfjs-baseline.json'),JSON.stringify({run_utc:'2026-10-02',pdfjs_version:'6.3.289',
    scope:'library extraction + actual domain/geometry functions; no Electron UI or semantic accuracy claim',
    papers:outcomes,total_pages:outcomes.reduce((n,p)=>n+p.page_count,0),
    total_source_chunks:outcomes.reduce((n,p)=>n+p.source_chunks,0)},null,2)+'\n');
});

test('100 saved candidate rectangles survive the actual application geometry functions', async () => {
  // JSON is used here rather than a hand-written CSV parser.
  const candidates = JSON.parse(await fs.readFile(path.join(root,'anchors-machine.json'),'utf8'));
  assert.equal(candidates.length,100);
  for (const a of candidates) {
    const pixels = fromNormalizedRect(a.rect,1000,1400);
    const back = toNormalizedRect({left:pixels.left,top:pixels.top,right:pixels.left+pixels.width,bottom:pixels.top+pixels.height},
      {left:0,top:0,width:1000,height:1400});
    back.forEach((value,i)=>assert.ok(Math.abs(value-a.rect[i])<1e-10));
    assert.ok(a.page>=1 && a.page<=pythonBaseline.papers.find(p=>p.paper_id===a.paper_id).page_count);
  }
});

test('self-authored image-only scan yields zero text sources and stays outside the 20 papers',
  {skip:noLocalFixture ? 'Local scan fixture is not distributed; run create_scan_fixture.py first' : false}, async () => {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const bytes = await fs.readFile(path.join(root,'local-generated/synthetic-scan.pdf'));
  const task = getDocument({data:new Uint8Array(bytes),disableFontFace:true,isEvalSupported:false});
  const pdf = await task.promise;
  try {
    assert.equal(pdf.numPages,2);
    const pages=[];
    for (let number=1;number<=2;number++) {
      const content=await (await pdf.getPage(number)).getTextContent();
      pages.push({page:number,text:content.items.filter(i=>'str' in i).map(i=>i.str).join('').trim()});
    }
    assert.deepEqual(pages.map(p=>p.text),['','']);
    assert.deepEqual(buildSources({id:'synthetic-scan',sha256:hash(bytes),pages}),[]);
    assert.equal(sourcePage('invented-citation'),null);
    await fs.writeFile(path.join(root,'scan-baseline.json'),JSON.stringify({fixture:'self-authored image-only; not a real paper',
      page_count:2,text_chars:0,source_chunks:0,automatic_ocr_run:false,synthetic:true,
      ui_message_runtime_verified:false,semantic_accuracy:null},null,2)+'\n');
  } finally {await task.destroy();}
});
