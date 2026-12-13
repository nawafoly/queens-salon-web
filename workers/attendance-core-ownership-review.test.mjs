import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sqliteD1 } from "./test-support/sqlite-d1.mjs";
import { prepareAttendanceOperation, commitAttendanceOperation, processAttendanceOperation } from "./attendance-operations.js";
import { adjustAttendanceRecords } from "./attendance-worker.js";
import attendanceWorker from "./malikat-attendance-worker.js";

test("Staging health and CORS use only the configured test environment", async () => {
  const env = { SALON_ID: "staging", ATTENDANCE_DB_SALON_ID: "staging",
    FIREBASE_PROJECT_ID: "isolated-staging", CORS_ALLOWED_ORIGINS: "https://preview.invalid",
    CORE_DB: {}, ATTENDANCE_DB: {} };
  const health = origin => attendanceWorker.fetch(new Request("https://local.invalid/health", {
    headers: { Origin: origin },
  }), env);
  const ok = await health("https://preview.invalid");
  assert.equal(ok.headers.get("access-control-allow-origin"), "https://preview.invalid");
  assert.equal((await ok.json()).salonId, "staging");
  const other = await health("http://localhost:5173");
  assert.equal(other.headers.get("access-control-allow-origin"), null);
  await assert.rejects(attendanceWorker.fetch(new Request("https://local.invalid/health"),
    { ...env, FIREBASE_PROJECT_ID: "" }), /staging_firebase_project_required/);
});

// Small disposable fixture. No migration runner or remote bindings.
function fixture(t) {
  const db = sqliteD1();
  t.after(() => db.database.close());
  db.database.exec(`
    CREATE TABLE attendance_operations (
      id TEXT PRIMARY KEY, salon_id TEXT, employee_uid TEXT, employee_id TEXT,
      work_date TEXT, request_hash TEXT, actor_json TEXT, required_permissions TEXT,
      reason TEXT, before_records TEXT, after_records TEXT, response_json TEXT,
      next_attempt_at TEXT, created_at TEXT, updated_at TEXT,
      snapshot_matches INTEGER CHECK(snapshot_matches=1),
      status TEXT DEFAULT 'pending', origin TEXT DEFAULT 'admin',
      attempts INTEGER DEFAULT 0, lease_token TEXT, lease_until TEXT, last_error TEXT, reconciliation_json TEXT
    );
    CREATE TABLE attendance_records (
      id TEXT PRIMARY KEY, employee_uid TEXT, employee_doc_id TEXT, type TEXT,
      server_time TEXT, work_date TEXT, result TEXT, source TEXT, updated_at TEXT,
      client_time TEXT, device_info TEXT, created_by_uid TEXT, created_by_email TEXT,
      created_by_role TEXT, created_at TEXT, location_lat REAL, location_lng REAL, location_accuracy REAL,
      zone_id TEXT, zone_name TEXT, zone_type TEXT, allowed_zone_ids TEXT, distance_meters REAL,
      rejection_reason TEXT, accuracy_accepted INTEGER, shift_end_at TEXT, checkout_deadline_at TEXT
    );
    CREATE TABLE attendance_device_assignments (employee_uid TEXT, device_id TEXT, first_seen_at TEXT,
      last_seen_at TEXT, records_count INTEGER, allowed_count INTEGER, rejected_count INTEGER, updated_at TEXT);
    CREATE TABLE attendance_state (employee_uid TEXT PRIMARY KEY, employee_doc_id TEXT, status TEXT,
      last_type TEXT, last_record_id TEXT, last_server_time TEXT, last_location_lat REAL, last_location_lng REAL,
      last_location_accuracy REAL, last_zone_id TEXT, updated_at TEXT, work_date TEXT,
      shift_end_at TEXT, checkout_deadline_at TEXT, expired_incomplete INTEGER);
    CREATE TABLE attendance_monthly_summaries (employee_uid TEXT, employee_doc_id TEXT, year_month TEXT);
  `);
  return db;
}

test("0010 compiles against the operation columns without applying DDL", t => {
  const db = fixture(t).database;
  const read = file => readFileSync(new URL("./attendance-migrations/" + file, import.meta.url), "utf8");
  const base = read("0007_attendance_operations.sql").split(");")[0];
  const sql = read("0010_core_employee_pending.sql");
  for (const column of ["salon_id", "employee_id", "origin", "status"]) {
    assert.ok(base.includes(column + " TEXT NOT NULL"));
  }
  assert.match(sql, /UNIQUE INDEX[\s\S]+attendance_operations\(salon_id, employee_id\)\s+WHERE status <> 'completed' AND origin = 'admin'/);
  assert.ok(db.prepare("EXPLAIN " + sql).all().length);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_schema WHERE name='attendance_operations_core_pending'").get().n, 0);
});

test("the read-only rollout check detects pending aliases, tenant drift and repeated punches", t => {
  const db = fixture(t).database;
  const query = readFileSync("scripts/hr-staging-readiness.sql", "utf8");
  db.exec(`INSERT INTO attendance_operations (id, salon_id, employee_id, employee_uid, status)
             VALUES ('a','staging','core','core','pending'),
                    ('b','staging','core','linked','needs_attention'),
                    ('c','other','core','linked','completed');
           INSERT INTO attendance_records (id,employee_doc_id,employee_uid,work_date,type,result)
             VALUES ('a','core','core','2026-08-10','check_in','allowed'),
                    ('b','core','linked','2026-08-10','check_in','allowed');`);
  db.exec("PRAGMA query_only=ON");
  const row = db.prepare(query).get();
  assert.equal(row.index_present, 0);
  assert.equal(row.duplicate_groups, 1);
  assert.equal(row.pending_admin, 2);
  assert.equal(row.unexpected_tenant, 1);
  assert.equal(row.repeated_punch_groups, 1);
});

const operation = {
  id: "edit", salonId: "staging", employeeUid: "login", employeeId: "core",
  date: "2026-08-10", actor: { uid: "operator" }, requestHash: "review", permissions: [],
};

test("an active reconciliation lease survives a change in login key", async t => {
  const db = fixture(t);
  db.database.exec(`
    INSERT INTO attendance_operations(id,salon_id,employee_id,employee_uid,lease_until,next_attempt_at)
    VALUES ('prior','staging','core','core','2099-01-01','2000-01-01'),
           ('next','staging','core','login',NULL,'2000-01-01');
  `);
  let attempts = 0;
  const reconcile = async () => { attempts++; return {}; };
  const pending = await processAttendanceOperation(db, "next", reconcile);
  assert.equal(pending.status, "pending");
  assert.equal(attempts, 0);
  db.database.exec("UPDATE attendance_operations SET lease_until=NULL, status='completed' WHERE id='prior'");
  await processAttendanceOperation(db, "next", reconcile);
  await processAttendanceOperation(db, "next", reconcile);
  assert.equal(attempts, 1);
});

test("editing after linking retains original creator and never duplicates an attendance record during a Core outage", async t => {
  const db = fixture(t);
  const core = sqliteD1();
  t.after(() => core.database.close());
  core.database.exec(`
    CREATE TABLE employee_profiles(id TEXT, salon_id TEXT, firebase_uid TEXT);
    INSERT INTO employee_profiles VALUES ('core','staging','login');
    CREATE TABLE app_users(id TEXT, salon_id TEXT, firebase_uid TEXT, status TEXT, deleted_at TEXT);
    CREATE TABLE user_employee_links(salon_id TEXT,user_id TEXT,employee_id TEXT,link_status TEXT);
  `);
  db.database.exec(`INSERT INTO attendance_records(id,employee_uid,employee_doc_id,type,server_time,
    work_date,result,created_by_uid) VALUES ('original','core','core','check_in',
    '2026-08-10T05:00:00Z','2026-08-10','allowed','original-actor')`);
  const edit = permission => adjustAttendanceRecords(new Request("https://local.invalid/attendance/admin-adjustment", {
    method: "POST", headers: {"Content-Type":"application/json"},
    body: JSON.stringify({employeeDocId:"core",date:operation.date,checkInTime:"09:00",operationId:"review-edit"}),
  }), db, core, "staging", {uid:"operator",runtime:{role:"hr",isActive:true,permissionsAllow:[permission],permissionsDeny:[]}});
  assert.equal((await edit("attendance.records.create")).status, 403);
  assert.equal((await edit("attendance.records.update")).status, 202);
  assert.equal((await edit("attendance.records.update")).status, 202);
  assert.equal((await edit("attendance.records.create")).status, 403);
  const rows = (await db.prepare("SELECT * FROM attendance_records").all()).results;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "original");
  assert.equal(rows[0].server_time, "2026-08-10T06:00:00.000Z");
  assert.equal(rows[0].created_by_uid, "original-actor");
  assert.equal(JSON.parse(rows[0].source).adjustedByUid, "operator");
  const state = await db.prepare("SELECT * FROM attendance_state").first();
  assert.equal(state.employee_uid, "login");
  assert.equal(state.employee_doc_id, "core");
  const logs = (await db.prepare("SELECT * FROM attendance_operations").all()).results;
  assert.equal(logs.length, 1);
  assert.equal(logs[0].status, "pending");
});

for (const conflict of [false, true]) {
  test("post-link audit and cache invalidation, conflicting owner = " + conflict, async t => {
    const db = fixture(t);
    db.database.exec(`
      INSERT INTO attendance_records(id,employee_uid,employee_doc_id,work_date,type)
      VALUES('original','core','core','2026-08-10','check_in');
      INSERT INTO attendance_monthly_summaries VALUES
        ('core','core','2026-08'), ('login','core','2026-08'), ('login','other','2026-08');
    `);
    const op = await prepareAttendanceOperation(db, operation);
    assert.equal(JSON.parse(op.before)[0].id, "original");
    if (conflict) db.database.exec("INSERT INTO attendance_records(id,employee_uid,employee_doc_id,work_date) VALUES('ambiguous','different','core','2026-08-10')");
    const write = () => commitAttendanceOperation(db, op, [
      db.prepare("UPDATE attendance_records SET updated_at='changed' WHERE id='original'"),
    ], { ok: true });
    if (conflict) {
      await assert.rejects(write(), /snapshot_matches/);
      assert.equal((await db.prepare("SELECT updated_at FROM attendance_records WHERE id='original'").first()).updated_at, null);
      assert.equal((await db.prepare("SELECT COUNT(*) n FROM attendance_operations").first()).n, 0);
      assert.equal((await db.prepare("SELECT COUNT(*) n FROM attendance_monthly_summaries").first()).n, 3);
    } else {
      await write();
      const log = await db.prepare("SELECT * FROM attendance_operations").first();
      assert.equal(JSON.parse(log.after_records)[0].updated_at, "changed");
      assert.deepEqual((await db.prepare("SELECT employee_doc_id FROM attendance_monthly_summaries").all()).results, [{employee_doc_id: "other"}]);
    }
  });
}
