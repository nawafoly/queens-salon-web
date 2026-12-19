// Node-only SQLite fixture for isolated payment rehearsal. Never imported by the app.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { moyasarQA } from '../workers/core/moyasar-qa.js';

export function fixture() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(`
    CREATE TABLE clients (salon_id TEXT, firebase_uid TEXT, id TEXT);
    CREATE TABLE bookings (salon_id TEXT, id TEXT, public_id TEXT, client_id TEXT,
      status TEXT, total_halalas INTEGER, payment_status TEXT,
      deleted_at TEXT, cancelled_at TEXT, completed_at TEXT);
    CREATE TABLE invoices (salon_id TEXT, id TEXT, booking_id TEXT, client_id TEXT,
      status TEXT, total_halalas INTEGER, paid_halalas INTEGER);
    INSERT INTO clients VALUES('staging','fake-uid','client-1');
    INSERT INTO bookings VALUES('staging','b1','MK-999999','client-1','pending',70000,'unpaid',NULL,NULL,NULL);
    INSERT INTO invoices VALUES('staging','i1','b1','client-1','unpaid',70000,0);
  `);
  sql.exec(readFileSync(new URL('./moyasar-staging.sql', import.meta.url), 'utf8'));
  const ctx = {
    salonId: 'staging', role: 'client', identity: { uid: 'fake-uid' },
    coreDb: {
      prepare(query) {
        const statement = sql.prepare(query);
        return {bind: (...args) => ({
          all: async () => ({results: statement.all(...args)}),
          first: async () => statement.get(...args),
          run: async () => ({meta: {changes: statement.run(...args).changes}}),
        })};
      },
    },
  };
  const env = {
    SALON_ID:'staging', FIREBASE_PROJECT_ID:'malikat-staging-tests-2026',
    MOYASAR_QA_ENABLED:'true', MOYASAR_QA_CLIENT_UID:'fake-uid',
    MOYASAR_TEST_SECRET_KEY:'sk_test_offline',
  };
  const calls = [];
  const remote = {};
  function pay() {
    remote.status = 'paid';
    remote.payments = [{id:crypto.randomUUID(), invoice_id:remote.id, status:'paid',
      currency:'SAR', amount:remote.amount, refunded:0}];
  }
  async function mock(url, init) {
    calls.push({url,method:init.method});
    if (init.method === 'POST') {
      const id = crypto.randomUUID();
      Object.assign(remote, JSON.parse(init.body), {id,status:'initiated',payments:[],
        url:'https://checkout.moyasar.com/invoices/' + id});
      return Response.json(remote,{status:201});
    }
    if (url !== 'https://api.moyasar.com/v1/invoices/' + remote.id) throw new Error('unexpected invoice');
    return Response.json(remote);
  }
  const run = (action='start', extra={}, fetcher=mock) =>
    moyasarQA(ctx,env,{publicId:'MK-999999',action,...extra},fetcher);
  return {ctx,env,remote,sql,run,calls,mock,pay};
}
