import assert from 'node:assert/strict';
import test from 'node:test';
import { exportBibtex, exportMarkdown } from '../desktop/domain.mjs';

test('BibTeX entries keep unique stable keys after ID cleanup and truncation', () => {
  const ids = ['doc-A', 'docA', '界', '---', 'x'.repeat(30), 'x'.repeat(29)];
  const documents = ids.map(id => ({ id, title: 'Demo' }));
  const output = exportBibtex(documents);
  const keys = [...output.matchAll(/@misc\{([^,]+),/g)].map(match => match[1]);
  assert.deepEqual(keys, ['paper_docA', 'paper_docA_2', 'paper_document', 'paper_document_2',
    'paper_' + 'x'.repeat(24), 'paper_' + 'x'.repeat(24) + '_2']);
  assert.equal(exportBibtex(documents), output);
  assert.equal(exportBibtex([]), '');
});

test('BibTeX keeps title symbols literal and avoids case-only key collisions', () => {
  const output = exportBibtex([
    { id: 'Doc', title: 'A&B_1: 50% #2 $3\r\n{X} \\alpha ~ ^ 中文' },
    { id: 'doc', title: 'Single }\u2028line' },
    { id: 'DOC', title: 'Third' },
  ]);
  assert.deepEqual([...output.matchAll(/@misc\{([^,]+),/g)].map(m => m[1]),
    ['paper_Doc', 'paper_doc_2', 'paper_DOC_3']);
  assert.equal(output.split('\n')[1],
    '  title = {A\\&B\\_1: 50\\% \\#2 \\$3 \\textbraceleft{}X\\textbraceright{} ' +
    '\\textbackslash{}alpha \\textasciitilde{} \\textasciicircum{} 中文},');
  assert.ok(output.includes('title = {Single \\textbraceright{} line}'));
});

test('Markdown lists the exact BibTeX keys for the same ordered document set', () => {
  const documents = ['one', 'ONE', 'one-2', 'one2', '界', '二'].map(id => ({ id, title: 'Paper ' + id }));
  const documentIds = documents.map(d => d.id);
  const task = { question: 'Compare', documentIds, items: documentIds.map(documentId => ({ documentId, status: 'pending' })) };
  const markdown = exportMarkdown(task, documents);
  const keys = [...exportBibtex(documents).matchAll(/@misc\{([^,]+),/g)].map(m => m[1]);
  assert.deepEqual(keys, ['paper_one', 'paper_ONE_2', 'paper_one2', 'paper_one2_2', 'paper_document', 'paper_document_2']);
  assert.deepEqual([...markdown.matchAll(/^- \x60(paper_\w+)\x60 —/gm)].map(m => m[1]), keys);
});
