import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
const migration = file => readFileSync(new URL('../migrations/core/'+file+'.sql',import.meta.url),'utf8');
function setup(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE employee_profiles(id TEXT PRIMARY KEY,salon_id TEXT,name TEXT,firebase_uid TEXT,updated_at TEXT);
    CREATE TABLE payroll_entries(employee_id TEXT,salon_id TEXT);
    INSERT INTO employee_profiles VALUES('e','s','A','uid','v1');
    INSERT INTO payroll_entries VALUES('e','s');`);
  const auth=migration('0014_app_users_permissions');
  db.exec(auth.slice(auth.indexOf('CREATE TABLE IF NOT EXISTS app_users'),auth.indexOf('CREATE TABLE IF NOT EXISTS roles')));
  db.exec(`INSERT INTO app_users(id,salon_id,firebase_uid,created_at,updated_at)
    VALUES ('u','s','uid','1','1'),('v','s','other','1','1');
    INSERT INTO user_employee_links(id,salon_id,user_id,employee_id,link_status,updated_at)
    VALUES ('old','s','u','e','active','1');`);
  db.exec(migration('0147_employee_identity_corrections'));
  db.exec(migration('0148_payroll_link_guards'));
  return db;
}
const unlink="UPDATE user_employee_links SET link_status='unlinked' WHERE id='old'";
const add=(user,employee,id='next',status='active')=>
  `INSERT INTO user_employee_links(id,salon_id,user_id,employee_id,link_status,updated_at) VALUES ('${id}','s','${user}','${employee}','${status}','2')`;
const conflict=/payroll_identity_link_conflict/;
test('actual replacement batch rolls back both unlink operations',t=>{
  const db=setup(t);
  db.exec(add('v','f'));
  const src=readFileSync(new URL('./core/repositories/accounts.js',import.meta.url),'utf8');
  const body=src.slice(src.indexOf('export async function replaceEmployeeLink'),src.indexOf('export async function deleteEmployeeLink'));
  const sql=Array.from(body.matchAll(/sql: `([^`]+)`/g),m=>m[1]);
  assert.equal(sql.length,3);
  db.exec('BEGIN');
  try {
    db.prepare(sql[0]).run('2','2','s','v');
    db.prepare(sql[1]).run('2','2','s','e');
    assert.throws(()=>db.prepare(sql[2]).run('x','s','v','e',null,'2','2',null,null),conflict);
  } finally { db.exec('ROLLBACK'); }
  assert.equal(db.prepare("SELECT count(*) n FROM user_employee_links WHERE link_status='active'").get().n,2);
});
test('explicit unlink allowed, same pair may reconnect, reassignment blocked',t=>{
  const db=setup(t);
  db.exec(unlink);
  assert.throws(()=>db.exec(add('u','f')),conflict);
  assert.throws(()=>db.exec(add('v','e')),conflict);
  db.exec(add('u','e'));
});
test('pending activation cannot bypass the guard',t=>{
  const db=setup(t);
  db.exec(unlink);
  db.exec(add('v','e','p','pending'));
  assert.throws(()=>db.exec("UPDATE user_employee_links SET link_status='active' WHERE id='p'"),conflict);
});
test('preserve historical account and link identity',t=>{
  const db=setup(t);
  for (const query of ["UPDATE app_users SET firebase_uid='x' WHERE id='u'",
    "UPDATE user_employee_links SET user_id='v'","DELETE FROM user_employee_links",
    "UPDATE user_employee_links SET link_status='pending'",add('v','f','old')])
    assert.throws(()=>db.exec(query),conflict);
  db.exec("UPDATE app_users SET status='disabled' WHERE id='u'");
  db.exec("UPDATE employee_profiles SET firebase_uid=NULL");
  assert.throws(()=>db.exec("UPDATE employee_profiles SET firebase_uid='other'"),conflict);
});
test('unrelated profile and different salon payroll do not conflict',t=>{
  const db=setup(t);
  db.exec("INSERT INTO payroll_entries VALUES('f','other')");
  db.exec(add('v','f'));
  db.exec("UPDATE user_employee_links SET link_status='unlinked' WHERE user_id='v'");
  db.exec(add('v','g','another'));
});
