import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from '../scripts/moyasar-fixture.mjs';

const error = name => ({code: 'moyasar_qa:' + name});
const setup = t => { const f = fixture(); t.after(() => f.sql.close()); return f; };
test('real secret, non-staging, disabled, guest, different UID or staff never contact provider',async t=>{
  for (const mutate of [
    f=>f.env.MOYASAR_TEST_SECRET_KEY='sk_live_fake', f=>f.env.SALON_ID='main',
    f=>f.ctx.salonId='main', f=>f.env.FIREBASE_PROJECT_ID='production',
    f=>f.env.MOYASAR_QA_ENABLED='false', f=>f.ctx.guestAccess=true,
    f=>f.ctx.identity.uid='someone-else', f=>f.ctx.role='admin',
    f=>f.ctx.identity.claims={firebase:{sign_in_provider:'anonymous'}},
    f=>delete f.env.MOYASAR_QA_CLIENT_UID,
  ]) {
    const f=setup(t); mutate(f); await assert.rejects(f.run(),{name:'AppError'});
    assert.equal(f.calls.length,0);
  }
});
test('no client amount, payment flag, remote ID, return URL or third-party booking',async t=>{
  const f=setup(t);
  for (const extra of [{amount:1},{paid:true},{remoteId:'other'},{url:'https://invalid.example'}])
    await assert.rejects(f.run('start',extra),error('invalid_request'));
  f.sql.exec("UPDATE bookings SET client_id='other'");
  await assert.rejects(f.run(),error('unavailable'));
  assert.equal(f.calls.length,0);
});
test('cancelled, settled, duplicate, changed or sub-minimum balances fail closed',async t=>{
  for (const stmt of [
    "UPDATE bookings SET status='cancelled'", "UPDATE bookings SET deleted_at='x'",
    "UPDATE invoices SET status='paid',paid_halalas=70000", "INSERT INTO invoices SELECT * FROM invoices",
    "UPDATE invoices SET total_halalas=60000",
    "UPDATE invoices SET status='partial',paid_halalas=69950;UPDATE bookings SET payment_status='partial'",
  ]) {
    const f=setup(t); f.sql.exec(stmt);
    await assert.rejects(f.run(),{name:'AppError'}); assert.equal(f.calls.length,0);
  }
});
test('only unpaid remainder is sent, no customer data, refresh cannot initiate',async t=>{
  const f=setup(t);
  f.sql.exec("UPDATE invoices SET status='partial',paid_halalas=20000;UPDATE bookings SET payment_status='partial'");
  await assert.rejects(f.run('refresh'),error('not_started'));
  const result=await f.run();
  assert.equal(result.amountHalalas,50000);
  assert.equal(f.remote.amount,50000);
  assert.equal(f.remote.currency,'SAR');
  assert.ok(!JSON.stringify(f.remote).includes('MK-999999'));
});
test('racing checkouts and later retries issue a single POST',async t=>{
  const f=setup(t);
  const attempts=await Promise.allSettled([f.run(),f.run(),f.run()]);
  assert.ok(attempts.some(x=>x.status==='fulfilled'));
  for (const x of attempts) if(x.status==='rejected') assert.equal(x.reason.code,'moyasar_qa:reconcile');
  assert.equal((await f.run()).state,'pending');
  assert.equal(f.calls.filter(c=>c.method==='POST').length,1);
});
test('a lost create response cannot cause a second POST',async t=>{
  const f=setup(t);
  await assert.rejects(f.run('start',{},async (url,init)=>{await f.mock(url,init);throw Error();}),error('creation_uncertain'));
  await assert.rejects(f.run(),error('reconcile'));
  assert.equal(f.calls.length,1);
});
test('fresh invoice and matching paid transaction required, no financial side effects',async t=>{
  const f=setup(t); await f.run(); f.pay();
  const result=await f.run('refresh');
  assert.deepEqual(result,{mode:'test',amountHalalas:70000,currency:'SAR',state:'test_paid'});
  assert.equal(f.sql.prepare('SELECT paid_halalas FROM invoices').get().paid_halalas,0);
  assert.equal(f.sql.prepare('SELECT status FROM bookings').get().status,'pending');
  for (const values of [{currency:'USD'},{amount:2},{invoice_id:'wrong'},{refunded:1},{status:'failed'}]){
    f.pay(); Object.assign(f.remote.payments[0],values);
    await assert.rejects(f.run('refresh'),error('mismatch'));
  }
});
test('provider mismatch, extra paid attempt and external checkout host are rejected', async t=>{
  for(const change of [{amount:3},{currency:'USD'},{description:'other'}]) {
    const f=setup(t); await f.run(); Object.assign(f.remote,change);
    await assert.rejects(f.run('refresh'),error('mismatch'));
  }
  const f=setup(t); await f.run();
  f.remote.url='https://example.invalid/invoices/'+f.remote.id;
  await assert.rejects(f.run('refresh'),error('invalid_url'));
  f.pay(); f.remote.payments.push(f.remote.payments[0]);
  await assert.rejects(f.run('refresh'),error('mismatch'));
});
test('closed states expose no payment link and cannot be mistaken for paid',async t=>{
  const f=setup(t); await f.run();
  for(const state of ['failed','canceled','on_hold','expired','refunded','voided']) {
    f.remote.status=state;
    const result=await f.run('refresh');
    assert.equal(result.state,state); assert.equal(result.url,undefined);
  }
});
test('changing the invoice or booking during verification blocks a stale result',async t=>{
  const f=setup(t); await f.run(); f.pay();
  await assert.rejects(f.run('refresh',{},async (url,init)=>{
    f.sql.exec("UPDATE bookings SET total_halalas=65000;UPDATE invoices SET total_halalas=65000");
    return f.mock(url,init);
  }),error('changed'));
  await assert.rejects(f.run(),error('changed'));
  assert.equal(f.calls.filter(c=>c.method==='POST').length,1);
});
