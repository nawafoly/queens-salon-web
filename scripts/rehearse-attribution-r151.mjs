import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { listOwnPayroll, listPayrollEntries, readPayrollEntry } from '../workers/core/repositories/payroll-attribution.js';

// Invoked only by the offline in-memory restore. No persistent employee identifiers.
export async function rehearseAttribution(db) {
  assert.equal(db.prepare('PRAGMA database_list').get().file,'');
  const api={__fakeD1:true,all:(sql,args)=>db.prepare(sql).all(...args),first:(sql,args)=>db.prepare(sql).get(...args)};
  const testId='R151_LOCAL_ONLY';
  const candidates=db.prepare(`SELECT p.id,p.employee_id,s.id AS snapshot
    FROM payroll_entries p JOIN payroll_approval_snapshots s
    ON s.payroll_entry_id=p.id AND s.salon_id=p.salon_id
    AND s.employee_id=p.employee_id AND s.payroll_month=p.payroll_month
    WHERE p.salon_id='main' AND p.payroll_month='2026-11' AND p.status='approved'
    AND p.net_salary_halalas=357000 AND s.approved_net_halalas=357000 AND s.approval_version=3`).all();
  assert(candidates.length===1,'Ambiguous local fixture');
  const [{id,employee_id:old,snapshot}]=candidates;
  const history=()=>['payroll_entries','payroll_approval_snapshots','payroll_carryover_adjustments',
    'employee_recurring_deductions','user_employee_links','app_users'].map(table=>
      createHash('sha256').update(JSON.stringify(db.prepare('SELECT * FROM '+table+' ORDER BY id').all())).digest('hex'));
  const original=history();
  assert.equal(db.prepare("SELECT count(*) n FROM payroll_approval_snapshots WHERE salon_id='main' AND employee_id=?").get(old).n,6);
  db.exec('SAVEPOINT local151');
  try {
    db.prepare(`INSERT INTO employee_profiles(id,salon_id,name,status,show_on_about,
      include_in_employee_management,rating,reviews_count,created_at,updated_at)
      VALUES (?,'main','Test beneficiary','active',0,1,0,0,datetime('now'),datetime('now'))`).run(testId);
    db.prepare(`INSERT INTO payroll_attributions(salon_id,entry_id,recorded_employee_id,
      beneficiary_id,payroll_month,snapshot_id,actor_uid,evidence_ref,reason)
      VALUES ('main',?,?,?,'2026-11',?,'local','local-fixture','in-memory test')`).run(id,old,testId,snapshot);
    assert(!(await listOwnPayroll(api,'main',old)).some(r=>r.id===id));
    const mine=await listOwnPayroll(api,'main',testId);
    assert(mine.length===1 && mine[0].id===id && mine[0].net_salary_halalas===357000);
    const list=await listPayrollEntries(api,'main',{employeeId:testId,payrollMonth:'2026-11'});
    assert(list.length===1 && list[0].id===id);
    assert((await readPayrollEntry(api,'main',id)).employee_id===testId);
    assert.throws(()=>db.prepare(`INSERT INTO payroll_entries
      (id,salon_id,employee_id,payroll_month,status,created_at,updated_at)
      VALUES ('local_dup','main',?,'2026-11','draft','t','t')`).run(testId),/payroll_attribution_conflict/);
    assert.deepEqual(history(),original);
    console.log('Portal, list, detail, duplicate guard, unchanged payroll and six snapshots OK');
  } finally { db.exec('ROLLBACK TO local151; RELEASE local151'); }
  assert.equal(db.prepare('SELECT count(*) n FROM payroll_attributions').get().n,0);
  assert.deepEqual(history(),original);
}
