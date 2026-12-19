// Hosted test invoices only. No booking, invoice, cash, inventory or ledger mutations.
import { AppError } from './errors.js';

const invoices = 'https://api.moyasar.com/v1/invoices';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const reject = (status, code) => { throw new AppError(status, 'moyasar_qa:' + code); };

async function readBalance(db, clientId, publicId) {
  const { results } = await db.prepare(`
    SELECT b.id booking_id, i.id invoice_id, i.client_id, i.total_halalas, i.paid_halalas,
           i.status invoice_status, b.payment_status, b.total_halalas booking_total
    FROM bookings b JOIN invoices i ON i.salon_id=b.salon_id AND i.booking_id=b.id
    WHERE b.salon_id='staging' AND b.public_id=? AND b.client_id=?
      AND b.deleted_at IS NULL AND b.cancelled_at IS NULL AND b.completed_at IS NULL
      AND b.status IN ('pending','confirmed','booked')
    LIMIT 2`).bind(publicId, clientId).all();
  if (results.length !== 1 || results[0].client_id !== clientId) reject(404, 'unavailable');
  const row = results[0];
  const due = row.total_halalas - row.paid_halalas;
  const expected = row.paid_halalas === 0 ? 'unpaid' : 'partial';
  if (!Number.isSafeInteger(row.total_halalas) || row.total_halalas !== row.booking_total ||
      !Number.isSafeInteger(row.paid_halalas) || row.paid_halalas < 0 ||
      row.invoice_status !== expected || row.payment_status !== expected ||
      due < 100 || due > 100000000) reject(409, 'balance_unavailable');
  return { booking: row.booking_id, invoice: row.invoice_id, due };
}

async function requestInvoice(fetcher, key, id, payload) {
  let res;
  try {
    res = await fetcher(id ? invoices + '/' + id : invoices, {
      method: id ? 'GET' : 'POST',
      redirect: 'error',
      headers: {
        Authorization: 'Basic ' + btoa(key + ':'),
        'Content-Type': 'application/json', Accept: 'application/json',
      },
      ...(id ? {} : {body: JSON.stringify(payload)}),
      signal: AbortSignal.timeout(9000),
    });
    if (res.status === (id ? 200 : 201)) return await res.json();
  } catch { /* Never return a provider response or credential in errors. */ }
  reject(502, id ? 'refresh_failed' : 'creation_uncertain');
}

function checkoutUrl(invoice) {
  let url;
  try { url = new URL(invoice.url); } catch { reject(502, 'invalid_url'); }
  // Some documented invoice URLs use http. Only hand the browser an HTTPS URL.
  if (url.protocol === 'http:') url.protocol = 'https:';
  if (url.origin !== 'https://checkout.moyasar.com' || url.username || url.password ||
      url.pathname !== '/invoices/' + invoice.id) reject(502, 'invalid_url');
  return url.href;
}

function inspect(invoice, record) {
  if (!invoice || invoice.id !== record.remote_id || invoice.amount !== record.amount_halalas ||
      invoice.currency !== 'SAR' || invoice.description !== record.reference) reject(502, 'mismatch');
  const output = { mode: 'test', amountHalalas: invoice.amount, currency: 'SAR' };
  if (invoice.status === 'paid') {
    const paid = Array.isArray(invoice.payments)
      ? invoice.payments.filter(p => p?.status === 'paid' || p?.status === 'captured') : [];
    if (paid.length !== 1 || !uuid.test(paid[0].id) || paid[0].invoice_id !== invoice.id ||
        paid[0].amount !== invoice.amount || paid[0].currency !== 'SAR' ||
        paid[0].refunded !== 0 || (paid[0].status === 'captured' &&
        paid[0].captured !== invoice.amount)) reject(502, 'mismatch');
    return { ...output, state: 'test_paid' };
  }
  if (invoice.status === 'initiated') {
    return { ...output, state: 'pending', url: checkoutUrl(invoice) };
  }
  if (['expired','refunded','failed','canceled','voided','on_hold'].includes(invoice.status)) {
    return { ...output, state: invoice.status };
  }
  reject(502, 'unexpected_status');
}

export async function moyasarQA(ctx, env, body, fetcher = fetch) {
  const key = env.MOYASAR_TEST_SECRET_KEY;
  if (env.SALON_ID !== 'staging' || ctx.salonId !== 'staging' ||
      env.FIREBASE_PROJECT_ID !== 'malikat-staging-tests-2026' ||
      env.MOYASAR_QA_ENABLED !== 'true') reject(404, 'disabled');
  const uid = ctx.identity?.uid;
  if (ctx.role !== 'client' || !uid || ctx.guestAccess ||
      ctx.identity.claims?.firebase?.sign_in_provider === 'anonymous' ||
      uid !== env.MOYASAR_QA_CLIENT_UID) reject(403, 'forbidden');
  if (typeof key !== 'string' || !/^sk_test_[A-Za-z0-9_-]+$/.test(key)) reject(503, 'test_key_required');
  if (!body || typeof body !== 'object' || Object.keys(body).length !== 2 ||
      !['start','refresh'].includes(body.action) ||
      typeof body.publicId !== 'string' || !/^MK-[0-9]{3,18}$/.test(body.publicId)) reject(400, 'invalid_request');

  const db = ctx.coreDb;
  const {results: clients} = await db.prepare(
    "SELECT id FROM clients WHERE salon_id='staging' AND firebase_uid=? LIMIT 2"
  ).bind(uid).all();
  if (clients.length !== 1 || !clients[0].id) reject(403, 'forbidden');
  const client = clients[0].id;
  const {booking, invoice, due} = await readBalance(db, client, body.publicId);
  const find = () => db.prepare(
    "SELECT * FROM moyasar_qa_invoices WHERE salon_id='staging' AND booking_id=?"
  ).bind(booking).first();

  // Reserve BEFORE posting. A lost response must never lead to a second hosted invoice.
  let row = await find();
  if (!row && body.action === 'start') {
    const reference = 'MALIKAT TEST ' + crypto.randomUUID();
    const lock = await db.prepare(`
      INSERT INTO moyasar_qa_invoices
        (salon_id, booking_id, invoice_id, client_id, amount_halalas, reference, created_at)
      VALUES ('staging',?,?,?,?,?,?) ON CONFLICT DO NOTHING
    `).bind(booking, invoice, client, due, reference, new Date().toISOString()).run();
    if (lock.meta.changes === 1) {
      const created = await requestInvoice(fetcher, key, null, {
        amount: due, currency: 'SAR', description: reference,
        expired_at: new Date(Date.now() + 30 * 60000).toISOString(),
      });
      if (!uuid.test(created?.id) || created.amount !== due ||
          created.currency !== 'SAR' || created.description !== reference) reject(502, 'creation_uncertain');
      const updated = await db.prepare(`
        UPDATE moyasar_qa_invoices SET remote_id=?
        WHERE salon_id='staging' AND booking_id=? AND reference=? AND remote_id IS NULL
      `).bind(created.id, booking, reference).run();
      if (updated.meta.changes !== 1) reject(409, 'reconcile');
    }
    row = await find();
  }
  if (!row) reject(404, 'not_started');
  if (!uuid.test(row.remote_id)) reject(409, 'reconcile');
  if (row.invoice_id !== invoice || row.client_id !== client || row.amount_halalas !== due) reject(409, 'changed');
  // Only a fresh authenticated fetch is evidence. No browser callback can mark a payment paid.
  const remote = await requestInvoice(fetcher, key, row.remote_id);
  const current = await readBalance(db, client, body.publicId);
  if (current.booking !== booking || current.invoice !== invoice || current.due !== due) reject(409, 'changed');
  return inspect(remote, row);
}

// Webhooks have no client session. Check the actual linked client, the current
// unpaid balance and the exact payment in a freshly fetched invoice.
export async function verifyMoyasarTestEvent(env, event, fetcher = fetch) {
  const db = env.CORE_DB;
  const row = await db.prepare(`
    SELECT q.*, b.public_id FROM moyasar_qa_invoices q
    JOIN bookings b ON b.id=q.booking_id AND b.salon_id=q.salon_id AND b.client_id=q.client_id
    JOIN clients c ON c.id=q.client_id AND c.salon_id=q.salon_id
    WHERE q.salon_id='staging' AND q.remote_id=? AND c.firebase_uid=?
  `).bind(event.remote_id, env.MOYASAR_QA_CLIENT_UID).first();
  if (!row || !uuid.test(row.remote_id)) return 'review';
  const remote = await requestInvoice(fetcher, env.MOYASAR_TEST_SECRET_KEY, row.remote_id);
  const snapshot = inspect(remote, row);
  if (snapshot.state === 'pending') return 'queued';
  if (snapshot.state !== 'test_paid' || !remote.payments.some(p =>
    p?.id === event.payment_id && (p.status === 'paid' || p.status === 'captured')
  )) return 'review';
  const balance = await readBalance(db, row.client_id, row.public_id);
  return balance.booking === row.booking_id && balance.invoice === row.invoice_id &&
    balance.due === row.amount_halalas ? 'verified_test' : 'review';
}
