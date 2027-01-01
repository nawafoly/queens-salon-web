import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { identityStatement } from './core/repositories/employee-identity.js';

const old = {id:'e', salon_id:'main', name:'أمل', firebase_uid:'account', updated_at:'v1'};
const next = {...old, name:'أمل علي', updated_at:'v2'};
const proof = {previousName:old.name, reason:'تصحيح الاسم', reference:'HR-01'};
const make = (p=proof, allowed=true, after=next, revision='v1', uid='manager') =>
  identityStatement(old,after,{identityCorrection:p},{uid},allowed,true,revision);
function setup(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE employee_profiles(id TEXT PRIMARY KEY,salon_id TEXT,name TEXT,firebase_uid TEXT,updated_at TEXT);
    CREATE TABLE payroll_entries(employee_id TEXT,salon_id TEXT,employee_name TEXT);
    INSERT INTO employee_profiles VALUES('e','main','أمل','account','v1');
    INSERT INTO payroll_entries VALUES('e','main','أمل');`);
  db.exec(readFileSync(new URL('../migrations/core/0147_employee_identity_corrections.sql',import.meta.url),'utf8'));
  return db;
}
const save = (db,statement=make()) => db.prepare(statement.sql).run(...statement.params);
const update = "UPDATE employee_profiles SET name='أمل علي', updated_at='v2' WHERE id='e'";
test('authorized correction keeps historical name and stores immutable audit',t=>{
  const db=setup(t);
  db.exec('BEGIN');
  save(db);
  db.exec(update+'; COMMIT');
  assert.equal(db.prepare('SELECT name FROM employee_profiles').get().name,next.name);
  assert.equal(db.prepare('SELECT employee_name FROM payroll_entries').get().employee_name,old.name);
  assert.equal(db.prepare('SELECT actor_uid FROM employee_identity_corrections').get().actor_uid,'manager');
  assert.throws(()=>db.exec('DELETE FROM employee_identity_corrections'),/immutable/);
  assert.throws(()=>db.exec("UPDATE employee_identity_corrections SET reason='edited'"),/immutable/);
  assert.throws(()=>save(db),/employee_changed/);
});
test('permission, actor, reason, prior name and reference required',()=>{
  for(const attempt of [()=>make(null),()=>make(proof,false),()=>make({...proof,reference:''}),
    ()=>make({...proof,reason:''}),()=>make({...proof,previousName:'x'}),()=>make(proof,true,next,'v1','')])
    assert.throws(attempt);
  assert.equal(make(null,false,old),null);
});
test('stale preconditions rejected at both layers',t=>{
  const db=setup(t);
  assert.throws(()=>make(proof,true,next,'stale'));
  db.exec("UPDATE employee_profiles SET updated_at='v3'");
  assert.throws(()=>save(db),/employee_changed/);
});
test('direct rename, account substitution and profile detach blocked',t=>{
  const db=setup(t);
  assert.throws(()=>db.exec(update),/correction_required/);
  assert.throws(()=>db.exec("UPDATE employee_profiles SET firebase_uid='new'"),/replacement_blocked/);
  for(const firebase_uid of ['new',null]) assert.throws(()=>make(proof,true,{...old,firebase_uid}));
});
test('wrong tenant or different target cannot use an audit, batch rollback leaves no history',t=>{
  const db=setup(t);
  const op=make();
  op.params[0]='other';
  assert.throws(()=>save(db,op),/employee_changed/);
  db.exec('BEGIN');
  save(db);
  assert.throws(()=>db.exec("UPDATE employee_profiles SET name='other', updated_at='v2'"),/correction_required/);
  db.exec('ROLLBACK');
  assert.equal(db.prepare('SELECT count(*) AS n FROM employee_identity_corrections').get().n,0);
});
test('another salon payroll does not lock the profile',t=>{
  const db=setup(t);
  db.exec("UPDATE payroll_entries SET salon_id='other'");
  db.exec(update);
});
