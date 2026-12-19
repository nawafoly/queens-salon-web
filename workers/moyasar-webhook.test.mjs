import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from '../scripts/moyasar-fixture.mjs';
import { receiveMoyasarQA, retryMoyasarQA, moyasarWebhookPath } from './core/moyasar-qa-webhook.js';

async function create(t) {
  const f=fixture();
  t.after(()=>f.sql.close());
  await f.run();
  f.pay();
  const {sql,env,remote}=f;
  Object.assign(env,{CORE_DB:f.ctx.coreDb,MOYASAR_QA_WEBHOOK_ENABLED:'true',
    MOYASAR_QA_WEBHOOK_SECRET:crypto.randomUUID()});
  const event={id:crypto.randomUUID(),live:false,type:'payment_paid',
    secret_token:env.MOYASAR_QA_WEBHOOK_SECRET,data:{...remote.payments[0],source:{name:'private'}}};
  const jobs=[];
  const send=(body=event,provider=f.mock,options={})=>receiveMoyasarQA(
    new Request('https://staging.example'+moyasarWebhookPath,{
      method:'POST',headers:{'Content-Type':'application/json; charset=utf-8'},
      body:JSON.stringify(body),...options}),
    env,{waitUntil:job=>jobs.push(job)},provider);
  const rows=()=>sql.prepare('SELECT * FROM moyasar_qa_events ORDER BY rowid').all();
  const drain=()=>Promise.all(jobs.splice(0));
  const retry=async(provider=f.mock)=>{
    sql.exec("UPDATE moyasar_qa_events SET retry_after=0");
    await retryMoyasarQA(env,provider);
  };
  return {...f,event,send,rows,drain,retry};
}

test('only explicitly enabled staging accepts test events with a dedicated secret',async t=>{
  const f=await create(t);
  for (const [key,value] of Object.entries({SALON_ID:'main',FIREBASE_PROJECT_ID:'other',
    MOYASAR_QA_ENABLED:'false',MOYASAR_QA_WEBHOOK_ENABLED:'false',MOYASAR_TEST_SECRET_KEY:'sk_live_fake',
    MOYASAR_QA_WEBHOOK_SECRET:'short',MOYASAR_QA_CLIENT_UID:''})) {
    const prev=f.env[key]; f.env[key]=value;
    assert.equal((await f.send()).status,404); f.env[key]=prev;
  }
  for (const patch of [{live:true},{live:undefined},{secret_token:crypto.randomUUID()},{secret_token:null}])
    assert.equal((await f.send({...f.event,...patch})).status,403);
  assert.equal((await f.send(f.event,f.mock,{body:'x'.repeat(65537)})).status,400);
  assert.equal((await f.send(f.event,f.mock,{headers:{'Content-Type':'text/plain'}})).status,415);
  assert.deepEqual(f.rows(),[]);
});

test('payment delivered twice is checked once without storing secrets or touching sales',async t=>{
  const f=await create(t);
  const before=f.calls.length;
  const replies=await Promise.all([f.send(),f.send()]);
  assert.deepEqual(replies.map(r=>r.status),[204,204]);
  await f.drain();
  assert.equal(f.calls.length,before+1);
  assert.equal(f.calls.at(-1).method,'GET');
  assert.equal(f.rows().length,1);
  assert.equal(f.rows()[0].state,'verified_test');
  assert.equal(JSON.stringify(f.rows()).includes(f.event.secret_token),false);
  assert.equal(JSON.stringify(f.rows()).includes('private'),false);
  assert.equal(f.sql.prepare('SELECT paid_halalas FROM invoices').get().paid_halalas,0);
  assert.equal(f.sql.prepare('SELECT status FROM bookings').get().status,'pending');
  await f.send({...f.event,id:crypto.randomUUID()}); await f.drain();
  assert.deepEqual(f.rows().map(r=>r.state),['verified_test','review']);
});

test('payload alone cannot verify payment, and unrelated account events are ignored',async t=>{
  const f=await create(t);
  for(const e of [{type:'payment_failed'},{data:{}},{data:{...f.event.data,invoice_id:crypto.randomUUID()}}])
    assert.equal((await f.send({...f.event,...e})).status,204);
  assert.deepEqual(f.rows(),[]);
  f.remote.status='initiated';
  await f.send(); await f.drain();
  assert.equal(f.rows()[0].state,'queued');
  f.remote.status='paid';
  await f.retry();
  assert.equal(f.rows()[0].state,'verified_test');
});

test('provider, owner and booking mismatches require review',async t=>{
  for(const change of [
    f=>f.remote.amount++, f=>f.remote.payments[0].id=crypto.randomUUID(),
    f=>f.remote.payments[0].refunded=1, f=>f.env.MOYASAR_QA_CLIENT_UID='another',
    f=>f.sql.exec("UPDATE bookings SET status='cancelled'"),
    f=>f.sql.exec("UPDATE invoices SET paid_halalas=100"),
  ]) {
    const f=await create(t);
    change(f); await f.send(); await f.drain();
    assert.equal(f.rows()[0].state,'review');
  }
});

test('early acknowledgement, persistent retry after timeout and bounded retries',async t=>{
  const f=await create(t);
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const response=await f.send(f.event,async()=>{await gate; throw new Error();});
  assert.equal(response.status,204);
  assert.equal(f.rows()[0].state,'queued');
  release(); await f.drain();
  await retryMoyasarQA(f.env,f.mock);
  assert.equal(f.rows()[0].attempts,1);
  for(let i=0;i<6;i++) await f.retry(async()=>{throw new Error();});
  assert.equal(f.rows()[0].state,'review');
  assert.equal(f.rows()[0].attempts,5);
});

test('no acknowledgement on failed durable insert',async t=>{
  const f=await create(t);
  f.sql.exec('DROP TABLE moyasar_qa_events');
  assert.equal((await f.send()).status,503);
});

test('webhook verification only for pinned test webhook, without persisting code',async t=>{
  const f=await create(t);
  const data={webhook_id:crypto.randomUUID(),verification_code:'032144'};
  const e={...f.event,live:undefined,type:'webhook_verification',data};
  let hits=0;
  const provider=async(url,opts)=>{
    hits++;
    assert.equal(url,'https://api.moyasar.com/v1/webhooks/'+data.webhook_id+'/verify');
    assert.deepEqual(JSON.parse(opts.body),{code:data.verification_code});
    return Response.json({id:data.webhook_id,verified:true});
  };
  assert.equal((await f.send(e,provider)).status,403);
  f.env.MOYASAR_QA_WEBHOOK_ID=data.webhook_id;
  assert.equal((await f.send({...e,live:true},provider)).status,403);
  assert.equal((await f.send(e,provider)).status,204);
  assert.equal(hits,1);
  assert.deepEqual(f.rows(),[]);
});
