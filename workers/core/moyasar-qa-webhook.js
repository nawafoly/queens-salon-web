import { verifyMoyasarTestEvent } from './moyasar-qa.js';

export const moyasarWebhookPath = '/api/core/moyasar-qa/webhook';
const id = value => typeof value === 'string' &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const reply = status => new Response(null, {status, headers:{'Cache-Control':'no-store'}});

function enabled(env) {
  return env.SALON_ID === 'staging' && env.FIREBASE_PROJECT_ID === 'malikat-staging-tests-2026' &&
    env.MOYASAR_QA_ENABLED === 'true' && env.MOYASAR_QA_WEBHOOK_ENABLED === 'true' &&
    !!env.MOYASAR_QA_CLIENT_UID && !!env.CORE_DB &&
    /^sk_test_[A-Za-z0-9_-]+$/.test(env.MOYASAR_TEST_SECRET_KEY) &&
    typeof env.MOYASAR_QA_WEBHOOK_SECRET === 'string' &&
    /^[A-Za-z0-9_-]{32,128}$/.test(env.MOYASAR_QA_WEBHOOK_SECRET) &&
    env.MOYASAR_QA_WEBHOOK_SECRET !== env.MOYASAR_TEST_SECRET_KEY;
}

async function validToken(expected, supplied) {
  if (typeof supplied !== 'string' || supplied.length !== expected.length) return false;
  const bytes = new TextEncoder();
  // Compare the supplied secret with a native MAC check, without logging either value.
  const key = await crypto.subtle.generateKey({name:'HMAC', hash:'SHA-256'},false,['sign','verify']);
  const tag = await crypto.subtle.sign('HMAC',key,bytes.encode(expected));
  return crypto.subtle.verify('HMAC',key,tag,bytes.encode(supplied));
}

async function readEvent(request) {
  const limit = 65536;
  if (!request.body || Number(request.headers.get('content-length')) > limit) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8',{fatal:true});
  let size = 0, text = '';
  try {
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); return null; }
      text += decoder.decode(value,{stream:true});
    }
    return JSON.parse(text + decoder.decode());
  } catch { return null; }
  finally { reader.releaseLock(); }
}

async function verifyEndpoint(env, data, fetcher) {
  // Only the explicitly configured sandbox webhook can be verified. No code persistence.
  if (!id(data?.webhook_id) || data.webhook_id !== env.MOYASAR_QA_WEBHOOK_ID ||
      typeof data.verification_code !== 'string' || !/^\d{6}$/.test(data.verification_code)) return reply(403);
  const result = await fetcher('https://api.moyasar.com/v1/webhooks/' + data.webhook_id + '/verify', {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(8000),
    headers:{Authorization:'Basic ' + btoa(env.MOYASAR_TEST_SECRET_KEY + ':'),'Content-Type':'application/json'},
    body:JSON.stringify({code:data.verification_code}),
  });
  if (!result.ok) return reply(502);
  const verified = await result.json();
  return reply(verified?.verified === true && verified.id === data.webhook_id ? 204 : 502);
}

async function processEvent(env,event,fetcher) {
  const db = env.CORE_DB;
  const now = Date.now();
  // Atomic lease. A crash leaves a recoverable queued event.
  const lease = await db.prepare(`
    UPDATE moyasar_qa_events SET attempts=attempts+1, retry_after=?
    WHERE event_id=? AND state='queued' AND attempts=? AND retry_after<=?
  `).bind(now + 60000,event.event_id,event.attempts,now).run();
  if (lease.meta.changes !== 1) return;
  let state = 'queued';
  try {
    state = await verifyMoyasarTestEvent(env,event,fetcher);
  } catch (error) {
    if (error?.code?.startsWith('moyasar_qa:') && error.code !== 'moyasar_qa:refresh_failed') state='review';
  }
  if (state === 'queued' && event.attempts >= 4) state='review';
  const finish = async outcome => db.prepare(`
    UPDATE OR IGNORE moyasar_qa_events SET state=?, checked_at=?
    WHERE event_id=? AND state='queued' AND attempts=?
  `).bind(outcome,Date.now(),event.event_id,event.attempts+1).run();
  const changed = await finish(state);
  if (!changed.meta.changes && state === 'verified_test') await finish('review');
}

export async function retryMoyasarQA(env,fetcher=fetch) {
  if (!enabled(env)) return;
  const {results} = await env.CORE_DB.prepare(`
    SELECT * FROM moyasar_qa_events WHERE state='queued' AND retry_after<=?
    ORDER BY retry_after,received_at LIMIT 4
  `).bind(Date.now()).all();
  await Promise.all(results.map(event => processEvent(env,event,fetcher)));
}

export async function receiveMoyasarQA(request,env,ctx,fetcher=fetch) {
  if (!enabled(env)) return reply(404);
  if (request.method !== 'POST') return reply(405);
  if (new URL(request.url).protocol !== 'https:') return reply(403);
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) return reply(415);
  try {
    const event = await readEvent(request);
    if (!event || !id(event.id)) return reply(400);
    if (!await validToken(env.MOYASAR_QA_WEBHOOK_SECRET,event.secret_token)) return reply(403);
    if (event.type === 'webhook_verification' && (event.live === undefined || event.live === false)) {
      return await verifyEndpoint(env,event.data,fetcher);
    }
    if (event.live !== false) return reply(403);
    if (!['payment_paid','payment_captured'].includes(event.type)) return reply(204);
    const {invoice_id:remoteId,id:paymentId} = event.data || {};
    if (!remoteId) return reply(204); // Account-wide events can include non-invoice payments.
    if (!id(remoteId) || !id(paymentId)) return reply(400);
    const db = env.CORE_DB;
    // Persist just the event identity before acknowledging. Never store raw payloads.
    const insert = await db.prepare(`
      INSERT INTO moyasar_qa_events(event_id,remote_id,payment_id,event_type,received_at)
      SELECT ?,remote_id,?,?,? FROM moyasar_qa_invoices
      WHERE salon_id='staging' AND remote_id=? ON CONFLICT(event_id) DO NOTHING
    `).bind(event.id,paymentId,event.type,Date.now(),remoteId).run();
    if (insert.meta.changes === 1) {
      const job = {event_id:event.id, remote_id:remoteId, payment_id:paymentId, attempts:0};
      ctx.waitUntil(processEvent(env,job,fetcher).catch(() => undefined));
    }
    return reply(204);
  } catch { return reply(503); }
}
