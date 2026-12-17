import assert from 'node:assert/strict';
import test from 'node:test';
import handler from '../api/assistant-qa.ts';
import { handleAssistantAI } from './core/assistant-ai-http.js';

const host = 'queens-salon-web-git-feat-malik-e0fdf3-nawafs-projects-05f9ecad.vercel.app';
const branch = 'feat/malikat-assistant-v2-refinement';
const core = 'https://malikat-staging-core-api.maedin.workers.dev';
const env = {
  ASSISTANT_QA_ENABLED: 'true',
  ASSISTANT_QA_ACCESS_CODE: 'test-code',
  ASSISTANT_AI_QA_TOKEN: 'test-internal',
  VITE_CORE_WORKER_URL: core,
  VITE_FIREBASE_PROJECT_ID: 'malikat-staging-tests-2026',
};
const headers = { host, 'x-assistant-qa-access': 'test-code' };
const body = { synthetic: true, text: 'هلا', history: [], catalog: [] };

async function probe(t, overrides = {}, request = {}) {
  const previous = process.env;
  t.after(() => { process.env = previous; });
  process.env = { ...env, ...overrides };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options });
    return handleAssistantAI(new Request(url, options), {
      SALON_ID: 'staging', ASSISTANT_AI_QA_ENABLED: 'true',
      ASSISTANT_AI_QA_TOKEN: 'test-internal', GEMINI_API_KEY: 'fake',
      ASSISTANT_AI_QUOTA: { idFromName: x => x, get: () => ({ fetch: async () => new Response('{}') }) },
    }, async () => ({ intents: ['greeting'] }));
  });
  const result = { calls, headers: {} };
  await handler({ method: 'POST', headers, body, ...request }, {
    setHeader(key, value) { result.headers[key] = value; },
    status(code) { result.status = code; return this; },
    json(data) { result.data = data; },
  });
  assert.equal(result.headers['Cache-Control'], 'no-store');
  return result;
}

for (const [name, vars] of [
  ['without system metadata', {}],
  ['with matching metadata', { VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: branch }],
]) {
  test('authorized preview reaches the staging handler ' + name, async t => {
    const { status, calls, data } = await probe(t, vars);
    assert.equal(status, 200);
    assert.deepEqual(data, { ok: true, data: { intents: ['greeting'] } });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, core + '/api/core/assistant-ai/interpret');
    assert.equal(calls[0].options.redirect, 'error');
    assert.equal(calls[0].options.headers['x-assistant-qa-access'], undefined);
    assert.deepEqual(JSON.parse(calls[0].options.body), body);
  });
}

for (const [name, status, vars, request] of [
  ['production', 404, { VERCEL_ENV: 'production' }],
  ['development', 404, { VERCEL_ENV: 'development' }],
  ['different target', 404, { VERCEL_TARGET_ENV: 'production' }],
  ['main branch', 404, { VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'main' }],
  ['wrong branch without environment', 404, { VERCEL_GIT_COMMIT_REF: 'other' }],
  ['disabled QA', 404, { ASSISTANT_QA_ENABLED: 'false' }],
  ['wrong Core', 404, { VITE_CORE_WORKER_URL: 'https://invalid.example' }],
  ['wrong Firebase', 404, { VITE_FIREBASE_PROJECT_ID: 'other' }],
  ['wrong host', 404, {}, { headers: { ...headers, host: 'other.vercel.app', 'x-forwarded-host': host } }],
  ['missing server token', 503, { ASSISTANT_AI_QA_TOKEN: '' }],
  ['missing access secret', 503, { ASSISTANT_QA_ACCESS_CODE: '' }],
  ['GET', 405, {}, { method: 'GET' }],
  ['missing access code', 401, {}, { headers: { host } }],
  ['wrong access code', 401, {}, { headers: { ...headers, 'x-assistant-qa-access': 'bad-code!' } }],
  ['non-synthetic request', 400, {}, { body: { ...body, synthetic: false } }],
  ['long message', 400, {}, { body: { ...body, text: 'x'.repeat(501) } }],
  ['oversized payload', 413, {}, { body: { ...body, history: ['x'.repeat(262144)] } }],
]) {
  test('preview rejects ' + name + ' before contacting Core', async t => {
    const result = await probe(t, vars, request);
    assert.equal(result.status, status);
    assert.deepEqual(result.data, { ok: false });
    assert.equal(result.calls.length, 0);
  });
}
