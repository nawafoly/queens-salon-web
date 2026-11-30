import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { handleAttendanceRequest } from "./attendance-worker.js";

function d1(sqlite) {
  const bind = (sql, parameters = []) => ({
    first: async () => sqlite.prepare(sql).get(...parameters) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...parameters) }),
  });
  return {
    prepare: sql => ({ ...bind(sql), bind: (...parameters) => bind(sql, parameters) }),
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const result = await Promise.all(statements.map(statement => statement.all()));
        sqlite.exec("COMMIT");
        return result;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

function fixture(t) {
  const punches = new DatabaseSync(":memory:");
  const directory = new DatabaseSync(":memory:");
  t.after(() => { punches.close(); directory.close(); });
  const migrations = new URL("./attendance-migrations/", import.meta.url);
  for (const name of readdirSync(migrations).filter(name => name.endsWith(".sql")).sort()) {
    punches.exec(readFileSync(new URL(name, migrations), "utf8"));
  }
  directory.exec(`
    CREATE TABLE employee_profiles (salon_id TEXT, id TEXT, firebase_uid TEXT, name TEXT);
    CREATE TABLE app_users (salon_id TEXT, id TEXT, firebase_uid TEXT, status TEXT, deleted_at TEXT);
    CREATE TABLE user_employee_links (salon_id TEXT, user_id TEXT, employee_id TEXT, link_status TEXT);
    INSERT INTO employee_profiles VALUES
      ('demo','employee-a','uid-a','Employee A'),('demo','employee-b','uid-b','Employee B'),
      ('demo','employee-unlinked',NULL,'Unlinked'),('foreign','employee-b','uid-a','Foreign');
  `);
  const insert = punches.prepare(`INSERT INTO attendance_records
    (id, employee_uid, employee_doc_id, type, server_time, location_lat, location_lng,
     location_accuracy, result, accuracy_accepted, created_by_uid, created_by_role, created_at, updated_at, work_date)
    VALUES (?, ?, ?, 'check_in', ?, 0, 0, 1, 'allowed', 1, 'local', 'owner',
       '2026-11-02', '2026-11-02', '2026-11-02')`);
  const add = (id, uid, doc, minute) =>
    insert.run(id, uid, doc, `2026-11-02T10:${minute}:00.000Z`);
  const get = async (params, requester = {
    uid: "owner", runtime: { isActive: true, permissions: ["attendance.view"] },
  }) => {
    const url = new URL("https://worker.test/attendance/records");
    url.search = new URLSearchParams({ snapshot: "required", limit: "1", ...params });
    const response = await handleAttendanceRequest({
      request: new Request(url), url, db: d1(punches), directoryDb: d1(directory),
      salonId: "demo", resolveRequesterContext: async () => ({ ok: true, ...requester }),
    });
    return { status: response.status, body: await response.json() };
  };
  return { punches, add, get };
}

test("Worker snapshot rejects a same-count edit and a cursor moved to another employee", async t => {
  const f = fixture(t);
  f.add("a1", "uid-a", "employee-a", "00");
  f.add("a2", "uid-a", "employee-a", "10");
  f.add("b1", "uid-b", "employee-b", "20");
  const first = await f.get({ employeeDocId: "employee-a" });
  assert.equal(first.status, 200, JSON.stringify(first));
  assert.equal(first.body.total, 2);
  assert.equal(first.body.records[0].id, "a2");
  assert.equal((await f.get({ employeeDocId: "employee-b", cursor: first.body.nextCursor })).status, 400);
  f.punches.exec("UPDATE attendance_records SET server_time='2026-11-02T10:12:00.000Z' WHERE id='a1'");
  const next = await f.get({ employeeDocId: "employee-a", cursor: first.body.nextCursor });
  assert.equal(next.status, 409);
  assert.equal(next.body.message, "attendance_snapshot_changed");
});

test("Worker keeps contradictory attendance visible to admin and rejects scoped attribution", async t => {
  const f = fixture(t);
  f.add("conflict", "uid-a", "employee-b", "00");
  const admin = await f.get({});
  assert.equal(admin.status, 200);
  assert.equal(admin.body.records[0].id, "conflict");
  for (const employeeDocId of ["employee-a", "employee-b"]) {
    const scoped = await f.get({ employeeDocId });
    assert.equal(scoped.status, 409);
    assert.equal(scoped.body.message, "attendance_record_ownership_conflict");
  }
});

test("Worker accepts a canonical document without Firebase and requires an active link for own reads", async t => {
  const f = fixture(t);
  f.add("doc-only", "employee-unlinked", "employee-unlinked", "00");
  const doc = await f.get({ employeeDocId: "employee-unlinked" });
  assert.equal(doc.status, 200);
  assert.equal(doc.body.employee.employeeUid, "");
  assert.equal(doc.body.total, 1);
  const denied = await f.get({ employeeUid: "uid-a" }, {
    uid: "uid-a", runtime: { isActive: true, permissions: ["attendance.own.view"] },
    userData: { linkedEmployeeId: "employee-b" },
  });
  assert.equal(denied.status, 403);
});
