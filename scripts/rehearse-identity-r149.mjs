import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

// SQLite dump boundaries. Ignore quoted values, identifiers and comments.
// A trigger ends only at ; END ; (not CASE ... END ;).
function restore(db, sql) {
  const deferred = [];
  const tokens = /['"`\[;]|--|\/\*|[a-zA-Z_][a-zA-Z_0-9]*|[^\s]/g;
  let start=0, first='', create=false, trigger=false, previous='', before='', count=0;
  for (let m; (m=tokens.exec(sql));) {
    let token=m[0];
    if(token==='--' || token==='/*') {
      const end=token==='--'?'\n':'*/';
      const i=sql.indexOf(end,tokens.lastIndex);
      if(i<0 && token==='/*') throw Error('Incomplete comment');
      tokens.lastIndex=i<0?sql.length:i+end.length;
      continue;
    }
    if(["'",'"','`','['].includes(token)) {
      const close=token==='['?']':token;
      while(true) {
        const i=sql.indexOf(close,tokens.lastIndex);
        if(i<0) throw Error('Incomplete quoted token');
        tokens.lastIndex=i+1;
        if(close===']'||sql[i+1]!==close) break;
        tokens.lastIndex++;
      }
      token='quoted';
    } else token=token.toUpperCase();
    if(!first) {
      first=token;
      create=first==='CREATE';
      if(!['CREATE','INSERT','DELETE','PRAGMA','BEGIN','COMMIT','END',';','REPLACE'].includes(first))
        throw Error('Unexpected statement at '+m.index);
    } else if(create) {
      trigger=token==='TRIGGER';
      create=false;
    }
    if(token===';' && (!trigger || (previous==='END' && before===';'))) {
      const stmt=sql.slice(start,tokens.lastIndex);
      if(trigger) deferred.push(stmt);
      else if(!['BEGIN','COMMIT','END'].includes(first)) db.exec(stmt);
      start=tokens.lastIndex;
      count++;
      first=previous=before='';
      trigger=create=false;
    } else {
      before=previous;
      previous=token;
    }
  }
  assert(!first,'Incomplete SQL statement');
  for(const stmt of deferred) db.exec(stmt);
  assert(deferred.length>0,'No triggers in dump');
  console.log('Statements:',count,'Deferred triggers:',deferred.length);
}

async function run(bytes, attribution) {
  const db=new DatabaseSync(':memory:');
  const scalar=q=>Object.values(db.prepare(q).get())[0];
  const schema=()=>db.prepare("SELECT type,name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name").all();
  function check(label) {
    assert.equal(scalar('PRAGMA foreign_keys'),1);
    assert.equal(scalar('PRAGMA integrity_check'),'ok');
    assert(!db.prepare('PRAGMA foreign_key_check').get(),'Foreign key violation');
    assert.equal(scalar("SELECT count(*) FROM sqlite_schema WHERE type='view' AND name='client_identity_aliases'"),1);
    assert.equal(scalar("SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name='trg_core_client_identity_aliases_insert'"),1);
    db.prepare('SELECT * FROM client_identity_aliases LIMIT 0').all();
    const rows=['payroll_entries','employee_recurring_deductions','employee_payroll_obligations','employee_payroll_obligation_installments','payroll_approval_snapshots'].map(t=>scalar('SELECT count(*) FROM '+t));
    console.log(label,'integrity + FK OK, tables:',schema().filter(x=>x.type==='table').length,'payroll rows:',rows[0]);
    return rows;
  }
  try {
    db.exec('PRAGMA foreign_keys=OFF; BEGIN;');
    restore(db,bytes.toString('utf8'));
    db.exec('COMMIT; PRAGMA foreign_keys=ON;');
    const rows=check('Before');
    const initial = scalar('SELECT total_changes()');
    const tables = ['employee_profiles','user_employee_links','app_users','payroll_entries'];
    const fingerprint = () => tables.map(t => {
      const hash=createHash('sha256');
      for (const row of db.prepare('SELECT * FROM '+t+' ORDER BY id').iterate()) hash.update(JSON.stringify(row));
      return hash.digest('hex');
    });
    const prev=fingerprint();
    const migrations = attribution
      ? ['0147_employee_identity_corrections','0148_payroll_link_guards','0149_payroll_attribution']
      : ['0146_payroll_collections','0147_employee_identity_corrections','0148_payroll_link_guards'];
    for(const name of migrations) {
      const sql=readFileSync(new URL('../migrations/core/'+name+'.sql',import.meta.url),'utf8');
      const before=new Set(schema().map(x=>x.type+' '+x.name));
      db.exec('BEGIN');
      db.exec(sql);
      const expected=Array.from(sql.matchAll(/^CREATE (?:UNIQUE )?(TABLE|INDEX|TRIGGER|VIEW) (\w+)/gm),m=>m[1].toLowerCase()+' '+m[2]);
      assert(expected.length>0);
      assert.deepEqual(schema().map(x=>x.type+' '+x.name).filter(x=>!before.has(x)).sort(),expected.sort());
      assert.equal(scalar('SELECT total_changes()'),initial,'Migration modified rows');
      db.exec('COMMIT');
      console.log(name,expected.length,'objects OK');
    }
    assert.deepEqual(check('After'),rows);
    const fingerprintCache=fingerprint();
    assert(prev.every((v,i)=>v===fingerprintCache[i]),'Unexpected data changes');
    const sample=db.prepare(`SELECT id FROM employee_profiles e WHERE EXISTS
      (SELECT 1 FROM payroll_entries p WHERE p.salon_id=e.salon_id AND p.employee_id=e.id) LIMIT 1`).get();
    assert(sample,'Missing test profile');
    db.exec('SAVEPOINT probe');
    try {
      assert.throws(()=>db.prepare("UPDATE employee_profiles SET name=name||' test' WHERE id=?").run(sample.id),/employee_identity_correction_required/);
    } finally { db.exec('ROLLBACK TO probe; RELEASE probe'); }
    if (attribution) {
      const { rehearseAttribution } = await import('./rehearse-attribution-r151.mjs');
      await rehearseAttribution(db);
      assert.deepEqual(check('Rollback'),rows);
      assert.deepEqual(fingerprint(),prev);
      console.log('R151 LOCAL PASS');
    } else console.log('R149 LOCAL RESTORE PASS');
  } finally { db.close(); }
}
const [source,expected]=process.argv.slice(2);
assert(source && /^[a-f0-9]{64}$/i.test(expected),'Supply backup path and SHA256');
const bytes=readFileSync(source);
assert.equal(createHash('sha256').update(bytes).digest('hex'),expected.toLowerCase());
await run(bytes,process.argv[4]==='--r151');
