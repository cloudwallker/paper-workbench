import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

let provider = {};
try { provider = await import('../desktop/provider.mjs'); }
catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }

function api(name) {
  assert.equal(typeof provider[name], 'function', `适配器缺少 ${name}`);
  return provider[name];
}

const cloudSettings = { baseUrl: 'https://models.example/v1/', model: 'reader-model', inputPrice: 2, outputPrice: 8 };

test('settings normalize the endpoint and preserve USD per million token prices', () => {
  const validate = api('validateSettings');
  assert.deepEqual(validate(cloudSettings), { baseUrl: 'https://models.example/v1', model: 'reader-model', inputPrice: 2, outputPrice: 8 });
  assert.deepEqual(validate({ baseUrl: 'http://127.0.0.1:1234/v1', model: 'local' }), { baseUrl: 'http://127.0.0.1:1234/v1', model: 'local', inputPrice: 0, outputPrice: 0 });
});

test('settings reject credential URLs, URL additions, insecure remote hosts and invalid prices', () => {
  const validate = api('validateSettings');
  for (const baseUrl of ['https://user:private-password@models.example/v1', 'https://models.example/v1?key=private-token', 'https://models.example/v1#secret', 'https://models.example/v1?', 'http://models.example/v1', 'http://localhost.evil.example/v1', 'file:///tmp/model', 'not a URL']) {
    assert.throws(() => validate({ ...cloudSettings, baseUrl }), error => !String(error).includes('private-'));
  }
  for (const inputPrice of [-1, Infinity, NaN, '2']) assert.throws(() => validate({ ...cloudSettings, inputPrice }));
  assert.throws(() => validate({ ...cloudSettings, model: ' ' }));
});

test('cost estimate uses character input and output token budget without inventing a fixed fee', () => {
  const estimate = api('estimateCost');
  assert.equal(estimate(cloudSettings, 4000, 1000), 0.01);
  assert.equal(estimate(cloudSettings, 0, 0), 0);
  assert.throws(() => estimate(cloudSettings, -1));
});

const key = 'test-only-private-api-key';
const sources = [{ id: 'src-1', page: 2, text: 'The selected experiment used dataset Alpha.' }];
const fields = [{ key: 'method', label: '方法' }, { key: 'dataset', label: '数据集' }];
const extraction = {
  cells: [
    { field: 'method', value: '', status: 'not_reported', sourceIds: [], condition: '' },
    { field: 'dataset', value: 'Alpha', status: 'supported', sourceIds: ['src-1'], condition: 'selected experiment' },
  ],
};

function envelope(content, extra = {}) {
  return { choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) }, finish_reason: 'stop' }], usage: { prompt_tokens: 1000, completion_tokens: 500 }, ...extra };
}

function reply(response, content, statusCode = 200) {
  response.writeHead(statusCode, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(content));
}

test('evidence answers reject unsupported claims without references while preserving metering',async t=>{
  let answer='Accuracy is 99%.';const {baseUrl}=await serve(t,(_req,res)=>reply(res,envelope({answer,background:'',sourceIds:[]})));
  const settings={...cloudSettings,baseUrl};
  await assert.rejects(api('answerEvidence')(settings,{question:'Accuracy?',sources},{apiKey:key}),error=>error.cost===.006);
  answer='证据不足：本次片段未报告准确率。';const result=await api('answerEvidence')(settings,{question:'Accuracy?',sources},{apiKey:key});assert.deepEqual(result.sourceIds,[]);
});

async function serve(t, handler) {
  const requests = [];
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk.toString();
    const entry = { url: request.url, method: request.method, headers: request.headers, body };
    requests.push(entry);
    await handler(request, response, entry);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  return { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, requests };
}

function safeFailure(error, extra = {}) {
  const exposed = `${error.message}\n${error.stack}\n${JSON.stringify(error)}`;
  assert.equal(exposed.includes(key), false, '错误不能暴露请求密钥');
  assert.equal(exposed.includes('PRIVATE_PROVIDER_BODY'), false, '错误不能暴露供应商正文');
  for (const [name, value] of Object.entries(extra)) assert.equal(error[name], value);
  return true;
}

test('field extraction sends only supplied sources and returns every field with metered cost', async t => {
  const extract = api('extractFields');
  const local = await serve(t, (_, response) => reply(response, envelope(extraction)));
  const result = await extract({ ...cloudSettings, baseUrl: local.baseUrl }, { question: 'Which dataset?', sources, fields, wholeDocument: 'PRIVATE_FULL_PAPER_NOT_SELECTED' }, { apiKey: key });
  assert.deepEqual(result, { ...extraction, usage: { inputTokens: 1000, outputTokens: 500 }, cost: 0.006 });
  assert.equal(local.requests.length, 1);
  const sent = local.requests[0];
  assert.equal(sent.method, 'POST');
  assert.equal(sent.url, '/v1/chat/completions');
  assert.equal(sent.headers.authorization, `Bearer ${key}`);
  const body = JSON.parse(sent.body);
  assert.equal(body.model, 'reader-model');
  assert.equal(body.max_tokens, 1800);
  assert.equal(body.stream, false);
  assert.equal(sent.body.includes('PRIVATE_FULL_PAPER_NOT_SELECTED'), false);
  const supplied = JSON.parse(body.messages.at(-1).content);
  assert.deepEqual(supplied.sources, sources);
  assert.deepEqual(supplied.fields, fields);
});

for (const [label, invalidCells] of [
  ['unknown source IDs', [{ ...extraction.cells[1], sourceIds: ['unseen-source'] }, extraction.cells[0]]],
  ['supported values without sources', [extraction.cells[0], { ...extraction.cells[1], sourceIds: [] }]],
  ['missing fields', [extraction.cells[1]]],
  ['duplicate fields', [extraction.cells[1], extraction.cells[1]]],
  ['unknown status', [extraction.cells[0], { ...extraction.cells[1], status: 'verified' }]],
  ['invented missing values', [{ ...extraction.cells[0], value: 'An invented algorithm' }, extraction.cells[1]]],
]) {
  test(`field extraction refuses ${label} from a real response`, async t => {
    const extract = api('extractFields');
    const local = await serve(t, (_, response) => reply(response, envelope({ cells: invalidCells })));
    await assert.rejects(extract({ ...cloudSettings, baseUrl: local.baseUrl }, { question: 'question', sources, fields }, { apiKey: key }), safeFailure);
  });
}

test('selection explanation transmits only the selection and a validated purpose', async t => {
  const explain = api('explainSelection');
  const local = await serve(t, (_, response) => reply(response, envelope('这段选文的中文解释。')));
  const result = await explain({ ...cloudSettings, baseUrl: local.baseUrl }, { text: 'Selected sentence only.', purpose: 'explain', fullDocument: 'PRIVATE_FULL_PAPER_NOT_SELECTED' }, { apiKey: key });
  assert.deepEqual(result, { text: '这段选文的中文解释。', usage: { inputTokens: 1000, outputTokens: 500 }, cost: 0.006 });
  assert.equal(local.requests[0].body.includes('PRIVATE_FULL_PAPER_NOT_SELECTED'), false);
  assert.deepEqual(JSON.parse(JSON.parse(local.requests[0].body).messages.at(-1).content), { text: 'Selected sentence only.', purpose: 'explain' });
  await assert.rejects(explain({ ...cloudSettings, baseUrl: local.baseUrl }, { text: 'x', purpose: 'execute' }, { apiKey: key }), safeFailure);
  assert.equal(local.requests.length, 1);
});

test('synthesis keeps source IDs authorized by evidence and records its own usage', async t => {
  const synthesize = api('synthesize');
  const output = { paragraphs: [{ text: 'Alpha 是这组实验的数据集。', sourceIds: ['src-1'] }] };
  const local = await serve(t, (_, response) => reply(response, envelope(output)));
  const cells = [{ paperTitle: 'Paper A', field: 'dataset', value: 'Alpha', sourceIds: ['src-1'], condition: 'same setup' }];
  const result = await synthesize({ ...cloudSettings, baseUrl: local.baseUrl }, { question: 'Compare datasets', cells, sourceIds: ['src-1'], libraryFiles: 'PRIVATE_UNSELECTED_LIBRARY' }, { apiKey: key });
  assert.deepEqual(result, { ...output, usage: { inputTokens: 1000, outputTokens: 500 }, cost: 0.006 });
  const supplied = JSON.parse(JSON.parse(local.requests[0].body).messages.at(-1).content);
  assert.deepEqual(supplied.cells, cells);
  assert.deepEqual(supplied.sourceIds, ['src-1']);
  assert.equal(local.requests[0].body.includes('PRIVATE_UNSELECTED_LIBRARY'), false);
});

test('synthesis rejects unknown citations in input and returned paragraphs', async t => {
  const synthesize = api('synthesize');
  const local = await serve(t, (_, response) => reply(response, envelope({ paragraphs: [{ text: 'invented result', sourceIds: ['not-authorized'] }] })));
  const options = { apiKey: key };
  await assert.rejects(synthesize({ ...cloudSettings, baseUrl: local.baseUrl }, { question: 'q', cells: [{ paperTitle: 'p', field: 'f', value: 'v', sourceIds: ['not-authorized'], condition: '' }], sourceIds: ['src-1'] }, options), error => { safeFailure(error); assert.match(error.message, /来源/); return true; });
  assert.equal(local.requests.length, 0);
  await assert.rejects(synthesize({ ...cloudSettings, baseUrl: local.baseUrl }, { question: 'q', cells: [{ paperTitle: 'p', field: 'f', value: 'v', sourceIds: ['src-1'], condition: '' }], sourceIds: ['src-1'] }, options), error => { safeFailure(error); assert.match(error.message, /来源/); return true; });
  assert.equal(local.requests.length, 1);
});

test('429 errors are sanitized and are not automatically retried', async t => {
  const explain = api('explainSelection');
  const local = await serve(t, (_, response) => reply(response, { error: `PRIVATE_PROVIDER_BODY ${key}` }, 429));
  await assert.rejects(explain({ ...cloudSettings, baseUrl: local.baseUrl }, { text: 'selection', purpose: 'translate' }, { apiKey: key }), error => safeFailure(error, { statusCode: 429 }));
  assert.equal(local.requests.length, 1);
});

test('redirect responses do not forward the authorization or request content', async t => {
  const explain = api('explainSelection');
  const destination = await serve(t, (_, response) => reply(response, envelope('redirected')));
  const origin = await serve(t, (_, response) => {
    response.writeHead(307, { Location: `${destination.baseUrl}/receive?key=${key}` });
    response.end(`PRIVATE_PROVIDER_BODY ${key}`);
  });
  await assert.rejects(explain({ ...cloudSettings, baseUrl: origin.baseUrl }, { text: 'private selected text', purpose: 'translate' }, { apiKey: key }), error => safeFailure(error, { statusCode: 307 }));
  assert.equal(origin.requests.length, 1);
  assert.equal(destination.requests.length, 0);
});

test('malformed JSON responses never surface the body or request key in errors', async t => {
  const extract = api('extractFields');
  for (const stage of ['envelope', 'completion']) {
    const local = await serve(t, (_, response) => {
      if (stage === 'envelope') response.end(`PRIVATE_PROVIDER_BODY ${key}`);
      else reply(response, envelope(`PRIVATE_PROVIDER_BODY ${key}`));
    });
    await assert.rejects(extract({ ...cloudSettings, baseUrl: local.baseUrl }, { question: 'q', sources, fields }, { apiKey: key }), safeFailure);
  }
});

test('pre-cancelled requests send nothing and in-flight cancellation reports uncertain cost', async t => {
  const explain = api('explainSelection');
  let received;
  const arrived = new Promise(resolve => { received = resolve; });
  const local = await serve(t, () => received());
  const before = new AbortController();
  before.abort(new Error(`PRIVATE_PROVIDER_BODY ${key}`));
  await assert.rejects(explain({ ...cloudSettings, baseUrl: local.baseUrl }, { text: 'x', purpose: 'explain' }, { apiKey: key, signal: before.signal }), error => safeFailure(error, { uncertain: false }));
  assert.equal(local.requests.length, 0);
  const during = new AbortController();
  const pending = explain({ ...cloudSettings, baseUrl: local.baseUrl }, { text: 'x', purpose: 'explain' }, { apiKey: key, signal: during.signal });
  await arrived;
  during.abort(new Error(`PRIVATE_PROVIDER_BODY ${key}`));
  await assert.rejects(pending, error => safeFailure(error, { uncertain: true }));
});

test('caller timeout aborts a real sent request and marks its cost uncertain', async t => {
  const explain = api('explainSelection');
  const local = await serve(t, () => {});
  await assert.rejects(explain({ ...cloudSettings, baseUrl: local.baseUrl }, { text: 'x', purpose: 'translate' }, { apiKey: key, signal: AbortSignal.timeout(100) }), error => safeFailure(error, { uncertain: true }));
  assert.equal(local.requests.length, 1);
});

test('oversized and truncated provider outputs are rejected without exposing response content', async t => {
  const explain = api('explainSelection');
  const huge = await serve(t, (_, response) => reply(response, envelope('PRIVATE_PROVIDER_BODY'.repeat(20_000))));
  await assert.rejects(explain({ ...cloudSettings, baseUrl: huge.baseUrl }, { text: 'x', purpose: 'translate' }, { apiKey: key }), safeFailure);
  const truncated = await serve(t, (_, response) => reply(response, envelope('half an answer', { choices: [{ message: { content: 'half an answer' }, finish_reason: 'length' }] })));
  await assert.rejects(explain({ ...cloudSettings, baseUrl: truncated.baseUrl }, { text: 'x', purpose: 'translate' }, { apiKey: key }), safeFailure);
});

test('unknown or invalid usage is rejected instead of inventing actual billing', async t => {
  const explain = api('explainSelection');
  for (const usage of [undefined, { prompt_tokens: -1, completion_tokens: 2 }, { prompt_tokens: 2, completion_tokens: 1.5 }]) {
    const local = await serve(t, (_, response) => reply(response, envelope('answer', { usage })));
    await assert.rejects(explain({ ...cloudSettings, baseUrl: local.baseUrl }, { text: 'x', purpose: 'explain' }, { apiKey: key }), safeFailure);
  }
});

test('overlong input is rejected before sending rather than silently truncating it', async t => {
  const explain = api('explainSelection');
  const local = await serve(t, (_, response) => reply(response, envelope('answer')));
  await assert.rejects(explain({ ...cloudSettings, baseUrl: local.baseUrl }, { text: 'x'.repeat(130_000), purpose: 'explain' }, { apiKey: key }), safeFailure);
  assert.equal(local.requests.length, 0);
});

test('chunked oversized output is bounded even when the server omits content length', async t => {
  const explain = api('explainSelection');
  const local = await serve(t, (_, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' });
    response.write('{"choices": [{"message":{"content":"');
    for (let count = 0; count < 40; count++) response.write('PRIVATE_PROVIDER_BODY'.repeat(500));
    response.end('"}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}');
  });
  await assert.rejects(explain({ ...cloudSettings, baseUrl: local.baseUrl }, { text: 'x', purpose: 'translate' }, { apiKey: key }), safeFailure);
});

test('non-finite estimates never become a returned monetary value', () => {
  const estimate = api('estimateCost');
  assert.throws(() => estimate({ ...cloudSettings, inputPrice: 1e308 }, 4000, 1000));
});

test('non-finite provider billing never becomes a returned monetary value', async t => {
  const explain = api('explainSelection');
  const local = await serve(t, (_, response) => reply(response, envelope('answer')));
  await assert.rejects(explain({ ...cloudSettings, baseUrl: local.baseUrl, inputPrice: 1e308 }, { text: 'x', purpose: 'explain' }, { apiKey: key }), safeFailure);
});
