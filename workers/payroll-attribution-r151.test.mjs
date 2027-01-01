import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { listOwnPayroll, listPayrollEntries, readPayrollEntry } from './core/repositories/payroll-attribution.js';

const sqlDir=new URL('../migrations/core/',import.meta.url);
const db=new DatabaseSync(':memory:');
const api={__fakeD1:true,all:(sql,args)=>db.prepare(sql).all(...args),first:(sql,args)=>db.prepare(sql).get(...args)};
const add=`INSERT INTO payroll_entries(id,salon_id,employee_id,payroll_month,status,
  net_salary_halalas,created_at,updated_at,employee_name,notes,audit_log_json)
  VALUES (?,?,?,?,?,357000,'t','t','Old','private','[]')`;
const assign=`INSERT INTO payroll_attributions(salon_id,entry_id,recorded_employee_id,beneficiary_id,
  payroll_month,snapshot_id,actor_uid,evidence_ref,reason)
  VALUES ('s','entry','old',?,'2026-11',?,'actor','document','reviewed')`;
for (const file of readdirSync(sqlDir).filter(x=>/^\d{4}_.*\.sql$/.test(x)&&Number(x.slice(0,4))<=149).sort()) {
  // Seed locked historical rows before the attendance evidence guard was introduced.
  if (file.startsWith('0109_')) {
  db.exec(`INSERT INTO employee_profiles(id,salon_id,name,created_at,updated_at) VALUES
   ('old','s','Old','t','t'),('new','s','New','t','t'),('outside','x','Other','t','t')`);
  db.prepare(add).run('entry','s','old','2026-11','approved');
  db.prepare(add).run('prior','s','old','2026-10','paid');
  db.prepare(add).run('draft','s','new','2026-12','draft');
  for (let v=1;v<=3;v++) db.prepare(`INSERT INTO payroll_approval_snapshots
    (id,salon_id,payroll_entry_id,employee_id,payroll_month,approval_version,approved_net_halalas,
     approved_at,entry_snapshot_json,created_at) VALUES (?,'s','entry','old','2026-11',?,357000,'t','{}','t')`).run('v'+v,v);
  db.exec(`INSERT INTO employee_profiles(id,salon_id,name,created_at,updated_at)
    VALUES ('legacy','main','Original','t','t')`);
  for (const month of ['2026-09','2026-11']) {
    db.prepare(add).run(month,'main','legacy',month,'approved');
    for (let v=1;v<=3;v++) db.prepare(`INSERT INTO payroll_approval_snapshots
      (id,salon_id,payroll_entry_id,employee_id,payroll_month,approval_version,approved_net_halalas,
       approved_at,entry_snapshot_json,created_at) VALUES (?,'main',?,'legacy',?,?,357000,'t','{}','t')`).run(month+v,month,month,v);
  }
  }
  db.exec(readFileSync(new URL(file,sqlDir),'utf8'));
}
function setup(t) {
  db.exec('SAVEPOINT fixture');
  t.after(()=>db.exec('ROLLBACK TO fixture; RELEASE fixture'));
  return ()=>db.prepare(assign).run('new','v3');
}
test('list, report data and detail resolve without rewriting the original evidence',async t=>{
  const apply=setup(t);
  const records=()=>['payroll_entries','payroll_approval_snapshots'].map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY id').all());
  const before=records();
  assert.equal((await readPayrollEntry(api,'s','entry')).employee_id,'old');
  apply();
  const rows=await listPayrollEntries(api,'s',{employeeId:'new',payrollMonth:'2026-11'});
  assert.equal(rows.length,1);
  assert.equal(rows[0].employee_name,'New');
  assert.equal(rows[0].net_salary_halalas,357000);
  assert.deepEqual(rows[0],await readPayrollEntry(api,'s','entry'));
  assert.deepEqual(records(),before);
  await assert.rejects(readPayrollEntry(api,'x','entry'),/not_found/);
});
test('portal isolates owners, suppresses drafts and private history',async t=>{
  setup(t)();
  assert.deepEqual((await listOwnPayroll(api,'s','old')).map(r=>r.id),['prior']);
  const mine=await listOwnPayroll(api,'s','new');
  assert.deepEqual(mine.map(r=>r.id),['entry']);
  assert.equal(mine[0].employee_id,'new');
  assert(!('notes' in mine[0] || 'audit_log_json' in mine[0]));
  assert.deepEqual(await listOwnPayroll(api,'x','new'),[]);
  await assert.rejects(listOwnPayroll(api,'s',''));
});
test('stale snapshot, wrong tenant and existing destination month rejected',t=>{
  const apply=setup(t);
  for (const pair of [['new','v2'],['outside','v3'],['old','v3']])
    assert.throws(()=>db.prepare(assign).run(...pair),/attribution_invalid/);
  db.prepare(add).run('duplicate','s','new','2026-11','draft');
  assert.throws(apply,/attribution_conflict/);
});
test('duplicate, replace, reopen, delete and audit rewrite rejected',t=>{
  const apply=setup(t);
  apply();
  assert.throws(apply,/attribution_conflict/);
  for (const sql of [add,add.replace('INSERT','INSERT OR REPLACE')])
    assert.throws(()=>db.prepare(sql).run('other','s','new','2026-11','draft'),/attribution_conflict/);
  for(const sql of [
    "UPDATE payroll_entries SET payroll_month='2026-11' WHERE id='draft'",
    "UPDATE payroll_entries SET status='draft' WHERE id='entry'",
    "DELETE FROM payroll_entries WHERE id='entry'",
    "DELETE FROM payroll_attributions",
    "UPDATE payroll_attributions SET reason='changed'"
  ]) assert.throws(()=>db.exec(sql),/attribution_locked/);
});
test('full rehearsal runs and rolls back against a synthetic six-snapshot history',async t=>{
  setup(t);
  const {rehearseAttribution}=await import('../scripts/rehearse-attribution-r151.mjs');
  await rehearseAttribution(db);
});
test('attributed employee retains link protection even without a physical payroll row',t=>{
  setup(t)();
  db.exec(`INSERT INTO app_users(id,salon_id,firebase_uid,created_at,updated_at)
      VALUES ('u1','s','uid1','t','t'),('u2','s','uid2','t','t');
    INSERT INTO user_employee_links(id,salon_id,employee_id,user_id,link_status,updated_at)
      VALUES ('l1','s','new','u1','active','t');
    UPDATE user_employee_links SET link_status='unlinked' WHERE id='l1';`);
  assert.throws(()=>db.exec("DELETE FROM user_employee_links WHERE id='l1'"),/payroll_identity_link_conflict/);
  assert.throws(()=>db.exec(`INSERT INTO user_employee_links(id,salon_id,employee_id,user_id,link_status,updated_at)
    VALUES ('l2','s','new','u2','active','t')`),/payroll_identity_link_conflict/);
});
