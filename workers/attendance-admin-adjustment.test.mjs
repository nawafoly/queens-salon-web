import test from "node:test";
import assert from "node:assert/strict";
import { listAttendance } from "./core/repositories/attendance.js";
import { migratedD1 } from "./test-support/sqlite-d1.mjs";
import {
  adjustAttendanceRecords,
  clearAttendanceRecordsForDay,
  parseRiyadhDateTime,
  resolveCanonicalAttendanceIdentity,
} from "./attendance-worker.js";

const CANONICAL_UID = "eqnFOm4TtWdAjpLeG4XopdEj24I2";
const CORE_ID = "1002";

function rowObject(row) {
  return row == null ? null : { ...row };
}

function createFixture() {
  const attendanceDb = migratedD1("../attendance-migrations/");
  const coreDb = migratedD1("../../migrations/core/");

  const attendanceSqlite = attendanceDb.database;
  const coreSqlite = coreDb.database;

  const timestamp = "2026-01-01T00:00:00.000Z";

  coreSqlite.prepare(`
    INSERT INTO employee_profiles (
      id, salon_id, firebase_uid, name, status,
      created_at, updated_at
    )
    VALUES (?, 'main', ?, 'Isolated attendance employee',
            'active', ?, ?)
  `).run(CORE_ID, CANONICAL_UID, timestamp, timestamp);

  coreSqlite.prepare(`
    INSERT INTO employee_employment (
      salon_id, employee_id, employment_status,
      start_date, base_salary_halalas,
      expected_work_days, expected_work_hours,
      daily_scheduled_hours, attendance_payroll_mode,
      social_insurance_category,
      social_insurance_effective_from,
      gosi_wage_mode, created_at, updated_at
    )
    VALUES (
      'main', ?, 'active', '2026-01-01',
      300000, 30, 240, 8, 'required',
      'non_saudi', '2026-01-01',
      'derived', ?, ?
    )
  `).run(CORE_ID, timestamp, timestamp);

  return {
    attendanceSqlite,
    coreSqlite,
    attendanceDb,
    coreDb,
  };
}

function insertRecord(database, {
  id,
  uid = CANONICAL_UID,
  docId = CORE_ID,
  type,
  serverTime,
  createdByRole = "staff",
}) {
  database.prepare(`
    INSERT INTO attendance_records (
      id, employee_uid, employee_doc_id, type, server_time, client_time,
      location_lat, location_lng, location_accuracy, zone_id, zone_name,
      zone_type, allowed_zone_ids, distance_meters, result,
      rejection_reason, accuracy_accepted, device_info, source,
      created_by_uid, created_by_email, created_by_role, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, NULL, NULL, NULL, '[]', NULL,
              'allowed', NULL, 1, '{}', '{}', 'seed', 'seed@example.com', ?, ?, ?)
  `).run(
    id,
    uid,
    docId,
    type,
    serverTime,
    serverTime,
    createdByRole,
    serverTime,
    serverTime
  );
}

function setState(database, { recordId, type, serverTime }) {
  database.prepare(`
    INSERT INTO attendance_state (
      employee_uid, employee_doc_id, status, last_type, last_record_id,
      last_server_time, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(employee_uid) DO UPDATE SET
      employee_doc_id = excluded.employee_doc_id,
      status = excluded.status,
      last_type = excluded.last_type,
      last_record_id = excluded.last_record_id,
      last_server_time = excluded.last_server_time,
      updated_at = excluded.updated_at
  `).run(
    CANONICAL_UID,
    CORE_ID,
    type === "check_in" ? "checked_in" : "checked_out",
    type,
    recordId,
    serverTime,
    serverTime
  );
}

function requester(permissions = []) {
  return {
    uid: "admin-user",
    email: "admin@example.com",
    runtime: {
      isActive: true,
      role: "hr",
      permissionsAllow: permissions,
      permissionsDeny: [],
    },
  };
}

function adjustmentRequest(body) {
  return new Request("https://attendance.test/attendance/admin-adjustment", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function json(response) {
  return response.json();
}

function dayRows(database, date) {
  const start = `${date}T00:00:00.000Z`;
  const next = new Date(Date.parse(start) + 24 * 60 * 60 * 1000).toISOString();
  return database
    .prepare(
      "SELECT * FROM attendance_records WHERE employee_uid = ? AND server_time >= ? AND server_time < ? ORDER BY server_time, id"
    )
    .all(CANONICAL_UID, start, next)
    .map((row) => ({ ...row }));
}

test("canonical attendance resolves typed identities without interchanging them", async () => {
  const { coreDb } = createFixture();

  const fromCoreId = await resolveCanonicalAttendanceIdentity(coreDb, "main", {
    employeeDocId: CORE_ID,
  });

  const fromFirebaseUid = await resolveCanonicalAttendanceIdentity(coreDb, "main", {
    employeeUid: CANONICAL_UID,
  });

  const fromBoth = await resolveCanonicalAttendanceIdentity(coreDb, "main", {
    employeeUid: CANONICAL_UID,
    employeeDocId: CORE_ID,
  });

  for (const identity of [fromCoreId, fromFirebaseUid, fromBoth]) {
    assert.equal(identity.ok, true);
    assert.equal(identity.employeeUid, CANONICAL_UID);
    assert.equal(identity.employeeDocId, CORE_ID);
  }
});

test("admin edits existing check-in and check-out without changing the other side", async () => {
  const { attendanceSqlite, attendanceDb, coreDb } = createFixture();
  insertRecord(attendanceSqlite, {
    id: "in-1",
    type: "check_in",
    serverTime: "2026-08-16T12:17:00.505Z",
  });
  insertRecord(attendanceSqlite, {
    id: "out-1",
    type: "check_out",
    serverTime: "2026-08-16T20:02:49.730Z",
  });

  let response = await adjustAttendanceRecords(
    adjustmentRequest({
      employeeUid: CANONICAL_UID,
      employeeDocId: CORE_ID,
      date: "2026-08-16",
      checkInTime: "15:18",
    }),
    attendanceDb,
    coreDb,
    "main",
    requester(["attendance.records.update"])
  );
  assert.equal(
    response.status,
    200,
    JSON.stringify(
      attendanceSqlite.prepare(
        "SELECT id, status, last_error FROM attendance_operations"
      ).all()
    )
  );

  let rows = attendanceSqlite
    .prepare("SELECT id, employee_uid, employee_doc_id, type, server_time FROM attendance_records ORDER BY id")
    .all()
    .map((row) => ({ ...row }));
  assert.equal(rows.find((row) => row.id === "in-1").server_time, "2026-08-16T12:18:00.000Z");
  assert.equal(rows.find((row) => row.id === "out-1").server_time, "2026-08-16T20:02:49.730Z");
  assert.equal(rows.find((row) => row.id === "in-1").employee_uid, CANONICAL_UID);
  assert.equal(rows.find((row) => row.id === "in-1").employee_doc_id, CORE_ID);

  response = await adjustAttendanceRecords(
    adjustmentRequest({
      employeeUid: CANONICAL_UID,
      employeeDocId: CORE_ID,
      date: "2026-08-16",
      checkOutTime: "23:03",
    }),
    attendanceDb,
    coreDb,
    "main",
    requester(["attendance.records.update"])
  );
  assert.equal(
    response.status,
    200,
    JSON.stringify(
      attendanceSqlite.prepare(
        "SELECT id, status, last_error FROM attendance_operations"
      ).all()
    )
  );

  rows = attendanceSqlite
    .prepare("SELECT id, type, server_time FROM attendance_records ORDER BY id")
    .all()
    .map((row) => ({ ...row }));
  assert.equal(rows.find((row) => row.id === "in-1").server_time, "2026-08-16T12:18:00.000Z");
  assert.equal(rows.find((row) => row.id === "out-1").server_time, "2026-08-16T20:03:00.000Z");
});

test("adding a missing checkout to an existing day requires update, not create", async () => {
  const { attendanceSqlite, attendanceDb, coreDb } = createFixture();
  insertRecord(attendanceSqlite, {
    id: "in-only",
    type: "check_in",
    serverTime: "2026-08-17T06:00:00.000Z",
  });

  const response = await adjustAttendanceRecords(
    adjustmentRequest({
      employeeUid: CANONICAL_UID,
      employeeDocId: CORE_ID,
      date: "2026-08-17",
      checkOutTime: "18:00",
    }),
    attendanceDb,
    coreDb,
    "main",
    requester(["attendance.records.update"])
  );
  const payload = await json(response);

  assert.equal(
    response.status,
    200,
    JSON.stringify(
      attendanceSqlite.prepare(
        "SELECT id, status, last_error FROM attendance_operations"
      ).all()
    )
  );
  assert.equal(payload.records[0].action, "created");
  assert.equal(
    attendanceSqlite
      .prepare("SELECT COUNT(*) AS count FROM attendance_records WHERE type='check_out'")
      .get().count,
    1
  );
});

test("manual attendance day creation uses create permission and Riyadh clock conversion", async () => {
  const { attendanceSqlite, attendanceDb, coreDb } = createFixture();
  const response = await adjustAttendanceRecords(
    adjustmentRequest({
      employeeUid: CANONICAL_UID,
      employeeDocId: CORE_ID,
      date: "2026-08-18",
      checkInTime: "08:00",
      checkOutTime: "12:30",
    }),
    attendanceDb,
    coreDb,
    "main",
    requester(["attendance.records.create"])
  );

  assert.equal(
    response.status,
    200,
    JSON.stringify(
      attendanceSqlite.prepare(
        "SELECT id, status, last_error FROM attendance_operations"
      ).all()
    )
  );
  const rows = attendanceSqlite
    .prepare("SELECT type, server_time FROM attendance_records ORDER BY server_time")
    .all()
    .map((row) => ({ ...row }));
  assert.deepEqual(rows, [
    { type: "check_in", server_time: "2026-08-18T05:00:00.000Z" },
    { type: "check_out", server_time: "2026-08-18T09:30:00.000Z" },
  ]);
});

test("selective clear checkout preserves check-in and rebuilds state", async () => {
  const { attendanceSqlite, attendanceDb, coreDb } = createFixture();
  insertRecord(attendanceSqlite, {
    id: "clear-out-in",
    type: "check_in",
    serverTime: "2026-08-19T06:00:00.000Z",
  });
  insertRecord(attendanceSqlite, {
    id: "clear-out-out",
    type: "check_out",
    serverTime: "2026-08-19T15:00:00.000Z",
  });
  setState(attendanceSqlite, {
    recordId: "clear-out-out",
    type: "check_out",
    serverTime: "2026-08-19T15:00:00.000Z",
  });

  const response = await adjustAttendanceRecords(
    adjustmentRequest({
      employeeUid: CANONICAL_UID,
      employeeDocId: CORE_ID,
      date: "2026-08-19",
      clearCheckOut: true,
    }),
    attendanceDb,
    coreDb,
    "main",
    requester(["attendance.records.delete"])
  );
  const payload = await json(response);

  assert.equal(
    response.status,
    200,
    JSON.stringify(
      attendanceSqlite.prepare(
        "SELECT id, status, last_error FROM attendance_operations"
      ).all()
    )
  );
  assert.equal(payload.clearedRecords, 1);
  assert.equal(attendanceSqlite.prepare("SELECT COUNT(*) AS count FROM attendance_records WHERE type='check_in'").get().count, 1);
  assert.equal(attendanceSqlite.prepare("SELECT COUNT(*) AS count FROM attendance_records WHERE type='check_out'").get().count, 0);
  const state = rowObject(attendanceSqlite.prepare("SELECT status, last_type, last_record_id FROM attendance_state WHERE employee_uid=?").get(CANONICAL_UID));
  assert.deepEqual(state, {
    status: "checked_in",
    last_type: "check_in",
    last_record_id: "clear-out-in",
  });
});

test("selective clear check-in preserves checkout", async () => {
  const { attendanceSqlite, attendanceDb, coreDb } = createFixture();
  insertRecord(attendanceSqlite, {
    id: "clear-in-in",
    type: "check_in",
    serverTime: "2026-08-20T06:00:00.000Z",
  });
  insertRecord(attendanceSqlite, {
    id: "clear-in-out",
    type: "check_out",
    serverTime: "2026-08-20T15:00:00.000Z",
  });
  setState(attendanceSqlite, {
    recordId: "clear-in-out",
    type: "check_out",
    serverTime: "2026-08-20T15:00:00.000Z",
  });

  const response = await adjustAttendanceRecords(
    adjustmentRequest({
      employeeUid: CANONICAL_UID,
      employeeDocId: CORE_ID,
      date: "2026-08-20",
      clearCheckIn: true,
    }),
    attendanceDb,
    coreDb,
    "main",
    requester(["attendance.records.delete"])
  );

  assert.equal(
    response.status,
    200,
    JSON.stringify(
      attendanceSqlite.prepare(
        "SELECT id, status, last_error FROM attendance_operations"
      ).all()
    )
  );
  assert.equal(attendanceSqlite.prepare("SELECT COUNT(*) AS count FROM attendance_records WHERE type='check_in'").get().count, 0);
  assert.equal(attendanceSqlite.prepare("SELECT COUNT(*) AS count FROM attendance_records WHERE type='check_out'").get().count, 1);
  const state = rowObject(attendanceSqlite.prepare("SELECT status, last_type, last_record_id FROM attendance_state WHERE employee_uid=?").get(CANONICAL_UID));
  assert.deepEqual(state, {
    status: "checked_out",
    last_type: "check_out",
    last_record_id: "clear-in-out",
  });
});

test("authorized explicit full-day clear removes the day and derived state", async () => {
  const { attendanceSqlite, attendanceDb, coreDb } = createFixture();
  insertRecord(attendanceSqlite, {
    id: "full-in",
    type: "check_in",
    serverTime: "2026-08-21T06:00:00.000Z",
  });
  insertRecord(attendanceSqlite, {
    id: "full-out",
    type: "check_out",
    serverTime: "2026-08-21T15:00:00.000Z",
  });
  setState(attendanceSqlite, {
    recordId: "full-out",
    type: "check_out",
    serverTime: "2026-08-21T15:00:00.000Z",
  });

  const response = await adjustAttendanceRecords(
    adjustmentRequest({
      employeeUid: CANONICAL_UID,
      employeeDocId: CORE_ID,
      date: "2026-08-21",
      action: "clear",
      clear: true,
    }),
    attendanceDb,
    coreDb,
    "main",
    requester(["attendance.records.delete"])
  );
  const payload = await json(response);

  assert.equal(
    response.status,
    200,
    JSON.stringify(
      attendanceSqlite.prepare(
        "SELECT id, status, last_error FROM attendance_operations"
      ).all()
    )
  );
  assert.equal(payload.clearedRecords, 2);
  assert.equal(attendanceSqlite.prepare("SELECT COUNT(*) AS count FROM attendance_records").get().count, 0);
  assert.equal(attendanceSqlite.prepare("SELECT COUNT(*) AS count FROM attendance_state").get().count, 0);
});

test("unauthorized create, update, and delete are rejected independently", async () => {
  {
    const { attendanceDb, coreDb } = createFixture();
    const response = await adjustAttendanceRecords(
      adjustmentRequest({
        employeeUid: CANONICAL_UID,
        employeeDocId: CORE_ID,
        date: "2026-08-22",
        checkInTime: "08:00",
      }),
      attendanceDb,
      coreDb,
      "main",
      requester([])
    );
    assert.equal(response.status, 403);
    assert.equal((await json(response)).requiredPermission, "attendance.records.create");
  }

  {
    const { attendanceSqlite, attendanceDb, coreDb } = createFixture();
    insertRecord(attendanceSqlite, {
      id: "unauthorized-update",
      type: "check_in",
      serverTime: "2026-08-22T05:00:00.000Z",
    });
    const response = await adjustAttendanceRecords(
      adjustmentRequest({
        employeeUid: CANONICAL_UID,
        employeeDocId: CORE_ID,
        date: "2026-08-22",
        checkInTime: "08:05",
      }),
      attendanceDb,
      coreDb,
      "main",
      requester([])
    );
    assert.equal(response.status, 403);
    assert.equal((await json(response)).requiredPermission, "attendance.records.update");
  }

  {
    const { attendanceSqlite, attendanceDb, coreDb } = createFixture();
    insertRecord(attendanceSqlite, {
      id: "unauthorized-delete",
      type: "check_in",
      serverTime: "2026-08-22T05:00:00.000Z",
    });
    const response = await adjustAttendanceRecords(
      adjustmentRequest({
        employeeUid: CANONICAL_UID,
        employeeDocId: CORE_ID,
        date: "2026-08-22",
        clearCheckIn: true,
      }),
      attendanceDb,
      coreDb,
      "main",
      requester([])
    );
    assert.equal(response.status, 403);
    assert.equal((await json(response)).requiredPermission, "attendance.records.delete");
  }
});

test("targeted clear never falls back to deleting the whole requested day", async () => {
  const { attendanceSqlite, attendanceDb, coreDb } = createFixture();
  insertRecord(attendanceSqlite, {
    id: "target-day",
    type: "check_in",
    serverTime: "2026-08-23T05:00:00.000Z",
  });
  insertRecord(attendanceSqlite, {
    id: "other-day",
    type: "check_in",
    serverTime: "2026-08-24T05:00:00.000Z",
  });

  const response = await clearAttendanceRecordsForDay({
    db: attendanceDb,
    requester: requester(["attendance.records.delete"]),
    employeeUid: CANONICAL_UID,
    date: "2026-08-23",
    recordIds: ["other-day"],
    serverTimes: [],
    note: "scope regression",
    directoryDb: coreDb,
    employeeDocId: CORE_ID,
  });
  const payload = await json(response);

  assert.equal(
    response.status,
    200,
    JSON.stringify(
      attendanceSqlite.prepare(
        "SELECT id, status, last_error FROM attendance_operations"
      ).all()
    )
  );
  assert.equal(payload.clearedRecords, 0);
  assert.equal(attendanceSqlite.prepare("SELECT COUNT(*) AS count FROM attendance_records").get().count, 2);
});

test("Riyadh datetime conversion is stable at 08:00, 12:30, and 23:30", () => {
  assert.equal(
    parseRiyadhDateTime("2026-08-21", "08:00"),
    "2026-08-21T05:00:00.000Z"
  );
  assert.equal(
    parseRiyadhDateTime("2026-08-21", "12:30"),
    "2026-08-21T09:30:00.000Z"
  );
  assert.equal(
    parseRiyadhDateTime("2026-08-21", "23:30"),
    "2026-08-21T20:30:00.000Z"
  );
});


test("Core employee ID cannot impersonate Firebase UID", async () => {
  const { coreDb } = createFixture();

  const result = await resolveCanonicalAttendanceIdentity(coreDb, "main", {
    employeeUid: CORE_ID,
    employeeDocId: CORE_ID,
  });

  assert.equal(result.ok, false);
});


test("Firebase UID cannot impersonate canonical employee ID", async () => {
  const { coreDb } = createFixture();

  const result = await resolveCanonicalAttendanceIdentity(coreDb, "main", {
    employeeUid: CANONICAL_UID,
    employeeDocId: CANONICAL_UID,
  });

  assert.equal(result.ok, false);
});


test("invalid attendance identity cannot create an administrative punch", async () => {
  const { attendanceSqlite, attendanceDb, coreDb } = createFixture();

  const before = attendanceSqlite.prepare(
    "SELECT COUNT(*) AS count FROM attendance_records"
  ).get().count;

  const response = await adjustAttendanceRecords(
    adjustmentRequest({
      employeeUid: CORE_ID,
      employeeDocId: CORE_ID,
      date: "2026-08-22",
      checkInTime: "08:00",
    }),
    attendanceDb,
    coreDb,
    "main",
    requester(["attendance.records.create"])
  );

  assert.equal(response.status, 400);

  assert.equal(
    attendanceSqlite.prepare(
      "SELECT COUNT(*) AS count FROM attendance_records"
    ).get().count,
    before
  );
});

test("Core-only corrections keep the actor, record and replay identity across account linking", async () => {
  const { coreDb, coreSqlite, attendanceDb, attendanceSqlite: sql } = createFixture();
  coreSqlite.prepare("UPDATE employee_profiles SET firebase_uid=NULL WHERE id=?").run(CORE_ID);
  const run = async (permission, fields, expected = 200) => {
    const response = await adjustAttendanceRecords(
      adjustmentRequest({ employeeDocId: CORE_ID, date: "2026-08-22", ...fields }),
      attendanceDb, coreDb, "main", requester(["attendance.records." + permission])
    );
    assert.equal(response.status, expected, await response.text());
  };
  const create = { checkInTime: "08:00", operationId: "core-only-create" };
  await run("update", create, 403);
  await run("create", create);
  const rows = () => sql.prepare("SELECT * FROM attendance_records").all();
  const [original] = rows();
  assert.equal(original.employee_doc_id, CORE_ID);
  assert.equal(original.created_by_uid, "admin-user");
  await run("update", { checkOutTime: "16:00" });
  await run("delete", { clearCheckOut: true });
  coreSqlite.prepare("UPDATE employee_profiles SET firebase_uid=? WHERE id=?").run(CANONICAL_UID, CORE_ID);
  await run("create", create);
  await run("create", { employeeUid: CANONICAL_UID, checkInTime: "09:00" }, 403);
  await run("update", { employeeUid: CANONICAL_UID, checkInTime: "09:00" });
  assert.deepEqual(rows().map(row => row.id), [original.id]);
  const audit = sql.prepare("SELECT before_records, after_records FROM attendance_operations WHERE employee_uid=?").get(CANONICAL_UID);
  assert.equal(JSON.parse(audit.before_records)[0].id, original.id);
  assert.equal(JSON.parse(audit.after_records)[0].id, original.id);
  await run("delete", { clear: true });
  assert.equal(rows().length, 0);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM attendance_state").get().n, 0);
});


test("duplicate punches require explicit selection and retain original evidence", async () => {
  const { attendanceSqlite, attendanceDb, coreDb } = createFixture();
  for (const [id, serverTime] of [["first", "2026-08-16T12:00:00.000Z"], ["second", "2026-08-16T12:24:00.000Z"]]) {
    insertRecord(attendanceSqlite, { id, type: "check_in", serverTime });
  }
  const original = rowObject(attendanceSqlite.prepare("SELECT * FROM attendance_records WHERE id='second'").get());
  const body = { employeeUid: CANONICAL_UID, employeeDocId: CORE_ID, date: "2026-08-16", checkInTime: "15:25", note: "verified correction" };
  const run = input => adjustAttendanceRecords(adjustmentRequest(input), attendanceDb, coreDb, "main", requester(["attendance.records.update"]));
  assert.equal((await run(body)).status, 409);
  assert.equal((await run({ ...body, checkInRecordId: "unknown" })).status, 400);
  assert.equal((await run({ ...body, checkInRecordId: "second" })).status, 200);
  assert.equal(attendanceSqlite.prepare("SELECT server_time FROM attendance_records WHERE id='first'").get().server_time, "2026-08-16T12:00:00.000Z");
  assert.equal(attendanceSqlite.prepare("SELECT server_time FROM attendance_records WHERE id='second'").get().server_time, "2026-08-16T12:25:00.000Z");
  const audit = attendanceSqlite.prepare("SELECT before_records FROM attendance_operations WHERE origin='admin'").get();
  const saved = JSON.parse(audit.before_records).find(row => row.id === "second");
  for (const key of Object.keys(saved)) assert.equal(saved[key], original[key], key);
  assert.equal(saved.client_time, original.client_time);
  assert.equal(saved.device_info, original.device_info);
});

test("individual exclusion and restoration preserve evidence, authority and audit", async () => {
  const { attendanceSqlite: sql, attendanceDb, coreDb } = createFixture();
  const date = "2026-08-16";
  const first = "2026-08-16T12:00:00.000Z";
  const duplicate = "2026-08-16T12:01:00.000Z";
  insertRecord(sql, { id:"first-review", type:"check_in", serverTime:first });
  insertRecord(sql, { id:"duplicate-review", type:"check_in", serverTime:duplicate });
  insertRecord(sql, { id:"out-review", type:"check_out", serverTime:"2026-08-16T20:00:00.000Z" });
  insertRecord(sql, { id:"rejected-review", type:"check_in", serverTime:duplicate });
  sql.prepare("UPDATE attendance_records SET result='rejected', rejection_reason='outside_zone' WHERE id='rejected-review'").run();
  const read = id => rowObject(sql.prepare("SELECT * FROM attendance_records WHERE id=?").get(id));
  const original = read("duplicate-review");
  const base = { employeeUid:CANONICAL_UID, employeeDocId:CORE_ID,date,recordId:original.id,expectedServerTime:duplicate,note:"Verified duplicate",action:"exclude_record",operationId:"review-exclude" };
  const run = (body,permissions=["attendance.records.delete","attendance.records.update"]) =>
    adjustAttendanceRecords(adjustmentRequest(body),attendanceDb,coreDb,"main",requester(permissions));
  assert.equal((await run(base,["attendance.records.update"])).status,403);
  assert.equal((await run({...base,note:""})).status,400);
  assert.equal((await run({...base,expectedServerTime:first})).status,409);
  assert.equal((await run({...base,date:"2026-08-17"})).status,404);
  assert.equal((await run(base)).status,200);
  const excluded=read(original.id);
  assert.equal(excluded.result,"rejected");
  assert.equal(excluded.rejection_reason,"admin_excluded_punch");
  for (const key of Object.keys(original)) {
    if (!["result","rejection_reason","updated_at"].includes(key)) assert.equal(excluded[key],original[key],key);
  }
  assert.equal(read("first-review").result,"allowed");
  assert.equal(read("out-review").result,"allowed");
  const active = await listAttendance(coreDb,"main",{employeeId:CORE_ID,date},attendanceDb);
  assert.deepEqual(active.map(row=>row.id).sort(),["malikat:first-review","malikat:out-review"]);
  assert.equal((await run(base)).status,200);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM attendance_operations WHERE id='review-exclude'").get().n,1);
  const op=sql.prepare("SELECT * FROM attendance_operations WHERE id='review-exclude'").get();
  assert.equal(JSON.parse(op.before_records).find(row=>row.id===original.id).result,"allowed");
  assert.equal(JSON.parse(op.after_records).find(row=>row.id===original.id).rejection_reason,"admin_excluded_punch");
  const clear=await run({employeeUid:CANONICAL_UID,employeeDocId:CORE_ID,date,action:"clear",recordIds:[original.id],serverTimes:[duplicate],note:"Legacy clear",operationId:"review-clear"});
  assert.equal((await clear.json()).clearedRecords,0);
  assert.equal(read(original.id).rejection_reason,"admin_excluded_punch");
  assert.equal(read("rejected-review").rejection_reason,"outside_zone");
  const restore={...base,action:"restore_record",operationId:"review-restore",note:"Correction verified"};
  assert.equal((await run(restore,["attendance.records.delete"])).status,403);
  assert.equal((await run({...restore,recordId:"rejected-review"})).status,409);
  assert.equal((await run(restore)).status,200);
  const restored=read(original.id);
  const restoredActive = await listAttendance(coreDb,"main",{employeeId:CORE_ID,date},attendanceDb);
  assert.equal(restoredActive.length,3);
  for (const key of Object.keys(original)) if (key!=="updated_at") assert.equal(restored[key],original[key],key);
});

test("targeted overnight correction preserves raw device evidence and original work day", async () => {
  const { attendanceSqlite: sql, attendanceDb, coreDb } = createFixture();
  const date = "2026-08-28";
  const wrong = "2026-08-29T09:04:00.000Z"; // 12:04 noon Riyadh
  const corrected = "2026-08-28T21:04:00.000Z"; // 00:04 Riyadh on Aug 29
  insertRecord(sql,{id:"in-original",type:"check_in",serverTime:"2026-08-28T13:04:01.000Z"});
  insertRecord(sql,{id:"out-overnight",type:"check_out",serverTime:wrong});
  sql.prepare("UPDATE attendance_records SET work_date=? WHERE id='out-overnight'").run(date);
  insertRecord(sql,{id:"next-in",type:"check_in",serverTime:"2026-08-29T12:00:00.000Z"});
  const read=id=>rowObject(sql.prepare("SELECT * FROM attendance_records WHERE id=?").get(id));
  const original=read("out-overnight");
  const neighbor=read("next-in");
  const base={employeeUid:CANONICAL_UID,employeeDocId:CORE_ID,date,recordId:original.id,
    expectedServerTime:wrong,action:"correct_record_time",correctedDate:"2026-08-29",
    correctedTime:"00:04",note:"Verified checkout after midnight",operationId:"overnight-correction"};
  const run=(body,permissions=["attendance.records.update"])=>adjustAttendanceRecords(adjustmentRequest(body),attendanceDb,coreDb,"main",requester(permissions));
  assert.equal((await run(base,["attendance.records.delete"])).status,403);
  assert.equal((await run({...base,note:""})).status,400);
  assert.equal((await run({...base,correctedDate:"2026-08-30"})).status,400);
  assert.equal((await run({...base,correctedTime:"25:04"})).status,400);
  assert.equal((await run({...base,expectedServerTime:corrected})).status,409);
  assert.equal((await run({...base,recordId:"next-in",expectedServerTime:neighbor.server_time})).status,404);
  const result=await run(base);
  assert.equal(result.status,200);
  const row=read(original.id);
  assert.equal(row.server_time,corrected);
  assert.equal(row.work_date,date);
  for (const key of Object.keys(original)) {
    if (!["server_time","updated_at"].includes(key)) assert.equal(row[key],original[key],key);
  }
  assert.deepEqual(read("next-in"),neighbor);
  assert.equal((await run(base)).status,200);
  const op=sql.prepare("SELECT * FROM attendance_operations WHERE id='overnight-correction'").get();
  assert.equal(JSON.parse(op.before_records).find(row=>row.id===original.id).server_time,wrong);
  assert.equal(JSON.parse(op.after_records).find(row=>row.id===original.id).server_time,corrected);
  const active=await listAttendance(coreDb,"main",{employeeId:CORE_ID,date},attendanceDb);
  assert.equal(active.length,2);
  assert.equal(active.find(row=>row.id==="malikat:out-overnight").recorded_at,corrected);
});
