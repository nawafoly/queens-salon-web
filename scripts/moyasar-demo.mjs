// Run with Node 24. No network access in the default mode.
import { receiveMoyasarQA, moyasarWebhookPath } from '../workers/core/moyasar-qa-webhook.js';
import { fixture } from './moyasar-fixture.mjs';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
const {run,env,sql,pay,calls,ctx,remote,mock} = fixture();
try {
  if (process.argv.length === 2) {
    console.log('MALIKAT | محاكاة محلية بدون اتصال بميسر');
    const invoice = await run();
    await run();
    console.log('الحجز التجريبي MK-999999 | المبلغ',invoice.amountHalalas / 100,'ريال');
    console.log('عدد الفواتير عند الضغط مرتين', calls.filter(c => c.method === 'POST').length);
    console.log('قبل الدفع',invoice.state);
    pay();
    Object.assign(env,{CORE_DB:ctx.coreDb,MOYASAR_QA_WEBHOOK_ENABLED:'true',
      MOYASAR_QA_WEBHOOK_SECRET:crypto.randomUUID()});
    const event={id:crypto.randomUUID(),type:'payment_paid',live:false,
      secret_token:env.MOYASAR_QA_WEBHOOK_SECRET,data:remote.payments[0]};
    const jobs=[];
    for (let n=0;n<2;n++) {
      const response=await receiveMoyasarQA(new Request('https://staging.example'+moyasarWebhookPath,{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(event)
      }),env,{waitUntil:p=>jobs.push(p)},mock);
      if (!response.ok) throw new Error('demo_webhook_failed');
    }
    await Promise.all(jobs);
    const verified=sql.prepare("SELECT COUNT(*) n FROM moyasar_qa_events WHERE state='verified_test'").get().n;
    if (verified !== 1) throw new Error('demo_webhook_failed');
    console.log('عدد مرات التحقق الناجح بعد وصول نفس الإشعار مرتين',verified);
    console.log('بعد محاكاة الدفع',(await run('refresh')).state);
    console.log('الرصيد المسجل كمدفوع في حسابات الصالون',sql.prepare('SELECT paid_halalas FROM invoices').get().paid_halalas);
  } else if (process.argv.length === 3 && process.argv[2] === '--test') {
    // Optional: one hosted sandbox invoice, with no access to a real database.
    env.MOYASAR_TEST_SECRET_KEY = process.env.MOYASAR_TEST_SECRET_KEY;
    delete process.env.MOYASAR_TEST_SECRET_KEY;
    const start = await run('start',{},fetch);
    console.log('Moyasar TEST | 700 SAR | بيانات تجريبية فقط');
    if (start.url) {
      console.log(start.url);
      const prompt = createInterface({input: stdin,output: stdout});
      try {
        while (true) {
          const answer = await prompt.question('اضغط Enter للتحقق من الفاتورة أو q للخروج: ');
          if (answer.trim() === 'q') break;
          const current = await run('refresh',{},fetch);
          console.log(current.state);
          if (current.state !== 'pending') break;
        }
      } finally { prompt.close(); }
    } else { console.log(start.state); }
  } else throw new Error('invalid_mode');
} catch (err) {
  console.error(err.code?.startsWith('moyasar_qa:') ? err.code : 'demo_unavailable');
  process.exitCode=1;
} finally {sql.close();}
