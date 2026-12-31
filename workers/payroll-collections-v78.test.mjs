import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { planStatement, listCollections, recordCollection, schedule } from './core/repositories/payroll-collections.js';
import { evaluateSaPayrollDeductionCompliance } from '../src/helpers/hr/saPayrollDeductionPolicy.js';

const terms = {ruleId:'r',salonId:'s',employeeId:'e',actor:'a',now:'2026-12-01',
  payroll:50000,start:'2026-12',end:'2027-04',
  plan:{externalHalalas:70000,principalHalalas:600000,agreement:'contract-01'}};
const transfer = {action:'receive',employeeId:'e',ruleId:'r',month:'2026-12',amount:70000,ref:'abc',received:'2020-01-01'};

function setup(t, before='') {
  const sql = new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  const migration = name => sql.exec(readFileSync(new URL('../migrations/core/'+name+'.sql',import.meta.url),'utf8'));
  migration('0030_employee_payroll_obligations');
  sql.exec(`
    CREATE TABLE payroll_entries(id TEXT,salon_id TEXT,employee_id TEXT,payroll_month TEXT,status TEXT, deductions_json TEXT DEFAULT '[]', insurance_deduction_halalas INTEGER,manual_deductions_halalas INTEGER,advances_halalas INTEGER,gross_salary_halalas INTEGER,absence_deduction_halalas INTEGER,missing_hours_deduction_halalas INTEGER);`);
  migration("0051_sa_payroll_deduction_compliance");
  migration("0052_sa_payroll_deduction_classification_audit");
  migration('0146_payroll_collections');
  sql.exec(before);
  const create = () => {
    const q = planStatement(terms);
    sql.exec('BEGIN');
    try {
      sql.exec(`INSERT INTO employee_recurring_deductions
        (id,salon_id,employee_id,title,deduction_kind,amount_halalas,start_payroll_month,end_payroll_month,
        reason,created_at,updated_at,labor_deduction_class)
        VALUES ('r','s','e','test','fixed_agreed',50000,'2026-12','2027-04','test','t','t','employer_loan')`);
      sql.prepare(q.sql).run(...q.params);
      sql.exec('COMMIT');
    } catch (e) { sql.exec('ROLLBACK'); throw e; }
  };
  const db = { prepare: q => ({bind: (...args) => ({
    first:()=>sql.prepare(q).get(...args),all:()=>({results:sql.prepare(q).all(...args)}),run:()=>({meta:sql.prepare(q).run(...args)})
  })}) };
  db.batch=async statements=>{sql.exec('BEGIN');try{const rows=statements.map(s=>s.run());sql.exec('COMMIT');return rows;}catch(e){sql.exec('ROLLBACK');throw e;}};
  return {sql,db,create,read:async()=> (await listCollections(db,'s','e'))[0],
    post:(extra={},salon='s')=>recordCollection(db,salon,{...transfer,...extra},'actor')};
}

test('five periods, exact principal, no payroll cap override',()=>{
  assert.equal(schedule(terms.start,terms.end).length,5);
  assert.throws(()=>planStatement({...terms,payroll:50001}));
  assert.throws(()=>schedule('2026-13','2027-04'));
  const result=evaluateSaPayrollDeductionCompliance({capBaseHalalas:200000,
    items:[{amountHalalas:50000,laborDeductionClass:'employer_loan',trusted:true,evidenceReference:'test'}]});
  assert.equal(result.employerLoanCapHalalas,20000);
  assert.equal(result.compliant,false);
});
test('external partial receipts, duplicate protection and reversal',async t=>{
  const {create,read,post,sql}=setup(t);
  create();
  assert.equal((await read()).remaining,600000);
  await post({amount:30000});
  await assert.rejects(post({amount:1,ref:' ABC '}),/UNIQUE/);
  await assert.rejects(post({amount:40001,ref:'def'}),/collection_invalid/);
  await post({amount:40000,ref:'def'});
  assert.equal((await read()).remaining,530000);
  assert.equal(sql.prepare('SELECT amount_halalas FROM employee_recurring_deductions').get().amount_halalas,50000);
  const id=(await read()).months[0].history.find(h=>h.ref==='ABC').id;
  const undo={action:'void',id,reason:'incorrect'};
  await post(undo);
  await assert.rejects(post(undo));
  assert.equal((await read()).remaining,560000);
  assert.throws(()=>sql.exec('DELETE FROM payroll_collection_receipts'));
  assert.throws(()=>sql.exec('UPDATE employee_recurring_deductions SET amount_halalas=120000'));
});
test('scope, period, date, amount and closed payroll guards',async t=>{
  const {create,read,post,db}=setup(t);
  create();
  for(const x of [{employeeId:'z'},{month:'2027-05'},{amount:-10},{amount:0.1},{received:'2099-01-01'},{received:'2024-02-31'}])
    await assert.rejects(post(x));
  await assert.rejects(post({},'other'));
  assert.deepEqual(await listCollections(db,'other','e'),[]);
  assert.equal((await read()).remaining,600000);
  const locked=setup(t,"INSERT INTO payroll_entries(id,salon_id,employee_id,payroll_month,status) VALUES ('x','s','e','2026-12','paid')");
  assert.throws(locked.create,/collection_conflict/);
  assert.equal(locked.sql.prepare('SELECT count(*) n FROM employee_recurring_deductions').get().n,0);
});
test('salary share follows paid entry and reversal, independently of bank',async t=>{
  const {create,sql,read,post}=setup(t);
  create();
  await post();
  sql.exec(`INSERT INTO payroll_entries(id,salon_id,employee_id,payroll_month,status) VALUES ('p','s','e','2026-12','draft');
    INSERT INTO employee_payroll_obligations
    (id,salon_id,employee_id,recurring_deduction_id,obligation_kind,source_type,original_payroll_month,
     original_amount_halalas,remaining_amount_halalas,reason,created_at,updated_at)
    VALUES ('o','s','e','r','other','recurring_deduction','2026-12',50000,0,'test','t','t');
    INSERT INTO employee_payroll_obligation_installments
    (id,salon_id,obligation_id,sequence_no,target_payroll_month,amount_halalas,status,applied_payroll_entry_id,applied_at,decision_reason,created_at,updated_at)
    VALUES ('i','s','o',1,'2026-12',50000,'applied','p','t','test','t','t')`);
  assert.equal((await read()).remaining,530000);
  sql.exec("UPDATE payroll_entries SET status='paid'");
  assert.equal((await read()).remaining,480000);
  sql.exec("UPDATE employee_payroll_obligation_installments SET status='scheduled'");
  assert.equal((await read()).remaining,530000);
});

test('real recurring creation and payroll preview exclude bank receipts, overlap rolls back',async t=>{
  const {db,sql}=setup(t);
  const {savePayrollRecurringDeduction, listPayrollObligationDeductions}=await import('./core/repositories/payroll-obligations.js');
  const input={employeeId:'e',title:'Loan',reason:'Contract',deductionKind:'fixed_agreed',
    amountHalalas:50000,startPayrollMonth:terms.start,endPayrollMonth:terms.end,
    laborDeductionClass:'employer_loan',evidenceReference:'signed-123',collectionPlan:terms.plan};
  const save=()=>savePayrollRecurringDeduction(db,'s',input,{uid:'actor'});
  const rule=await save();
  await assert.rejects(save());
  assert.equal(sql.prepare('SELECT count(*) n FROM employee_recurring_deductions').get().n,1);
  const preview=()=>listPayrollObligationDeductions(db,'s',{employeeId:'e',payrollMonth:terms.start});
  const before=await preview();
  assert.equal(before.length,1);
  assert.equal(before[0].amountHalalas,50000);
  await recordCollection(db,'s',{...transfer,ruleId:rule.id},'actor');
  assert.deepEqual(await preview(),before);
});

test('a paused legacy deduction cannot be reactivated over the new plan',t=>{
  const {create,sql}=setup(t);
  sql.exec(`INSERT INTO employee_recurring_deductions
    (id,salon_id,employee_id,title,deduction_kind,amount_halalas,start_payroll_month,end_payroll_month,
     reason,created_at,updated_at,status)
    VALUES ('old','s','e','legacy','other',120000,'2026-12','2027-04','test','t','t','paused')`);
  create();
  assert.throws(()=>sql.exec("UPDATE employee_recurring_deductions SET status='active' WHERE id='old'"),/collection_conflict/);
});
