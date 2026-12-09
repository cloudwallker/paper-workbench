import assert from 'node:assert/strict';
import test from 'node:test';
import { exportBibtex } from '../desktop/domain.mjs';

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
