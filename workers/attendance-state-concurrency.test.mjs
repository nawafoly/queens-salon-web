import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sqliteD1 } from "./test-support/sqlite-d1.mjs";

const source = readFileSync(new URL("./attendance-worker.js", import.meta.url), "utf8");
const start = source.indexOf("async function readEffectiveAttendanceState(");
const end = source.indexOf("export function evaluateCheckInWindow(", start);
assert.ok(start >= 0 && end > start);
const readState = new Function("normalizeText", "readAttendanceState", source.slice(start, end) + "\nreturn readEffectiveAttendanceState;")(value => String(value ?? "").trim(), async (db, uid) => db.prepare("SELECT * FROM attendance_state WHERE employee_uid = ?").bind(uid).first());

test("stale expiry cannot close a newer check-in", async t => {
  const db = sqliteD1();
  t.after(() => db.database.close());
  db.database.exec("CREATE TABLE attendance_state (employee_uid TEXT PRIMARY KEY, employee_doc_id TEXT, status TEXT, last_type TEXT, last_record_id TEXT, last_server_time TEXT, last_location_lat REAL, last_location_lng REAL, last_location_accuracy REAL, last_zone_id TEXT, updated_at TEXT, work_date TEXT, shift_end_at TEXT, checkout_deadline_at TEXT, expired_incomplete INTEGER DEFAULT 0)");
  await db.prepare("INSERT INTO attendance_state (employee_uid, status, last_record_id, work_date, shift_end_at, checkout_deadline_at) VALUES (?, ?, ?, ?, ?, ?)").bind("employee", "checked_in", "old-punch", "2026-12-07", "2026-12-07T20:00:00Z", "2026-12-07T23:00:00Z").run();
  const racingDb = {...db, prepare(sql) {
    if (sql.includes("SET status =")) {
      db.database.prepare("UPDATE attendance_state SET last_record_id = ?, work_date = ?, shift_end_at = ?, checkout_deadline_at = ? WHERE employee_uid = ?").run("new-punch", "2026-12-08", "2026-12-08T20:00:00Z", "2026-12-08T23:00:00Z", "employee");
    }
    return db.prepare(sql);
  }};
  const result = await readState({db:racingDb, employeeUid:"employee", now:"2026-12-08T15:00:00Z"});
  assert.equal(result.status, "checked_in");
  assert.equal(result.last_record_id, "new-punch");
  const saved = await db.prepare("SELECT * FROM attendance_state").first();
  assert.equal(saved.status, "checked_in");
  assert.equal(saved.expired_incomplete, 0);
});
