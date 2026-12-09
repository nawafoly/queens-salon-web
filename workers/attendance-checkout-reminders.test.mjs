import test from "node:test";
import assert from "node:assert/strict";
import { resolveCheckoutReminderStage, runCheckoutReminders } from "./core/repositories/attendance-checkout-reminders.js";

const end = "2026-12-08T20:00:00.000Z";
const deadline = "2026-12-08T23:00:00.000Z";

for (const [now,expected] of [
  ["2026-12-08T19:59:00Z",null],
  ["2026-12-08T20:00:00Z",null],
  ["2026-12-08T20:14:59Z",null],
  ["2026-12-08T20:15:00Z","reminder"],
  ["2026-12-08T21:59:59Z","reminder"],
  ["2026-12-08T22:00:00Z","final"],
  ["2026-12-08T23:00:00Z","final"],
  ["2026-12-08T23:00:01Z","incomplete"],
]) {
  test("Reminder boundary: " + now, () => {
    assert.equal(resolveCheckoutReminderStage(end,deadline,now),expected);
  });
}

test("Invalid dates fail closed", () => {
  assert.equal(resolveCheckoutReminderStage("invalid",deadline,end),null);
  assert.equal(resolveCheckoutReminderStage(end,end,end),null);
});

test("Overnight checkout reminder uses the actual shift end", () => {
  assert.equal(resolveCheckoutReminderStage("2026-12-09T01:00:00Z","2026-12-09T04:00:00Z","2026-12-09T01:15:00Z"),"reminder");
});

test("Foreign tenant attendance binding is rejected", async () => {
  await assert.rejects(runCheckoutReminders({},{},"main",{bindingSalonId:"foreign"}),/ATTENDANCE_BINDING_TENANT_MISMATCH/);
});

test("Missing activation date disables reminders", async () => {
  assert.deepEqual(await runCheckoutReminders({},{},"main",{bindingSalonId:"main"}),{enabled:false,created:0});
});

test("Missing attendance database fails closed", async () => {
  await assert.rejects(runCheckoutReminders({},null,"main"),/ATTENDANCE_BINDING_REQUIRED/);
});


import { sqliteD1 } from "./test-support/sqlite-d1.mjs";

test("checkout notification persistence and replay", async t => {
  const core = sqliteD1();
  const attendance = sqliteD1();
  t.after(() => { core.database.close(); attendance.database.close(); });
  core.database.exec(`
    CREATE TABLE app_users(id TEXT, salon_id TEXT, firebase_uid TEXT, status TEXT, deleted_at TEXT);
    CREATE TABLE user_employee_links(user_id TEXT, salon_id TEXT, employee_id TEXT, link_status TEXT);
    CREATE TABLE employee_profiles(id TEXT, salon_id TEXT, name TEXT, status TEXT);
    CREATE TABLE employee_notifications(id TEXT PRIMARY KEY, salon_id TEXT, target_uid TEXT, type TEXT, title TEXT, body TEXT, route TEXT, created_at TEXT, updated_at TEXT);
    INSERT INTO app_users VALUES ('user','main','uid','active',NULL);
    INSERT INTO user_employee_links VALUES ('user','main','employee','active');
    INSERT INTO employee_profiles VALUES ('employee','main','Synthetic employee','active');
  `);
  attendance.database.exec(`
    CREATE TABLE attendance_state(employee_uid TEXT, employee_doc_id TEXT, last_record_id TEXT, work_date TEXT, shift_end_at TEXT, checkout_deadline_at TEXT, last_type TEXT, status TEXT, expired_incomplete INTEGER);
    CREATE TABLE attendance_records(id TEXT, employee_uid TEXT, work_date TEXT, type TEXT, result TEXT, server_time TEXT, employee_doc_id TEXT, shift_end_at TEXT, checkout_deadline_at TEXT);
    INSERT INTO attendance_state VALUES ('uid','employee','punch','2026-12-08','2026-12-08T20:00:00.000Z','2026-12-08T23:00:00.000Z','check_in','checked_in',0);
    INSERT INTO attendance_records(id,employee_uid,work_date,type,result,server_time) VALUES ('punch','uid','2026-12-08','check_in','allowed','2026-12-08T12:00:00.000Z');
  `);
  const options = {bindingSalonId:"main",from:"2026-12-08T00:00:00.000Z",now:"2026-12-08T20:15:00.000Z"};
  await attendance.prepare("UPDATE attendance_records SET employee_doc_id=?,shift_end_at=?,checkout_deadline_at=?").bind("employee",end,deadline).run(); await attendance.prepare("DELETE FROM attendance_state").run(); const first = await runCheckoutReminders(core,attendance,"main",options);
  assert.equal(first.created,1);
  const replay = await runCheckoutReminders(core,attendance,"main",options);
  assert.equal(replay.created,0);
  const notification = await core.prepare("SELECT * FROM employee_notifications").first();
  assert.equal(notification.target_uid,"uid");
  assert.equal(notification.salon_id,"main");
  assert.equal(notification.route,"/employee/attendance");
  attendance.database.exec("INSERT INTO attendance_records(id,employee_uid,work_date,type,result,server_time) VALUES ('out','uid','2026-12-08','check_out','allowed','2026-12-08T20:30:00.000Z')");
  await attendance.prepare("UPDATE attendance_records SET employee_doc_id=? WHERE id=?").bind("employee","out").run(); const afterCheckout = await runCheckoutReminders(core,attendance,"main",{...options,now:"2026-12-08T22:00:00.000Z"});
  assert.equal(afterCheckout.created,0);
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM employee_notifications").first()).n,1);
});
