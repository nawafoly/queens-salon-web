import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Miniflare } from "miniflare";

import { SA_LEAVE_TYPES } from "../src/helpers/hr/saLeaveEntitlements.js";
import coreWorker from "./core/index.js";
import { applyCoreTestMigrations } from "./test-support/miniflare-core-migrations.mjs";
import { EMPLOYEE_REQUEST_TYPES } from "./core/repositories/employee-requests-legacy.js";
import { resolveEmployeeRequestIdentity } from "./core/repositories/employee-request-ownership.js";
import { createEmployeeRequestAtomically } from "./core/repositories/employee-request-replay.js";
import { requestFingerprint } from "./core/idempotency.js";
import {
  buildEmployeeRequestSubmission,
  resolveEmployeeRequestOperation,
} from "../src/services/employeeRequestOperation.ts";

async function setup(t) {
  const mf = new Miniflare({
    workers: [{
      config: {
        name: "employee-request-ownership-test",
        compatibilityDate: "2026-06-24",
        manifest: {
          mainModule: "script-0.mjs",
          modulesRoot: process.cwd(),
          modules: {
            "script-0.mjs": {
              type: "esm",
              contents: 'export default { fetch() { return new Response("ok"); } }',
            },
          },
        },
        env: {
          CORE_DB: {
            type: "d1",
            id: "employee-request-ownership-test",
          },
        },
        exports: {},
      },
      dev: {
        rootPath: process.cwd(),
      },
    }],
  });
  t.after(() => mf.dispose());

  const db = await mf.getD1Database("CORE_DB");
  await applyCoreTestMigrations(db);

  const now = new Date().toISOString();
  const employees = [
    { id: "employee-a", uid: "employee-a-uid", email: "a@example.test", role: "staff" },
    { id: "employee-b", uid: "employee-b-uid", email: "b@example.test", role: "staff" },
    { id: "employee-owner", uid: "owner-uid", email: "owner@example.test", role: "owner" },
    { id: "employee-inactive", uid: "inactive-uid", email: "inactive@example.test", role: "staff", profileStatus: "inactive" },
    { id: null, uid: "unlinked-uid", email: "unlinked@example.test", role: "staff" },
    { id: "employee-inconsistent", uid: "inconsistent-uid", email: "inconsistent@example.test", role: "staff", profileUid: "different-profile-uid" },
  ];
  for (const employee of employees) {
    await db.prepare(`
      INSERT INTO app_users (
        id, firebase_uid, salon_id, email, display_name,
        primary_role, status, email_verified, created_at, updated_at
      ) VALUES (?, ?, 'main', ?, ?, ?, 'active', 1, ?, ?)
    `).bind(
      employee.uid,
      employee.uid,
      employee.email,
      employee.id || employee.uid,
      employee.role,
      now,
      now
    ).run();

    if (!employee.id) continue;

    await db.prepare(`
      INSERT INTO employee_profiles (
        id, salon_id, name, email, firebase_uid, status, created_at, updated_at
      ) VALUES (?, 'main', ?, ?, ?, ?, ?, ?)
    `).bind(
      employee.id,
      employee.id,
      employee.email,
      employee.profileUid || employee.uid,
      employee.profileStatus || "active",
      now,
      now
    ).run();
    await db.prepare(`
      INSERT INTO user_employee_links (
        id, salon_id, user_id, employee_id, link_status, linked_at, updated_at
      ) VALUES (?, 'main', ?, ?, 'active', ?, ?)
    `).bind(
      `link-${employee.id}`,
      employee.uid,
      employee.id,
      now,
      now
    ).run();
    await db.prepare(`
      INSERT INTO employee_employment (
        salon_id, employee_id, employment_status, start_date,
        leave_balance, base_salary_halalas, housing_allowance_halalas,
        transportation_allowance_halalas, other_allowances_halalas,
        created_at, updated_at
      ) VALUES ('main', ?, 'active', '2025-01-01', 10, 250000, 20000, 5000, 0, ?, ?)
    `).bind(employee.id, now, now).run();
    for (const entitlementType of ["weekly_rest_due", "overtime_comp"]) {
      await db.prepare(`
        INSERT INTO employee_comp_time_balances (
          salon_id, employee_id, entitlement_type,
          balance_minutes, last_entry_id, version, updated_at
        ) VALUES ('main', ?, ?, 1200, NULL, 0, ?)
      `).bind(employee.id, entitlementType, now).run();
    }
  }

  await db.prepare(`
    INSERT INTO employee_profiles (
      id, salon_id, name, email, firebase_uid, status, created_at, updated_at
    ) VALUES ('foreign-employee', 'other-salon', 'Foreign employee',
              'foreign@example.test', 'foreign-uid', 'active', ?, ?)
  `).bind(now, now).run();
  await db.prepare(`
  INSERT INTO role_permissions (
    salon_id, role_key, permission_key, created_at
  )
  SELECT 'other-salon', 'staff', permission_key, ?
    FROM permissions
   WHERE permission_key IN (
     'employee_requests.own.view',
     'employee_requests.own.create'
   )
  `).bind(now).run();
  await db.prepare(`
    INSERT INTO app_users (
      id, firebase_uid, salon_id, email, display_name,
      primary_role, status, email_verified, created_at, updated_at
    ) VALUES (
      'foreign-uid', 'foreign-uid', 'other-salon',
      'foreign@example.test', 'Foreign employee',
      'staff', 'active', 1, ?, ?
    )
  `).bind(now, now).run();
  await db.prepare(`
    INSERT INTO user_employee_links (
      id, salon_id, user_id, employee_id, link_status, linked_at, updated_at
    ) VALUES (
      'link-foreign-employee', 'other-salon', 'foreign-uid',
      'foreign-employee', 'active', ?, ?
    )
  `).bind(now, now).run();
  await db.prepare(`
    INSERT INTO approval_authorities (
      salon_id, authority_key, approver_user_id,
      assigned_by_user_id, assigned_at, updated_at
    ) VALUES ('main', 'hr.leave.final', 'owner-uid',
              'owner-uid', ?, ?)
  `).bind(now, now).run();

  const env = {
    CORE_DB: db,
    SALON_ID: "main",
    FIREBASE_PROJECT_ID: "synthetic-project",
    PACKAGES_AUTH_TEST_MODE: "true",
  };

  const request = async (
    method,
    uid,
    path,
    body,
    requestEnv = env,
    additionalHeaders = {}
  ) => {
    const response = await coreWorker.fetch(
      new Request(`https://core.test${path}`, {
        method,
        headers: {
          Authorization: `Bearer test:${uid}:${uid === "owner-uid" ? "owner" : "staff"}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...additionalHeaders,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      requestEnv,
      {
        waitUntil() {},
        passThroughOnException() {},
      }
    );
    return {
      status: response.status,
      body: await response.json(),
    };
  };

  const post = (uid, path, body, tenantId = "main", additionalHeaders = {}) => request(
    "POST",
    uid,
    path,
    body,
    tenantId === "main" ? env : { ...env, SALON_ID: tenantId },
    additionalHeaders
  );
  const get = (uid, path) => request("GET", uid, path);

  return { db, request, post, get };
}

test("non-leave self-service rejects inactive employee linkage", async t => {
  const { db, post } = await setup(t);
  const before = await businessSnapshot(db);
  const response = await post(
    "inactive-uid",
    "/api/core/hr/employee-requests/mine",
    {
      requestType: "attendance_correction",
      idempotencyKey: "inactive-non-leave-reproduction",
      payload: {
        correctionType: "add_check_in",
        date: "2035-01-20",
        requestedTime: "09:00",
        reason: "Synthetic inactive-link reproduction",
      },
    }
  );
  await assertRejectedWithoutDomainMutation(
    db,
    response,
    409,
    "core_employee_request:employee_link_required",
    before
  );
});

function validRequestPayload(requestType, sequence) {
  const date = `2035-02-${String((sequence % 20) + 1).padStart(2, "0")}`;
  switch (requestType) {
    case "attendance_correction":
      return {
        correctionType: "add_check_in",
        date,
        requestedTime: "09:00",
        reason: "Synthetic attendance correction",
      };
    case "permission":
      return {
        date,
        startTime: "10:00",
        endTime: "11:00",
        reason: "Synthetic permission request",
      };
    case "overtime":
      return {
        date,
        startTime: "17:00",
        endTime: "18:00",
        taskSummary: "Synthetic reconciled work",
        reason: "Synthetic overtime request",
      };
    case "salary_advance":
      return {
        amountHalalas: 10000,
        neededDate: date,
        reason: "Synthetic salary advance",
      };
    case "exceptional_financial_payment":
      return {
        requestedDays: 0.5,
        acknowledgement: true,
        employeeSignatureDataUrl: `data:image/png;base64,${"A".repeat(256)}`,
        reason: "Synthetic compensation request",
      };
    case "exit_return":
      return {
        expectedExitAt: `${date}T10:00:00+03:00`,
        expectedReturnAt: `${date}T11:00:00+03:00`,
        reason: "Synthetic exit request",
        destination: "Synthetic destination",
        contactMethod: "Synthetic contact",
      };
    case "resignation":
      return {
        submissionDate: "2035-02-01",
        proposedLastWorkingDay: "2035-03-01",
        reason: "Synthetic resignation request",
      };
    case "salary_certificate":
      return {
        addressee: "Synthetic recipient",
        reason: "Synthetic salary certificate request",
      };
    default:
      throw new Error(`No synthetic payload for ${requestType}`);
  }
}

function requestEnvelope(requestType, idempotencyKey, employeeIdentity = {}) {
  return {
    requestType,
    idempotencyKey,
    ...employeeIdentity,
    payload: validRequestPayload(requestType, Number(idempotencyKey.length)),
  };
}

function assertSuccessfulRequestType(requestType) {
  return requestType === "salary_certificate" ||
    (EMPLOYEE_REQUEST_TYPES.has(requestType) &&
      requestType !== "exceptional_financial_payment");
}

test("exceptional financial payment remains blocked by the existing compliance policy", async t => {
  const { db, post } = await setup(t);
  for (const [uid, path] of [
    ["employee-a-uid", "/api/core/hr/employee-requests/mine"],
    ["owner-uid", "/api/core/hr/employee-requests"],
  ]) {
    const before = await businessSnapshot(db);
    const response = await post(
      uid,
      path,
      requestEnvelope(
        "exceptional_financial_payment",
        `blocked-financial-payment-${uid}`,
        { employeeId: uid === "owner-uid" ? "employee-b" : "employee-a" }
      )
    );
    await assertRejectedWithoutDomainMutation(
      db,
      response,
      409,
      "core_employee_request:annual_leave_cash_substitution_during_service_not_allowed",
      before
    );
  }
});

test("all supported non-leave request types preserve trusted ownership options over HTTP/D1", async t => {
  const { db, post } = await setup(t);
  const requestTypes = [
    ...[...EMPLOYEE_REQUEST_TYPES].filter(
      type => type !== "leave" && type !== "exceptional_financial_payment"
    ),
    "salary_certificate",
  ];
  assert.equal(requestTypes.length, 7);
  assert.deepEqual([...EMPLOYEE_REQUEST_TYPES].sort(), [
    "attendance_correction",
    "exceptional_financial_payment",
    "exit_return",
    "leave",
    "overtime",
    "permission",
    "resignation",
    "salary_advance",
  ]);
  let sequence = 0;

  const send = (uid, path, requestType, identity = {}) => {
    const key = `nonleave-${requestType}-${++sequence}`;
    return post(uid, path, requestEnvelope(requestType, key, identity));
  };

  const assertCreated = async (response, requestType, employeeId, requesterUid, notifyExpected) => {
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const requestId = response.body.data.id;
    const row = await db.prepare(
      `SELECT salon_id, employee_id, employee_uid, request_type,
              payload_json, created_by_uid, idempotency_key
         FROM employee_requests WHERE id = ?`
    ).bind(requestId).first();
    assert.equal(row.salon_id, "main");
    assert.equal(row.employee_id, employeeId);
    assert.equal(row.employee_uid, `${employeeId}-uid`);
    assert.equal(row.request_type, requestType);
    assert.equal(row.created_by_uid, requesterUid);
    const profile = await db.prepare(
      `SELECT firebase_uid FROM employee_profiles
        WHERE salon_id = ? AND id = ?`
    ).bind(row.salon_id, employeeId).first();
    assert.equal(profile.firebase_uid, row.employee_uid);
    const employment = await db.prepare(
      `SELECT employment_status FROM employee_employment
        WHERE salon_id = ? AND employee_id = ?`
    ).bind(row.salon_id, employeeId).first();
    assert.equal(employment.employment_status, "active");
    const event = await db.prepare(
      `SELECT event_type, actor_uid FROM employee_request_events
        WHERE salon_id = 'main' AND request_id = ? AND event_type = 'submitted'`
    ).bind(requestId).first();
    assert.equal(event.event_type, "submitted");
    assert.equal(event.actor_uid, requesterUid);
    const notification = await db.prepare(
      `SELECT COUNT(*) AS count FROM notification_records
        WHERE salon_id = 'main' AND related_id = ? AND related_type = 'employee_request'`
    ).bind(requestId).first();
    assert.equal(Number(notification.count), notifyExpected ? 1 : 0);
    if (requestType === "salary_certificate") {
      const payload = JSON.parse(row.payload_json);
      assert.equal(payload.addressee, "Synthetic recipient");
      assert.equal(payload.baseSalaryHalalas, 250000);
      assert.equal(payload.totalSalaryHalalas, 275000);
      assert.equal(payload.reason, "Synthetic salary certificate request");
      assert.equal(payload.employeeNameSnapshot, employeeId);
    } else {
      const payload = JSON.parse(row.payload_json);
      const expectedPayload = validRequestPayload(
        requestType,
        row.idempotency_key.length
      );
      for (const [field, value] of Object.entries(expectedPayload)) {
        const expectedValue =
          requestType === "exit_return" &&
          ["expectedExitAt", "expectedReturnAt"].includes(field)
            ? new Date(value).toISOString()
            : value;
        assert.equal(payload[field], expectedValue, `${requestType}.${field}`);
      }
    }
    return requestId;
  };

  for (const requestType of requestTypes) {
    assert.equal(assertSuccessfulRequestType(requestType), true);

    const own = await send(
      "employee-a-uid",
      "/api/core/hr/employee-requests/mine",
      requestType
    );
    await assertCreated(own, requestType, "employee-a", "employee-a-uid", true);

    for (const [field, value] of [
      ["employeeId", "employee-a"],
      ["employee_id", "employee-a"],
      ["employeeUid", "employee-a-uid"],
      ["employee_uid", "employee-a-uid"],
    ]) {
      const aliased = await send(
        "employee-a-uid",
        "/api/core/hr/employee-requests/mine",
        requestType,
        { [field]: value }
      );
      await assertCreated(aliased, requestType, "employee-a", "employee-a-uid", true);
    }

    for (const identity of [
      { employeeId: "employee-a", employee_id: "employee-b" },
      { employeeUid: "employee-a-uid", employee_uid: "employee-b-uid" },
      { employeeId: "employee-a", employeeUid: "employee-a-uid" },
      { employee_id: "employee-a", employee_uid: "employee-a-uid" },
    ]) {
      const before = await businessSnapshot(db);
      const response = await send(
        "employee-a-uid",
        "/api/core/hr/employee-requests/mine",
        requestType,
        identity
      );
      const sameEmployeeAliases =
        identity.employeeId === "employee-a" &&
        identity.employeeUid === "employee-a-uid" ||
        identity.employee_id === "employee-a" &&
        identity.employee_uid === "employee-a-uid";
      if (sameEmployeeAliases) {
        await assertCreated(response, requestType, "employee-a", "employee-a-uid", true);
      } else {
        await assertRejectedWithoutDomainMutation(
          db,
          response,
          403,
          "core_employee_request:employee_identity_mismatch",
          before
        );
      }
    }

    for (const identity of [
      { employeeId: "employee-b" },
      { employee_id: "employee-b" },
      { employeeUid: "employee-b-uid" },
      { employee_uid: "employee-b-uid" },
      { employeeId: "foreign-employee" },
    ]) {
      const before = await businessSnapshot(db);
      const response = await send(
        "employee-a-uid",
        "/api/core/hr/employee-requests/mine",
        requestType,
        identity
      );
      await assertRejectedWithoutDomainMutation(
        db,
        response,
        403,
        "core_employee_request:employee_identity_mismatch",
        before
      );
    }

    for (const [uid, status, code] of [
      ["inactive-uid", 409, "core_employee_request:employee_link_required"],
      ["unlinked-uid", 409, "core_employee_request:employee_link_required"],
      ["inconsistent-uid", 409, "core_employee_request:employee_link_required"],
      ["owner-uid", 403, "core_employee_request:employee_identity_mismatch"],
    ]) {
      const before = await businessSnapshot(db);
      const response = await send(
        uid,
        "/api/core/hr/employee-requests/mine",
        requestType,
        {
          employeeId: "employee-b",
          ...(uid === "inactive-uid" ? { employeeSelfService: false } : {}),
        }
      );
      await assertRejectedWithoutDomainMutation(db, response, status, code, before);
      assert.doesNotMatch(
        JSON.stringify(response.body),
        /275000|baseSalaryHalalas|totalSalaryHalalas/
      );
    }

    const unauthorizedBefore = await businessSnapshot(db);
    const unauthorized = await send(
      "employee-a-uid",
      "/api/core/hr/employee-requests",
      requestType,
      { employeeId: "employee-b" }
    );
    await assertRejectedWithoutDomainMutation(
      db,
      unauthorized,
      403,
      "core_auth:missing_permission",
      unauthorizedBefore
    );

    const admin = await send(
      "owner-uid",
      "/api/core/hr/employee-requests",
      requestType,
      {
        employeeId: "employee-b",
        employeeUid: "employee-b-uid",
        employeeSelfService: true,
        authorizeCrossEmployee: true,
      }
    );
    await assertCreated(admin, requestType, "employee-b", "owner-uid", false);

    const foreignTenantBefore = await businessSnapshot(db);
    const foreignTenant = await send(
      "owner-uid",
      "/api/core/hr/employee-requests",
      requestType,
      { employeeId: "foreign-employee", employeeUid: "foreign-uid" }
    );
    await assertRejectedWithoutDomainMutation(
      db,
      foreignTenant,
      404,
      "core_employee_request:employee_not_found",
      foreignTenantBefore
    );

    await assert.rejects(
      resolveEmployeeRequestIdentity(
        db,
        "main",
        { employeeId: "employee-a", uid: "employee-a-uid" },
        { employeeId: "employee-b" }
      ),
      error =>
        error.status === 403 &&
        error.code === "core_employee_request:cross_employee_forbidden"
    );
  }
});

function leavePayload(leaveType = "annual", extras = {}) {
  return {
    leaveType,
    startDate: "2035-01-20",
    endDate: "2035-01-20",
    reason: "Synthetic leave request",
    ...extras,
  };
}

async function tableCount(db, table, where = "") {
  const row = await db.prepare(
    `SELECT COUNT(*) AS count FROM "${table}" ${where}`
  ).first();
  return Number(row.count);
}

async function businessSnapshot(db) {
  const payrollTables = await db.prepare(`
    SELECT name FROM sqlite_master
     WHERE type = 'table' AND name LIKE 'payroll_%'
     ORDER BY name
  `).all();
  const payrollCounts = {};
  for (const { name } of payrollTables.results) {
    payrollCounts[name] = await tableCount(db, name);
  }

  const annualBalances = await db.prepare(`
    SELECT employee_id, leave_balance FROM employee_employment
     WHERE salon_id = 'main' ORDER BY employee_id
  `).all();
  const timeBalances = await db.prepare(`
    SELECT employee_id, entitlement_type, balance_minutes, version
      FROM employee_comp_time_balances
     WHERE salon_id = 'main'
     ORDER BY employee_id, entitlement_type
  `).all();

  return {
    requests: await tableCount(db, "employee_requests"),
    requestEvents: await tableCount(db, "employee_request_events"),
    submittedEvents: await tableCount(
      db,
      "employee_request_events",
      "WHERE event_type = 'submitted'"
    ),
    leaveRows: await tableCount(db, "employee_leaves"),
    employeeNotifications: await tableCount(
      db,
      "notification_records",
      "WHERE related_type = 'employee_request'"
    ),
    annualLedger: await tableCount(db, "employee_leave_balance_ledger"),
    timeLedger: await tableCount(db, "employee_comp_time_ledger"),
    annualBalances: annualBalances.results,
    timeBalances: timeBalances.results,
    payrollCounts,
  };
}

async function creationRowsSnapshot(db) {
  const result = {};
  for (const table of [
    "employee_requests",
    "employee_request_events",
    "notification_records",
  ]) {
    result[table] = (await db.prepare(
      `SELECT * FROM "${table}" ORDER BY id`
    ).all()).results;
  }
  return result;
}

async function assertRejectedWithoutDomainMutation(
  db,
  response,
  expectedStatus,
  expectedCode,
  before
) {
  assert.equal(response.status, expectedStatus, JSON.stringify(response.body));
  assert.equal(response.body.error, expectedCode);
  assert.deepEqual(await businessSnapshot(db), before);
}

async function createSelfRequest(post, idempotencyKey, body = {}) {
  return post(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine",
    {
      requestType: "leave",
      idempotencyKey,
      payload: leavePayload("annual"),
      ...body,
    }
  );
}

async function insertHistoricalRequest(db, {
  id,
  employeeId = "employee-b",
  status = "under_review",
  payload,
  idempotencyKey = `historical-${id}`,
}) {
  const now = new Date().toISOString();
  await db.prepare(`
    INSERT INTO employee_requests (
      id, request_number, salon_id, employee_id, employee_uid,
      employee_name_snapshot, request_type, status, priority, title,
      payload_json, execution_status, execution_attempts,
      idempotency_key, version, submitted_at, created_at, updated_at,
      created_by_uid, updated_by_uid
    ) VALUES (?, ?, 'main', ?, 'employee-b-uid', 'employee-b',
              'leave', ?, 'normal', 'Historical leave request',
              ?, 'not_started', 0, ?, 1, ?, ?, ?, 'employee-b-uid', 'employee-b-uid')
  `).bind(
    id,
    `HIST-${id}`,
    employeeId,
    status,
    JSON.stringify(payload),
    idempotencyKey,
    now,
    now,
    now
  ).run();
}

test("self-service requests are bound to the authenticated employee", async t => {
  const { db, post, get } = await setup(t);
  let key = 0;
  const rejected = async (uid, body, status, code, path = "/api/core/hr/employee-requests/mine") => {
    const before = await businessSnapshot(db);
    const response = await post(uid, path, {
      requestType: "leave",
      idempotencyKey: `rejected-ownership-${++key}`,
      payload: leavePayload(),
      ...body,
    });
    await assertRejectedWithoutDomainMutation(
      db,
      response,
      status,
      code,
      before
    );
  };

  const ownA = await createSelfRequest(post, "self-owner-a");
  assert.equal(ownA.status, 200, JSON.stringify(ownA.body));
  assert.equal(ownA.body.data.employee_id, "employee-a");

  const ownB = await post(
    "employee-b-uid",
    "/api/core/hr/employee-requests/mine",
    {
      requestType: "leave",
      idempotencyKey: "self-owner-b",
      payload: leavePayload(),
    }
  );
  assert.equal(ownB.status, 200, JSON.stringify(ownB.body));
  assert.equal(ownB.body.data.employee_id, "employee-b");
  const employeeBRequestId = ownB.body.data.id;

  await rejected("employee-a-uid", { employeeId: "employee-b" }, 403,
    "core_employee_request:employee_identity_mismatch");
  await rejected("employee-a-uid", { employeeUid: "employee-b-uid" }, 403,
    "core_employee_request:employee_identity_mismatch");
  await rejected("employee-a-uid", {
    employeeId: "employee-a",
    employee_id: "employee-b",
  }, 403, "core_employee_request:employee_identity_mismatch");
  await rejected("employee-a-uid", {
    employeeUid: "employee-a-uid",
    employee_uid: "employee-b-uid",
  }, 403, "core_employee_request:employee_identity_mismatch");
  await rejected("employee-a-uid", {
    employeeId: "employee-b",
    employeeUid: "employee-a-uid",
  }, 403, "core_employee_request:employee_identity_mismatch");
  await rejected("employee-a-uid", { employeeId: "foreign-employee" }, 403,
    "core_employee_request:employee_identity_mismatch");
  await rejected("employee-a-uid", { salonId: "other-salon" }, 403,
    "core_auth:tenant_mismatch");
  await rejected("unlinked-uid", {}, 409,
    "core_employee_request:employee_link_required");
  await rejected("inconsistent-uid", {}, 409,
    "core_employee_request:employee_link_required");
  await rejected("employee-a-uid", { employeeId: "employee-b" }, 403,
    "core_auth:missing_permission",
    "/api/core/hr/employee-requests");
  const ownerSelfServiceBefore = await businessSnapshot(db);
  const ownerSelfService = await post(
    "owner-uid",
    "/api/core/hr/employee-requests/mine",
    {
      requestType: "salary_certificate",
      employeeId: "employee-b",
      idempotencyKey: `rejected-owner-self-service-${++key}`,
      payload: {
        addressee: "Synthetic recipient",
        reason: "Synthetic self-service ownership check",
      },
    }
  );
  await assertRejectedWithoutDomainMutation(
    db,
    ownerSelfService,
    403,
    "core_employee_request:employee_identity_mismatch",
    ownerSelfServiceBefore
  );
  await rejected("owner-uid", { employeeId: "employee-b" }, 403,
    "core_employee_request:employee_identity_mismatch");

  const adminCreate = await post(
    "owner-uid",
    "/api/core/hr/employee-requests",
    {
      requestType: "leave",
      employeeId: "employee-b",
      employeeUid: "employee-b-uid",
      idempotencyKey: "authorized-admin-create",
      payload: leavePayload(),
    }
  );
  assert.equal(adminCreate.status, 200, JSON.stringify(adminCreate.body));
  assert.equal(adminCreate.body.data.employee_id, "employee-b");

  const employeeARequests = await get(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine"
  );
  assert.equal(employeeARequests.status, 200);
  assert.ok(
    !employeeARequests.body.data.some(row => row.id === employeeBRequestId)
  );
  const forbiddenDetail = await get(
    "employee-a-uid",
    `/api/core/hr/employee-requests/${employeeBRequestId}`
  );
  assert.equal(forbiddenDetail.status, 403);

  const beforeActions = await businessSnapshot(db);
  for (const action of ["approve", "execute"]) {
    const response = await post(
      "employee-a-uid",
      `/api/core/hr/employee-requests/${employeeBRequestId}/${action}`,
      {}
    );
    assert.ok(response.status >= 400, JSON.stringify(response.body));
  }
  assert.deepEqual(await businessSnapshot(db), beforeActions);
});

test("HTTP leave creation validates and persists canonical recognized types", async t => {
  const { db, post } = await setup(t);
  const persistedPayload = (type, extras = {}) => ({
    leaveType: type,
    startDate: "2035-01-20",
    endDate: "2035-01-20",
    reason: "Synthetic leave request",
    durationKind: "full_day",
    partialStartTime: null,
    partialEndTime: null,
    contactDuringLeave: "",
    ...extras,
  });

  let sequence = 0;
  for (const type of Object.values(SA_LEAVE_TYPES)) {
    const response = await createSelfRequest(
      post,
      `canonical-http-${++sequence}`,
      { payload: leavePayload(type) }
    );
    assert.equal(response.status, 200, `${type}: ${JSON.stringify(response.body)}`);
    const row = await db.prepare(
      "SELECT payload_json FROM employee_requests WHERE id = ?"
    ).bind(response.body.data.id).first();
    assert.deepEqual(JSON.parse(row.payload_json), persistedPayload(type));
  }

  for (const [label, payload, expected] of [
    ["single camel alias", leavePayload("other"), "other_hr_review"],
    ["single snake alias", {
      leave_type: "other",
      startDate: "2035-01-20",
      endDate: "2035-01-20",
      reason: "Synthetic leave request",
    }, "other_hr_review"],
    ["equivalent aliases", leavePayload("other_hr_review", { leave_type: "other" }), "other_hr_review"],
    ["reverse equivalent aliases", leavePayload("other", { leave_type: "other_hr_review" }), "other_hr_review"],
    ["case and whitespace", leavePayload("  ANNUAL  ", { leave_type: " annual " }), "annual"],
    ["obsolete type removed", leavePayload("annual", { type: "rest" }), "annual"],
  ]) {
    const response = await createSelfRequest(
      post,
      `alias-http-${++sequence}`,
      { payload }
    );
    assert.equal(response.status, 200, `${label}: ${JSON.stringify(response.body)}`);
    const row = await db.prepare(
      "SELECT payload_json FROM employee_requests WHERE id = ?"
    ).bind(response.body.data.id).first();
    const stored = JSON.parse(row.payload_json);
    assert.equal(stored.leaveType, expected, label);
    assert.equal(Object.hasOwn(stored, "leave_type"), false, label);
    assert.equal(Object.hasOwn(stored, "type"), false, label);
    assert.deepEqual(
      stored,
      persistedPayload(expected, {
        reason: "Synthetic leave request",
      }),
      label
    );
  }

  const malformedPayloads = [
    [{}, 400, "core_leave:leave_type_required"],
    [{ leaveType: null }, 400, "core_leave:leave_type_required"],
    [{ leaveType: "" }, 400, "core_leave:leave_type_required"],
    [{ leaveType: "unknown_historical" }, 400, "core_leave:invalid_leave_type"],
    [{ leaveType: 7 }, 400, "core_leave:invalid_leave_type"],
    [{ leaveType: "rest" }, 400, "core_leave:invalid_leave_type"],
    [{ leaveType: "annual", leave_type: "sick" }, 400, "core_leave:conflicting_leave_type"],
    [{ type: "annual" }, 400, "core_leave:leave_type_required"],
  ];
  for (const [payload, status, code] of malformedPayloads) {
    const before = await businessSnapshot(db);
    const response = await createSelfRequest(
      post,
      `invalid-type-http-${++sequence}`,
      {
        payload: {
          startDate: "2035-01-20",
          endDate: "2035-01-20",
          reason: "Synthetic malformed type",
          ...payload,
        },
      }
    );
    await assertRejectedWithoutDomainMutation(
      db,
      response,
      status,
      code,
      before
    );
  }
});

test("historical leave aliases remain readable and unsafe actions fail closed", async t => {
  const { db, post, get } = await setup(t);

  const equivalentPayload = {
    leaveType: "other_hr_review",
    leave_type: "other",
    startDate: "2035-01-20",
    endDate: "2035-01-20",
    reason: "Synthetic historical alias",
  };
  await insertHistoricalRequest(db, {
    id: "historical-equivalent",
    payload: equivalentPayload,
  });
  const readHistorical = await get(
    "owner-uid",
    "/api/core/hr/employee-requests/historical-equivalent"
  );
  assert.equal(readHistorical.status, 200, JSON.stringify(readHistorical.body));
  assert.deepEqual(readHistorical.body.data.payload, equivalentPayload);

  const typeOnlyPayload = {
    leave_type: "other",
    startDate: "2035-01-20",
    endDate: "2035-01-20",
    reason: "Synthetic historical type-only payload",
  };
  await insertHistoricalRequest(db, {
    id: "historical-type-only",
    status: "submitted",
    payload: typeOnlyPayload,
  });
  const readTypeOnly = await get(
    "owner-uid",
    "/api/core/hr/employee-requests/historical-type-only"
  );
  assert.equal(readTypeOnly.status, 200, JSON.stringify(readTypeOnly.body));
  assert.deepEqual(readTypeOnly.body.data.payload, typeOnlyPayload);

  const historicalApproval = await post(
    "owner-uid",
    "/api/core/hr/employee-requests/historical-equivalent/approve",
    { manualLeavePolicy: { deductFromBalance: false, affectsPayroll: false } }
  );
  assert.equal(
    historicalApproval.status,
    200,
    JSON.stringify(historicalApproval.body)
  );
  const preservedEquivalent = await db.prepare(
    "SELECT payload_json, status FROM employee_requests WHERE id = 'historical-equivalent'"
  ).first();
  assert.deepEqual(JSON.parse(preservedEquivalent.payload_json), equivalentPayload);
  assert.ok(["approved", "completed"].includes(preservedEquivalent.status));

  for (const [id, payload] of [
    ["historical-unknown", { leaveType: "unknown_historical" }],
    ["historical-rest", { leave_type: "rest" }],
    ["historical-conflicting", { leaveType: "annual", leave_type: "sick" }],
  ]) {
    await insertHistoricalRequest(db, { id, payload });
    const before = await businessSnapshot(db);
    const approval = await post(
      "owner-uid",
      `/api/core/hr/employee-requests/${id}/approve`,
      {}
    );
    const expectedCode = id === "historical-conflicting"
      ? "core_leave:conflicting_leave_type"
      : "core_leave:invalid_leave_type";
    await assertRejectedWithoutDomainMutation(
      db,
      approval,
      400,
      expectedCode,
      before
    );

    const execution = await post(
      "owner-uid",
      `/api/core/hr/employee-requests/${id}/execute`,
      {}
    );
    assert.equal(execution.status, 400, JSON.stringify(execution.body));
    assert.equal(execution.body.error, expectedCode);
    assert.deepEqual(await businessSnapshot(db), before);
  }

  await insertHistoricalRequest(db, {
    id: "historical-unknown-reject",
    payload: { leave_type: "unknown_historical" },
  });
  const rejection = await post(
    "owner-uid",
    "/api/core/hr/employee-requests/historical-unknown-reject/reject",
    { reason: "Synthetic authorized rejection" }
  );
  assert.equal(rejection.status, 200, JSON.stringify(rejection.body));
  const rejectedHistorical = await db.prepare(
    "SELECT payload_json, status FROM employee_requests WHERE id = 'historical-unknown-reject'"
  ).first();
  assert.equal(rejectedHistorical.status, "rejected");
  assert.deepEqual(
    JSON.parse(rejectedHistorical.payload_json),
    { leave_type: "unknown_historical" }
  );
  assert.equal(
    await tableCount(db, "employee_leaves", "WHERE request_id = 'historical-unknown-reject'"),
    0
  );

  await insertHistoricalRequest(db, {
    id: "historical-unknown-cancel",
    status: "approved",
    payload: { leaveType: "unknown_historical" },
  });
  const cancellation = await post(
    "owner-uid",
    "/api/core/hr/employee-requests/historical-unknown-cancel/cancel",
    { reason: "Synthetic cancellation without execution effects" }
  );
  assert.equal(cancellation.status, 200, JSON.stringify(cancellation.body));
  const cancelledHistorical = await db.prepare(
    "SELECT payload_json, status, source_reference_id FROM employee_requests WHERE id = 'historical-unknown-cancel'"
  ).first();
  assert.equal(cancelledHistorical.status, "cancelled");
  assert.equal(cancelledHistorical.source_reference_id, null);
  assert.deepEqual(
    JSON.parse(cancelledHistorical.payload_json),
    { leaveType: "unknown_historical" }
  );
});

test("request idempotency replay rejects a different employee before exposing the existing request", async t => {
  const { db, post } = await setup(t);
  const idempotencyKey = "cross-employee-replay";
  const payload = {
    correctionType: "add_check_in",
    date: "2035-02-01",
    requestedTime: "09:00",
    reason: "Synthetic replay integrity check",
  };
  const first = await post(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine",
    {
      requestType: "attendance_correction",
      idempotencyKey,
      payload,
    }
  );
  assert.equal(first.status, 200, JSON.stringify(first.body));

  const before = await businessSnapshot(db);
  const replay = await post(
    "employee-b-uid",
    "/api/core/hr/employee-requests/mine",
    {
      requestType: "attendance_correction",
      idempotencyKey,
      payload,
    }
  );
  await assertRejectedWithoutDomainMutation(
    db,
    replay,
    409,
    "core_api:idempotency_key_reused",
    before
  );
  assert.equal(JSON.stringify(replay.body).includes(first.body.data.id), false);
});

test("request idempotency replay binds type, payload, title, priority, and authenticated actor", async t => {
  const { db, post } = await setup(t);
  const idempotencyKey = "request-semantic-replay";
  const original = {
    requestType: "attendance_correction",
    idempotencyKey,
    title: "Synthetic correction",
    priority: "high",
    payload: {
      correctionType: "add_check_in",
      date: "2035-02-02",
      requestedTime: "09:15",
      reason: "Synthetic replay integrity check",
    },
  };
  const first = await post(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine",
    original
  );
  assert.equal(first.status, 200, JSON.stringify(first.body));

  const sameOwnerRetry = await post(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine",
    original
  );
  assert.equal(sameOwnerRetry.status, 200, JSON.stringify(sameOwnerRetry.body));
  assert.equal(sameOwnerRetry.body.data.id, first.body.data.id);
  assert.equal(sameOwnerRetry.body.data.idempotent, true);

  const rejectedRetries = [
    [
      "different type",
      "employee-a-uid",
      "/api/core/hr/employee-requests/mine",
      {
        ...original,
        requestType: "overtime",
        payload: validRequestPayload("overtime", 3),
      },
    ],
    [
      "different semantic payload",
      "employee-a-uid",
      "/api/core/hr/employee-requests/mine",
      {
        ...original,
        payload: {
          ...original.payload,
          requestedTime: "09:30",
        },
      },
    ],
    [
      "different title",
      "employee-a-uid",
      "/api/core/hr/employee-requests/mine",
      { ...original, title: "Different synthetic title" },
    ],
    [
      "different priority",
      "employee-a-uid",
      "/api/core/hr/employee-requests/mine",
      { ...original, priority: "urgent" },
    ],
    [
      "different submitted note",
      "employee-a-uid",
      "/api/core/hr/employee-requests/mine",
      { ...original, note: "Different synthetic submitted note" },
    ],
    [
      "different authenticated actor",
      "owner-uid",
      "/api/core/hr/employee-requests",
      {
        ...original,
        employeeId: "employee-a",
        employeeUid: "employee-a-uid",
      },
    ],
  ];

  for (const [label, uid, path, body] of rejectedRetries) {
    const before = await businessSnapshot(db);
    const response = await post(uid, path, body);
    await assertRejectedWithoutDomainMutation(
      db,
      response,
      409,
      "core_api:idempotency_key_reused",
      before
    );
    assert.equal(
      JSON.stringify(response.body).includes(first.body.data.id),
      false,
      label
    );
  }
});

test("salary certificate replay validates owner and semantic payload without disclosing salary snapshots", async t => {
  const { db, post } = await setup(t);
  const idempotencyKey = "salary-certificate-replay";
  const original = {
    requestType: "salary_certificate",
    idempotencyKey,
    payload: {
      addressee: "Synthetic bank",
      reason: "Synthetic salary certificate",
      notes: "Synthetic note",
    },
  };
  const first = await post(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine",
    original
  );
  assert.equal(first.status, 200, JSON.stringify(first.body));

  const retry = await post(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine",
    original
  );
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  assert.equal(retry.body.data.id, first.body.data.id);
  assert.equal(retry.body.data.idempotent, true);

  for (const [label, uid, body] of [
    [
      "different employee",
      "employee-b-uid",
      original,
    ],
    [
      "different semantic certificate request",
      "employee-a-uid",
      {
        ...original,
        payload: { ...original.payload, addressee: "Different synthetic bank" },
      },
    ],
  ]) {
    const before = await businessSnapshot(db);
    const response = await post(
      uid,
      "/api/core/hr/employee-requests/mine",
      body
    );
    await assertRejectedWithoutDomainMutation(
      db,
      response,
      409,
      "core_api:idempotency_key_reused",
      before
    );
    assert.equal(
      JSON.stringify(response.body).includes(first.body.data.id),
      false,
      label
    );
    assert.equal(
      JSON.stringify(response.body).includes("250000"),
      false,
      label
    );
  }
});

test("historical replay without trustworthy identity evidence fails closed", async t => {
  const { db, post } = await setup(t);
  const payload = {
    correctionType: "add_check_in",
    date: "2035-02-03",
    requestedTime: "09:00",
    reason: "Synthetic historical replay",
    currentTime: "",
    recordId: "",
    notes: "",
  };
  await insertHistoricalRequest(db, {
    id: "historical-replay-missing-identity",
    employeeId: "employee-a",
    payload,
    idempotencyKey: "historical-replay-missing-identity",
  });
  await db.prepare(`
    INSERT INTO employee_request_events (
      id, salon_id, request_id, request_number, event_type, from_status,
      to_status, actor_uid, actor_role, payload_json,
      request_idempotency_key, created_at
    )
    SELECT 'historical-replay-event', salon_id, id, request_number,
           'submitted', NULL, 'submitted', 'employee-a-uid', 'staff',
           '{"requestType":"attendance_correction"}',
           'submitted:historical-replay-missing-identity', created_at
      FROM employee_requests
     WHERE id = 'historical-replay-missing-identity'
  `).run();
  await db.prepare(`
    UPDATE employee_requests
       SET employee_uid = NULL, created_by_uid = NULL
     WHERE id = 'historical-replay-missing-identity'
  `).run();

  const before = await businessSnapshot(db);
  const response = await post(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine",
    {
      requestType: "attendance_correction",
      idempotencyKey: "historical-replay-missing-identity",
      payload: {
        correctionType: "add_check_in",
        date: "2035-02-03",
        requestedTime: "09:00",
        reason: "Synthetic historical replay",
      },
    }
  );
  await assertRejectedWithoutDomainMutation(
    db,
    response,
    409,
    "core_api:idempotency_key_reused",
    before
  );
  assert.equal(
    JSON.stringify(response.body).includes("historical-replay-missing-identity"),
    false
  );
});

test("replay requires exactly one consistent submitted event even when the note is empty", async t => {
  const { db, post } = await setup(t);
  const requestBody = idempotencyKey => ({
    requestType: "attendance_correction",
    idempotencyKey,
    payload: {
      correctionType: "add_check_in",
      date: "2035-02-06",
      requestedTime: "09:00",
      reason: "Synthetic evidence validation",
    },
  });
  const create = async key => {
    const response = await post(
      "employee-a-uid",
      "/api/core/hr/employee-requests/mine",
      requestBody(key)
    );
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.data.id;
  };
  const rejectReplay = async key => {
    const before = await businessSnapshot(db);
    const response = await post(
      "employee-a-uid",
      "/api/core/hr/employee-requests/mine",
      requestBody(key)
    );
    await assertRejectedWithoutDomainMutation(
      db,
      response,
      409,
      "core_api:idempotency_key_reused",
      before
    );
  };

  const missingEventKey = "replay-missing-submitted-event";
  const missingEventId = await create(missingEventKey);
  await db.prepare(`
    DELETE FROM employee_request_events
     WHERE salon_id = 'main'
       AND request_id = ?
       AND event_type = 'submitted'
  `).bind(missingEventId).run();
  await rejectReplay(missingEventKey);

  const duplicateEventKey = "replay-duplicate-submitted-event";
  const duplicateEventId = await create(duplicateEventKey);
  await db.prepare(`
    INSERT INTO employee_request_events (
      id, salon_id, request_id, request_number, event_type, from_status,
      to_status, actor_uid, actor_email, actor_name, actor_role, note,
      payload_json, before_json, after_json, request_idempotency_key,
      ip, user_agent, created_at
    )
    SELECT 'duplicate-submitted-event', salon_id, request_id,
           request_number, event_type, from_status, to_status, actor_uid,
           actor_email, actor_name, actor_role, note, payload_json,
           before_json, after_json, request_idempotency_key || ':duplicate',
           ip, user_agent, created_at
      FROM employee_request_events
     WHERE salon_id = 'main'
       AND request_id = ?
       AND event_type = 'submitted'
  `).bind(duplicateEventId).run();
  await rejectReplay(duplicateEventKey);

  const inconsistentEventKey = "replay-inconsistent-submitted-event";
  const inconsistentEventId = await create(inconsistentEventKey);
  await db.prepare(`
    UPDATE employee_request_events
       SET actor_uid = 'different-actor'
     WHERE salon_id = 'main'
       AND request_id = ?
       AND event_type = 'submitted'
  `).bind(inconsistentEventId).run();
  await rejectReplay(inconsistentEventKey);
});

test("request replay rechecks current administrative authorization", async t => {
  const { db, post } = await setup(t);
  const now = new Date().toISOString();
  await db.prepare(`
    INSERT INTO app_users (
      id, firebase_uid, salon_id, email, display_name,
      primary_role, status, email_verified, created_at, updated_at
    ) VALUES (
      'admin-uid', 'admin-uid', 'main', 'admin@example.test',
      'Synthetic Admin', 'admin', 'active', 1, ?, ?
    )
  `).bind(now, now).run();
  const body = {
    requestType: "attendance_correction",
    employeeId: "employee-b",
    employeeUid: "employee-b-uid",
    idempotencyKey: "admin-replay-after-revocation",
    payload: {
      correctionType: "add_check_in",
      date: "2035-02-07",
      requestedTime: "09:00",
      reason: "Synthetic authorization revocation",
    },
  };
  const first = await post(
    "admin-uid",
    "/api/core/hr/employee-requests",
    body
  );
  assert.equal(first.status, 200, JSON.stringify(first.body));

  await db.prepare(`
    INSERT INTO user_permissions (
      id, salon_id, user_id, permission_key, effect, reason,
      created_by_user_id, created_at, updated_at
    ) VALUES (
      'deny-admin-request-create', 'main', 'admin-uid',
      'employee_requests.manage', 'deny', 'Synthetic QA revocation',
      'admin-uid', ?, ?
    )
  `).bind(now, now).run();

  const before = await businessSnapshot(db);
  const retry = await post(
    "admin-uid",
    "/api/core/hr/employee-requests",
    body
  );
  await assertRejectedWithoutDomainMutation(
    db,
    retry,
    403,
    "core_auth:missing_permission",
    before
  );
  assert.equal(JSON.stringify(retry.body).includes(first.body.data.id), false);
});

test("unauthorized self-service cannot observe HTTP idempotency ledger states", async t => {
  const { db, post } = await setup(t);
  const now = new Date().toISOString();
  const body = {
    requestType: "attendance_correction",
    idempotencyKey: "unauthorized-ledger-state-domain-key",
    payload: {
      correctionType: "add_check_in",
      date: "2035-02-16",
      requestedTime: "09:00",
      reason: "Synthetic unauthorized HTTP idempotency replay",
    },
  };
  const fingerprint = await requestFingerprint(
    new Request("https://core.test/api/core/hr/employee-requests/mine", {
      method: "POST",
      body: JSON.stringify(body),
    }),
    JSON.stringify({
      salonId: "main",
      actorUid: "employee-a-uid",
      userId: "employee-a-uid",
    })
  );
  const states = [
    { key: "auth-completed", state: "completed", fingerprint, status: 200 },
    { key: "auth-pending", state: "pending", fingerprint, status: null },
    {
      key: "auth-conflicting",
      state: "completed",
      fingerprint: "different-request-fingerprint",
      status: 200,
    },
    { key: "auth-reconciliation", state: "completed", fingerprint, status: 200 },
  ];
  for (const entry of states) {
    await db.prepare(`
      INSERT INTO core_idempotency_operations (
        salon_id, operation_id, request_fingerprint, state,
        response_status, response_body, first_request_id, last_request_id,
        created_at, completed_at, updated_at
      ) VALUES (
        'main', ?, ?, ?, ?, ?, 'seeded-request', 'seeded-request',
        ?, ?, ?
      )
    `).bind(
      entry.key,
      entry.fingerprint,
      entry.state,
      entry.status,
      entry.state === "completed"
        ? JSON.stringify({
            ok: true,
            data: {
              id: `private-${entry.key}`,
              marker: "cached-private-sentinel",
            },
          })
        : null,
      now,
      entry.state === "completed" ? now : null,
      now
    ).run();
  }
  await db.prepare(`
    INSERT INTO user_permissions (
      id, salon_id, user_id, permission_key, effect, reason,
      created_by_user_id, created_at, updated_at
    ) VALUES (
      'deny-employee-self-create', 'main', 'employee-a-uid',
      'employee_requests.own.create', 'deny', 'Synthetic QA denial',
      'employee-a-uid', ?, ?
    )
  `).bind(now, now).run();

  const before = await businessSnapshot(db);
  const malformedHeader = await post(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine",
    body,
    "main",
    { "Idempotency-Key": "invalid idempotency key" }
  );
  assert.equal(malformedHeader.status, 403, JSON.stringify(malformedHeader.body));
  assert.equal(malformedHeader.body.error, "core_auth:missing_permission");
  assert.deepEqual(await businessSnapshot(db), before);

  for (const entry of states) {
    const response = await post(
      "employee-a-uid",
      "/api/core/hr/employee-requests/mine",
      body,
      "main",
      { "Idempotency-Key": entry.key }
    );
    assert.equal(response.status, 403, JSON.stringify(response.body));
    assert.equal(response.body.error, "core_auth:missing_permission");
    assert.doesNotMatch(
      JSON.stringify(response.body),
      /cached-private-sentinel|private-auth-/
    );
    assert.deepEqual(await businessSnapshot(db), before);

    const ledgerRow = await db.prepare(`
      SELECT state, request_fingerprint, response_status, response_body,
             last_request_id
        FROM core_idempotency_operations
       WHERE salon_id = 'main' AND operation_id = ?
    `).bind(entry.key).first();
    assert.equal(ledgerRow.state, entry.state);
    assert.equal(ledgerRow.request_fingerprint, entry.fingerprint);
    assert.equal(ledgerRow.response_status, entry.status);
    assert.equal(ledgerRow.last_request_id, "seeded-request");
  }
});

test("authorization rejection does not poison a later grant or valid replay", async t => {
  const { db, post } = await setup(t);
  const now = new Date().toISOString();
  const body = {
    requestType: "attendance_correction",
    idempotencyKey: "grant-after-http-rejection",
    payload: {
      correctionType: "add_check_in",
      date: "2035-02-17",
      requestedTime: "09:00",
      reason: "Synthetic permission grant after rejection",
    },
  };
  const headers = { "Idempotency-Key": body.idempotencyKey };
  await db.prepare(`
    INSERT INTO user_permissions (
      id, salon_id, user_id, permission_key, effect, reason,
      created_by_user_id, created_at, updated_at
    ) VALUES (
      'deny-employee-self-create', 'main', 'employee-a-uid',
      'employee_requests.own.create', 'deny', 'Synthetic QA denial',
      'employee-a-uid', ?, ?
    )
  `).bind(now, now).run();

  const rejected = await post(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine",
    body,
    "main",
    headers
  );
  assert.equal(rejected.status, 403, JSON.stringify(rejected.body));
  assert.equal(
    Number((await db.prepare(`
      SELECT COUNT(*) AS count FROM core_idempotency_operations
       WHERE salon_id = 'main' AND operation_id = ?
    `).bind(headers["Idempotency-Key"]).first()).count),
    0
  );

  await db.prepare(`
    UPDATE user_permissions
       SET effect = 'allow', updated_at = ?
     WHERE salon_id = 'main'
       AND user_id = 'employee-a-uid'
       AND permission_key = 'employee_requests.own.create'
  `).bind(now).run();
  const created = await post(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine",
    body,
    "main",
    headers
  );
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.data.idempotent, undefined);
  const replay = await post(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine",
    body,
    "main",
    headers
  );
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.data.id, created.body.data.id);
  assert.equal(replay.body.data.idempotent, true);
  assert.equal(
    Number((await db.prepare(`
      SELECT COUNT(*) AS count FROM employee_requests
       WHERE salon_id = 'main' AND idempotency_key = ?
    `).bind(body.idempotencyKey).first()).count),
    1
  );
  assert.equal(
    Number((await db.prepare(`
      SELECT COUNT(*) AS count FROM core_idempotency_operations
       WHERE salon_id = 'main' AND operation_id = ?
    `).bind(headers["Idempotency-Key"]).first()).count),
    0
  );
});

test("permission revocation blocks a previously completed HTTP replay", async t => {
  const { db, post } = await setup(t);
  const now = new Date().toISOString();
  await db.prepare(`
    INSERT INTO app_users (
      id, firebase_uid, salon_id, email, display_name,
      primary_role, status, email_verified, created_at, updated_at
    ) VALUES (
      'admin-uid', 'admin-uid', 'main', 'admin@example.test',
      'Synthetic Admin', 'admin', 'active', 1, ?, ?
    )
  `).bind(now, now).run();
  const body = {
    requestType: "attendance_correction",
    employeeId: "employee-b",
    employeeUid: "employee-b-uid",
    idempotencyKey: "admin-http-replay-after-revocation",
    payload: {
      correctionType: "add_check_in",
      date: "2035-02-18",
      requestedTime: "09:00",
      reason: "Synthetic HTTP authorization revocation",
    },
  };
  const operationId = "admin-http-replay-after-revocation";
  const headers = { "Idempotency-Key": operationId };
  const first = await post(
    "admin-uid",
    "/api/core/hr/employee-requests",
    body,
    "main",
    headers
  );
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(
    Number((await db.prepare(`
      SELECT COUNT(*) AS count FROM core_idempotency_operations
       WHERE salon_id = 'main' AND operation_id = ?
    `).bind(operationId).first()).count),
    0
  );

  const fingerprint = await requestFingerprint(
    new Request("https://core.test/api/core/hr/employee-requests", {
      method: "POST",
      body: JSON.stringify(body),
    }),
    JSON.stringify({
      salonId: "main",
      actorUid: "admin-uid",
      userId: "admin-uid",
    })
  );
  await db.prepare(`
    INSERT INTO core_idempotency_operations (
      salon_id, operation_id, request_fingerprint, state,
      response_status, response_body, first_request_id, last_request_id,
      created_at, completed_at, updated_at
    ) VALUES (
      'main', ?, ?, 'completed', 200, ?, 'original-request',
      'original-request', ?, ?, ?
    )
  `).bind(
    operationId,
    fingerprint,
    JSON.stringify({
      ok: true,
      data: { id: first.body.data.id, marker: "cached-private-sentinel" },
    }),
    now,
    now,
    now
  ).run();
  await db.prepare(`
    INSERT INTO user_permissions (
      id, salon_id, user_id, permission_key, effect, reason,
      created_by_user_id, created_at, updated_at
    ) VALUES (
      'deny-admin-request-create', 'main', 'admin-uid',
      'employee_requests.manage', 'deny', 'Synthetic QA revocation',
      'admin-uid', ?, ?
    )
  `).bind(now, now).run();

  const before = await businessSnapshot(db);
  const retry = await post(
    "admin-uid",
    "/api/core/hr/employee-requests",
    body,
    "main",
    headers
  );
  assert.equal(retry.status, 403, JSON.stringify(retry.body));
  assert.equal(retry.body.error, "core_auth:missing_permission");
  assert.doesNotMatch(
    JSON.stringify(retry.body),
    new RegExp(`${first.body.data.id}|cached-private-sentinel`)
  );
  assert.deepEqual(await businessSnapshot(db), before);
  assert.equal(
    (await db.prepare(`
      SELECT last_request_id FROM core_idempotency_operations
       WHERE salon_id = 'main' AND operation_id = ?
    `).bind(operationId).first()).last_request_id,
    "original-request"
  );
});

test("self-service replay fails closed after the authenticated employee linkage changes", async t => {
  const { db, post } = await setup(t);
  const body = {
    requestType: "attendance_correction",
    idempotencyKey: "replay-after-employee-link-change",
    payload: {
      correctionType: "add_check_in",
      date: "2035-02-08",
      requestedTime: "09:00",
      reason: "Synthetic employee link change",
    },
  };
  const first = await post(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine",
    body,
    "main",
    { "Idempotency-Key": body.idempotencyKey }
  );
  assert.equal(first.status, 200, JSON.stringify(first.body));

  await db.prepare(`
    UPDATE user_employee_links
       SET link_status = 'unlinked'
     WHERE salon_id = 'main'
       AND user_id = 'employee-a-uid'
       AND employee_id = 'employee-a'
  `).run();

  const before = await businessSnapshot(db);
  const retry = await post(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine",
    body,
    "main",
    { "Idempotency-Key": body.idempotencyKey }
  );
  await assertRejectedWithoutDomainMutation(
    db,
    retry,
    409,
    "core_employee_request:employee_link_required",
    before
  );
  assert.equal(JSON.stringify(retry.body).includes(first.body.data.id), false);
});

test("request idempotency keys are isolated by the authenticated tenant", async t => {
  const { db, post } = await setup(t);
  const idempotencyKey = "tenant-scoped-request-key";
  const payload = {
    correctionType: "add_check_in",
    date: "2035-02-04",
    requestedTime: "09:00",
    reason: "Synthetic tenant replay",
  };
  const mainRequest = await post(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine",
    {
      requestType: "attendance_correction",
      idempotencyKey,
      payload,
    }
  );
  assert.equal(mainRequest.status, 200, JSON.stringify(mainRequest.body));

  const year = new Date().getUTCFullYear();
  await db.prepare(`
    INSERT INTO employee_request_counters (
      salon_id, request_year, request_type, last_number, updated_at
    ) VALUES ('other-salon', ?, 'attendance_correction', 100, ?)
  `).bind(year, new Date().toISOString()).run();

  const foreignRequest = await post(
    "foreign-uid",
    "/api/core/hr/employee-requests/mine",
    {
      requestType: "attendance_correction",
      idempotencyKey,
      payload,
    },
    "other-salon"
  );
  assert.equal(foreignRequest.status, 200, JSON.stringify(foreignRequest.body));
  assert.notEqual(foreignRequest.body.data.id, mainRequest.body.data.id);
  assert.equal(foreignRequest.body.data.salon_id, "other-salon");
  assert.equal(foreignRequest.body.data.employee_id, "foreign-employee");

  const rows = await db.prepare(`
    SELECT salon_id, employee_id
      FROM employee_requests
     WHERE idempotency_key = ?
     ORDER BY salon_id
  `).bind(idempotencyKey).all();
  assert.deepEqual(rows.results, [
    { salon_id: "main", employee_id: "employee-a" },
    { salon_id: "other-salon", employee_id: "foreign-employee" },
  ]);
});

test("concurrent identical requests create one request while conflicting payloads fail", async t => {
  const { db, post } = await setup(t);
  const identical = {
    requestType: "attendance_correction",
    idempotencyKey: "concurrent-identical-request",
    payload: {
      correctionType: "add_check_in",
      date: "2035-02-05",
      requestedTime: "09:00",
      reason: "Synthetic concurrent retry",
    },
  };
  const identicalResponses = await Promise.all([
    post("employee-a-uid", "/api/core/hr/employee-requests/mine", identical),
    post("employee-a-uid", "/api/core/hr/employee-requests/mine", identical),
  ]);
  assert.deepEqual(identicalResponses.map(response => response.status), [200, 200]);
  assert.equal(identicalResponses[0].body.data.id, identicalResponses[1].body.data.id);
  assert.equal(
    Number((await db.prepare(`
      SELECT COUNT(*) AS count FROM employee_requests
       WHERE salon_id = 'main' AND idempotency_key = ?
    `).bind(identical.idempotencyKey).first()).count),
    1
  );
  assert.equal(
    Number((await db.prepare(`
      SELECT COUNT(*) AS count FROM employee_request_events
       WHERE salon_id = 'main'
         AND request_id = ?
         AND event_type = 'submitted'
    `).bind(identicalResponses[0].body.data.id).first()).count),
    1
  );
  assert.equal(
    Number((await db.prepare(`
      SELECT COUNT(*) AS count FROM notification_records
       WHERE salon_id = 'main'
         AND related_type = 'employee_request'
         AND related_id = ?
    `).bind(identicalResponses[0].body.data.id).first()).count),
    1
  );

  const beforeConflict = await businessSnapshot(db);
  const conflicting = {
    ...identical,
    idempotencyKey: "concurrent-conflicting-request",
  };
  const conflictingResponses = await Promise.all([
    post("employee-a-uid", "/api/core/hr/employee-requests/mine", conflicting),
    post("employee-a-uid", "/api/core/hr/employee-requests/mine", {
      ...conflicting,
      payload: { ...conflicting.payload, requestedTime: "10:00" },
    }),
  ]);
  assert.deepEqual(
    conflictingResponses.map(response => response.status).sort(),
    [200, 409]
  );
  const rejection = conflictingResponses.find(response => response.status === 409);
  assert.equal(rejection.body.error, "core_api:idempotency_key_reused");
  assert.equal(
    Number((await db.prepare(`
      SELECT COUNT(*) AS count FROM employee_requests
       WHERE salon_id = 'main' AND idempotency_key = ?
    `).bind(conflicting.idempotencyKey).first()).count),
    1
  );
  const afterConflict = await businessSnapshot(db);
  assert.equal(afterConflict.requests, beforeConflict.requests + 1);
  assert.equal(afterConflict.requestEvents, beforeConflict.requestEvents + 1);
  assert.equal(afterConflict.submittedEvents, beforeConflict.submittedEvents + 1);
  assert.equal(
    afterConflict.employeeNotifications,
    beforeConflict.employeeNotifications + 1
  );
  assert.equal(afterConflict.annualLedger, beforeConflict.annualLedger);
  assert.equal(afterConflict.timeLedger, beforeConflict.timeLedger);
  assert.deepEqual(afterConflict.annualBalances, beforeConflict.annualBalances);
  assert.deepEqual(afterConflict.timeBalances, beforeConflict.timeBalances);
  assert.deepEqual(afterConflict.payrollCounts, beforeConflict.payrollCounts);
});

test("creation batch stays within D1 statement limits across recipient counts", async t => {
  const { db, post } = await setup(t);
  const recipientCounts = [0, 1, 2, 5, 10, 100];
  const now = new Date().toISOString();
  for (let index = 1; index < 100; index += 1) {
    const uid = `qa-manager-${String(index).padStart(3, "0")}`;
    await db.prepare(`
      INSERT INTO app_users (
        id, firebase_uid, salon_id, email, display_name, primary_role,
        status, email_verified, created_at, updated_at
      ) VALUES (?, ?, 'main', ?, ?, 'staff', 'active', 1, ?, ?)
    `).bind(uid, uid, `${uid}@example.test`, uid, now, now).run();
  }

  for (const recipientCount of recipientCounts) {
    await db.prepare(`
      UPDATE app_users SET primary_role = 'staff'
       WHERE salon_id = 'main' AND firebase_uid LIKE 'qa-manager-%'
    `).run();
    await db.prepare(`
      UPDATE app_users SET primary_role = ?
       WHERE salon_id = 'main' AND firebase_uid = 'owner-uid'
    `).bind(recipientCount === 0 ? "staff" : "owner").run();
    if (recipientCount > 1) {
      const lastRecipient = `qa-manager-${String(recipientCount - 1).padStart(3, "0")}`;
      await db.prepare(`
        UPDATE app_users SET primary_role = 'hr'
         WHERE salon_id = 'main'
           AND firebase_uid BETWEEN 'qa-manager-001' AND ?
      `).bind(lastRecipient).run();
    }

    const response = await post(
      "employee-a-uid",
      "/api/core/hr/employee-requests/mine",
      {
        requestType: "attendance_correction",
        idempotencyKey: `recipient-limit-${recipientCount}`,
        payload: {
          correctionType: "add_check_in",
          date: "2035-02-15",
          requestedTime: "09:00",
          reason: `Synthetic ${recipientCount} recipient D1 limit test`,
        },
      }
    );

    assert.equal(response.status, 200, JSON.stringify(response.body));
    const requestId = response.body.data.id;
    const persistedNotifications = await db.prepare(`
      SELECT target_uid
        FROM notification_records
       WHERE salon_id = 'main'
         AND related_type = 'employee_request'
         AND related_id = ?
       ORDER BY target_uid
    `).bind(requestId).all();
    assert.equal(persistedNotifications.results.length, recipientCount);
    assert.equal(
      new Set(persistedNotifications.results.map(row => row.target_uid)).size,
      recipientCount
    );

    const requestRow = await db.prepare(`
      SELECT * FROM employee_requests WHERE id = ?
    `).bind(requestId).first();
    const capturedStatements = [];
    const fakeDb = {
      prepare(sql) {
        return {
          bind(...params) {
            return { sql, params };
          },
        };
      },
      batch(statements) {
        capturedStatements.push(...statements);
        return statements.map((_, index) => ({
          results: index === statements.length - 1 ? [{ created: 1 }] : [],
        }));
      },
    };
    const targetUids = persistedNotifications.results.map(row => row.target_uid);
    await createEmployeeRequestAtomically(fakeDb, {
      salonId: "main",
      row: requestRow,
      actor: { uid: "employee-a-uid" },
      eventPayload: { requestType: "attendance_correction" },
      eventNote: null,
      idempotencyKey: `limit-metrics-${recipientCount}`,
      notifications: targetUids.map(targetUid => ({
        targetUid,
        title: `Expected ${targetUid}`,
        body: "Synthetic D1 parameter bound test",
      })),
    });

    assert.ok(capturedStatements.length > 0);
    assert.ok(
      capturedStatements.every(statement => statement.params.length <= 100),
      `D1 statement exceeded 100 bound parameters for ${recipientCount} recipients`
    );
    assert.ok(
      capturedStatements.every(
        statement => new TextEncoder().encode(statement.sql).length <= 100_000
      ),
      `D1 statement exceeded 100 KB for ${recipientCount} recipients`
    );
    const notificationStatements = capturedStatements.filter(statement =>
      statement.sql.includes("INSERT INTO notification_records")
    );
    const notificationGuards = capturedStatements.filter(statement =>
      statement.sql.includes("AS notification_valid")
    );
    const finalGuards = capturedStatements.filter(statement =>
      statement.sql.includes("AS created")
    );
    assert.equal(notificationStatements.length, recipientCount);
    assert.equal(notificationGuards.length, recipientCount);
    assert.equal(finalGuards.length, 1);
    assert.ok(
      finalGuards[0].params.length <= 100,
      `Final invariant guard used ${finalGuards[0].params.length} parameters`
    );
    assert.equal(finalGuards[0].params.length, 82);
    assert.equal(
      Math.max(...capturedStatements.map(statement => statement.params.length)),
      82
    );
    assert.equal(capturedStatements.length, 4 + recipientCount * 2);
  }
});

test("frontend submission adapter reuses one key through the authorized HTTP/D1 flow", async t => {
  const { db, post } = await setup(t);
  const uiSource = readFileSync("src/pages/hr/EmployeeRequests.tsx", "utf8");
  const serviceSource = readFileSync("src/services/employeeRequests.ts", "utf8");
  assert.match(uiSource, /idempotencyKey:\s*operation\.key/);
  assert.match(serviceSource, /buildEmployeeRequestSubmission/);
  assert.match(serviceSource, /operationId:\s*operation\.operationId/);

  const identity = {
    tenantId: "main",
    actorUid: "employee-a-uid",
    employeeId: "employee-a",
  };
  for (const [requestType, payload] of [
    ["attendance_correction", {
      correctionType: "add_check_in",
      date: "2035-02-20",
      requestedTime: "09:00",
      reason: "Synthetic frontend retry",
    }],
    ["salary_certificate", {
      addressee: "Synthetic bank",
      reason: "Proof of employment",
      notes: "",
    }],
  ]) {
    const operation = resolveEmployeeRequestOperation(
      null,
      identity,
      requestType,
      payload
    );
    const input = { requestType, payload };
    const submission = buildEmployeeRequestSubmission(input, operation.key);
    assert.equal(submission.operationId, submission.body.idempotencyKey);

    const first = await post(
      identity.actorUid,
      "/api/core/hr/employee-requests/mine",
      submission.body,
      identity.tenantId,
      { "Idempotency-Key": submission.operationId }
    );
    assert.equal(first.status, 200, JSON.stringify(first.body));

    const retryOperation = resolveEmployeeRequestOperation(
      operation,
      identity,
      requestType,
      payload
    );
    assert.equal(retryOperation.key, operation.key);
    const retrySubmission = buildEmployeeRequestSubmission(input, retryOperation.key);
    const retry = await post(
      identity.actorUid,
      "/api/core/hr/employee-requests/mine",
      retrySubmission.body,
      identity.tenantId,
      { "Idempotency-Key": retrySubmission.operationId }
    );
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    assert.equal(retry.body.data.id, first.body.data.id);
    assert.equal(retry.body.data.idempotent, true);

    const conflictingPayload = {
      ...payload,
      reason: "Different semantic operation",
    };
    const conflicting = buildEmployeeRequestSubmission(
      { requestType, payload: conflictingPayload },
      operation.key
    );
    const conflictResponse = await post(
      identity.actorUid,
      "/api/core/hr/employee-requests/mine",
      conflicting.body,
      identity.tenantId,
      { "Idempotency-Key": conflicting.operationId }
    );
    assert.equal(conflictResponse.status, 409);

    const mismatchedHeader = await post(
      identity.actorUid,
      "/api/core/hr/employee-requests/mine",
      submission.body,
      identity.tenantId,
      { "Idempotency-Key": `${operation.key}:other` }
    );
    assert.equal(mismatchedHeader.status, 400);
    assert.equal(mismatchedHeader.body.error, "core_api:invalid_idempotency_key");
  }

  assert.equal(
    (await db.prepare(`
      SELECT COUNT(*) AS count
        FROM employee_requests
       WHERE salon_id = 'main'
         AND employee_id = 'employee-a'
         AND request_type IN ('attendance_correction', 'salary_certificate')
    `).first()).count,
    2
  );
});

test("request creation rolls back request and audit when submitted event insertion fails", async t => {
  const { db, post } = await setup(t);
  const idempotencyKey = "atomic-event-insert-failure";
  const body = {
    requestType: "attendance_correction",
    idempotencyKey,
    payload: {
      correctionType: "add_check_in",
      date: "2035-02-09",
      requestedTime: "09:00",
      reason: "Synthetic atomic event failure",
    },
  };
  const before = await businessSnapshot(db);
  await db.prepare(`
    CREATE TRIGGER reject_test_submitted_event
    BEFORE INSERT ON employee_request_events
    WHEN NEW.event_type = 'submitted'
    BEGIN
      SELECT RAISE(ABORT, 'synthetic_submitted_event_failure');
    END
  `).run();

  const failed = await post(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine",
    body
  );
  assert.equal(failed.status, 500, JSON.stringify(failed.body));
  assert.deepEqual(await businessSnapshot(db), before);
  assert.equal(
    Number((await db.prepare(`
      SELECT COUNT(*) AS count
        FROM employee_requests
       WHERE salon_id = 'main' AND idempotency_key = ?
    `).bind(idempotencyKey).first()).count),
    0
  );

  await db.prepare("DROP TRIGGER reject_test_submitted_event").run();
  const retry = await post(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine",
    body
  );
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  const requestId = retry.body.data.id;
  assert.equal(
    Number((await db.prepare(`
      SELECT COUNT(*) AS count FROM employee_requests WHERE id = ?
    `).bind(requestId).first()).count),
    1
  );
  assert.equal(
    Number((await db.prepare(`
      SELECT COUNT(*) AS count FROM employee_request_events
       WHERE salon_id = 'main' AND request_id = ? AND event_type = 'submitted'
    `).bind(requestId).first()).count),
    1
  );
  assert.equal(
    Number((await db.prepare(`
      SELECT COUNT(*) AS count FROM notification_records
       WHERE salon_id = 'main' AND related_id = ?
         AND related_type = 'employee_request'
    `).bind(requestId).first()).count),
    1
  );
});

test("RAISE(IGNORE) on any required creation insert rolls back the batch", async t => {
  const { db, post } = await setup(t);
  const before = await businessSnapshot(db);
  const stages = [
    {
      name: "request",
      sql: key => `
        CREATE TRIGGER ignore_test_employee_request
        BEFORE INSERT ON employee_requests
        WHEN NEW.idempotency_key = '${key}'
        BEGIN
          SELECT RAISE(IGNORE);
        END
      `,
    },
    {
      name: "submitted-event",
      sql: key => `
        CREATE TRIGGER ignore_test_submitted_event
        BEFORE INSERT ON employee_request_events
        WHEN NEW.event_type = 'submitted'
          AND EXISTS (
            SELECT 1 FROM employee_requests
             WHERE id = NEW.request_id AND idempotency_key = '${key}'
          )
        BEGIN
          SELECT RAISE(IGNORE);
        END
      `,
    },
    {
      name: "notification",
      sql: key => `
        CREATE TRIGGER ignore_test_employee_request_notification
        BEFORE INSERT ON notification_records
        WHEN NEW.related_type = 'employee_request'
          AND EXISTS (
            SELECT 1 FROM employee_requests
             WHERE id = NEW.related_id AND idempotency_key = '${key}'
          )
        BEGIN
          SELECT RAISE(IGNORE);
        END
      `,
    },
  ];

  for (const stage of stages) {
    const idempotencyKey = `atomic-ignore-${stage.name}`;
    const triggerName = stage.name === "request"
      ? "ignore_test_employee_request"
      : stage.name === "submitted-event"
        ? "ignore_test_submitted_event"
        : "ignore_test_employee_request_notification";
    await db.prepare(stage.sql(idempotencyKey)).run();

    const failed = await post(
      "employee-a-uid",
      "/api/core/hr/employee-requests/mine",
      {
        requestType: "attendance_correction",
        idempotencyKey,
        payload: {
          correctionType: "add_check_in",
          date: "2035-02-10",
          requestedTime: "09:00",
          reason: `Synthetic ignored ${stage.name} insert`,
        },
      }
    );
    assert.equal(failed.status, 500, JSON.stringify(failed.body));
    assert.deepEqual(await businessSnapshot(db), before);
    assert.equal(
      Number((await db.prepare(`
        SELECT COUNT(*) AS count
          FROM employee_requests
         WHERE salon_id = 'main' AND idempotency_key = ?
      `).bind(idempotencyKey).first()).count),
      0
    );
    await db.prepare(`DROP TRIGGER ${triggerName}`).run();
  }
});

test("RAISE(ABORT) on request insertion leaves all creation tables unchanged", async t => {
  const { db, post } = await setup(t);
  const idempotencyKey = "atomic-abort-request-insert";
  const before = await businessSnapshot(db);
  await db.prepare(`
    CREATE TRIGGER abort_test_employee_request
    BEFORE INSERT ON employee_requests
    WHEN NEW.idempotency_key = '${idempotencyKey}'
    BEGIN
      SELECT RAISE(ABORT, 'synthetic_request_failure');
    END
  `).run();

  const failed = await post(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine",
    {
      requestType: "attendance_correction",
      idempotencyKey,
      payload: {
        correctionType: "add_check_in",
        date: "2035-02-11",
        requestedTime: "09:00",
        reason: "Synthetic aborted request insert",
      },
    }
  );
  assert.equal(failed.status, 500, JSON.stringify(failed.body));
  assert.deepEqual(await businessSnapshot(db), before);
  assert.equal(
    Number((await db.prepare(`
      SELECT COUNT(*) AS count
        FROM employee_requests
       WHERE salon_id = 'main' AND idempotency_key = ?
    `).bind(idempotencyKey).first()).count),
    0
  );
});

test("request payload, salary snapshot, and immutable field tampering rolls back", async t => {
  const { db, post } = await setup(t);
  const cases = [
    {
      name: "payload",
      requestType: "attendance_correction",
      payload: {
        correctionType: "add_check_in",
        date: "2035-02-12",
        requestedTime: "09:00",
        reason: "Synthetic payload integrity",
      },
      sql: key => `
        CREATE TRIGGER tamper_test_request_payload
        AFTER INSERT ON employee_requests
        WHEN NEW.idempotency_key = '${key}'
        BEGIN
          UPDATE employee_requests SET payload_json = '{}'
           WHERE id = NEW.id;
        END
      `,
      trigger: "tamper_test_request_payload",
    },
    {
      name: "salary-snapshot",
      requestType: "salary_certificate",
      payload: {
        addressee: "Synthetic bank",
        reason: "Synthetic salary snapshot integrity",
        notes: "",
      },
      sql: key => `
        CREATE TRIGGER tamper_test_salary_snapshot
        AFTER INSERT ON employee_requests
        WHEN NEW.idempotency_key = '${key}'
        BEGIN
          UPDATE employee_requests
             SET payload_json = json_set(
               NEW.payload_json, '$.baseSalaryHalalas', 1
             )
           WHERE id = NEW.id;
        END
      `,
      trigger: "tamper_test_salary_snapshot",
    },
    {
      name: "immutable-fields",
      requestType: "attendance_correction",
      payload: {
        correctionType: "add_check_in",
        date: "2035-02-13",
        requestedTime: "09:00",
        reason: "Synthetic immutable field integrity",
      },
      sql: key => `
        CREATE TRIGGER tamper_test_request_immutable_fields
        AFTER INSERT ON employee_requests
        WHEN NEW.idempotency_key = '${key}'
        BEGIN
          UPDATE employee_requests
             SET employee_uid = 'tampered-employee',
                 created_by_uid = 'tampered-creator',
                 title = 'Tampered title',
                 priority = 'urgent',
                 status = 'approved',
                 version = 2
           WHERE id = NEW.id;
        END
      `,
      trigger: "tamper_test_request_immutable_fields",
    },
  ];

  for (const testCase of cases) {
    const idempotencyKey = `atomic-invariant-${testCase.name}`;
    const beforeBusiness = await businessSnapshot(db);
    const beforeRows = await creationRowsSnapshot(db);
    await db.prepare(testCase.sql(idempotencyKey)).run();

    const failed = await post(
      "employee-a-uid",
      "/api/core/hr/employee-requests/mine",
      {
        requestType: testCase.requestType,
        idempotencyKey,
        payload: testCase.payload,
      }
    );
    assert.equal(failed.status, 500, JSON.stringify(failed.body));
    assert.deepEqual(await businessSnapshot(db), beforeBusiness);
    assert.deepEqual(await creationRowsSnapshot(db), beforeRows);
    await db.prepare(`DROP TRIGGER ${testCase.trigger}`).run();
  }
});

test("notification set mutations and extra submitted events roll back creation", async t => {
  const { db, post } = await setup(t);
  const cases = [
    {
      name: "extra-notification",
      sql: key => `
        CREATE TRIGGER add_test_extra_notification
        AFTER INSERT ON notification_records
        WHEN NEW.id LIKE 'request_notification_%'
          AND EXISTS (
            SELECT 1 FROM employee_requests
             WHERE id = NEW.related_id AND idempotency_key = '${key}'
          )
        BEGIN
          INSERT INTO notification_records (
            id, salon_id, target_uid, title, body, notification_type,
            related_type, related_id, is_read, read_at, created_at, updated_at
          ) VALUES (
            'qa_extra_' || NEW.id, NEW.salon_id, 'unexpected-recipient',
            NEW.title, NEW.body, NEW.notification_type,
            NEW.related_type, NEW.related_id, 0, NULL,
            NEW.created_at, NEW.updated_at
          );
        END
      `,
      trigger: "add_test_extra_notification",
    },
    {
      name: "wrong-recipient",
      sql: key => `
        CREATE TRIGGER tamper_test_notification_recipient
        AFTER INSERT ON notification_records
        WHEN NEW.id LIKE 'request_notification_%'
          AND EXISTS (
            SELECT 1 FROM employee_requests
             WHERE id = NEW.related_id AND idempotency_key = '${key}'
          )
        BEGIN
          UPDATE notification_records SET target_uid = 'wrong-recipient'
           WHERE id = NEW.id;
        END
      `,
      trigger: "tamper_test_notification_recipient",
    },
    {
      name: "wrong-tenant",
      sql: key => `
        CREATE TRIGGER tamper_test_notification_tenant
        AFTER INSERT ON notification_records
        WHEN NEW.id LIKE 'request_notification_%'
          AND EXISTS (
            SELECT 1 FROM employee_requests
             WHERE id = NEW.related_id AND idempotency_key = '${key}'
          )
        BEGIN
          UPDATE notification_records SET salon_id = 'other-salon'
           WHERE id = NEW.id;
        END
      `,
      trigger: "tamper_test_notification_tenant",
    },
    {
      name: "wrong-content",
      sql: key => `
        CREATE TRIGGER tamper_test_notification_content
        AFTER INSERT ON notification_records
        WHEN NEW.id LIKE 'request_notification_%'
          AND EXISTS (
            SELECT 1 FROM employee_requests
             WHERE id = NEW.related_id AND idempotency_key = '${key}'
          )
        BEGIN
          UPDATE notification_records SET body = 'Tampered notification'
           WHERE id = NEW.id;
        END
      `,
      trigger: "tamper_test_notification_content",
    },
    {
      name: "wrong-type",
      sql: key => `
        CREATE TRIGGER tamper_test_notification_type
        AFTER INSERT ON notification_records
        WHEN NEW.id LIKE 'request_notification_%'
          AND EXISTS (
            SELECT 1 FROM employee_requests
             WHERE id = NEW.related_id AND idempotency_key = '${key}'
          )
        BEGIN
          UPDATE notification_records
             SET notification_type = 'unexpected'
           WHERE id = NEW.id;
        END
      `,
      trigger: "tamper_test_notification_type",
    },
    {
      name: "extra-submitted-event",
      sql: key => `
        CREATE TRIGGER add_test_extra_submitted_event
        AFTER INSERT ON employee_request_events
        WHEN NEW.event_type = 'submitted'
          AND NEW.id NOT LIKE '%_extra'
          AND EXISTS (
            SELECT 1 FROM employee_requests
             WHERE id = NEW.request_id AND idempotency_key = '${key}'
          )
        BEGIN
          INSERT INTO employee_request_events (
            id, salon_id, request_id, request_number, event_type,
            from_status, to_status, actor_uid, actor_email, actor_name,
            actor_role, note, payload_json, before_json, after_json,
            request_idempotency_key, ip, user_agent, created_at
          ) VALUES (
            NEW.id || '_extra', NEW.salon_id, NEW.request_id,
            NEW.request_number, NEW.event_type, NEW.from_status,
            NEW.to_status, NEW.actor_uid, NEW.actor_email, NEW.actor_name,
            NEW.actor_role, NEW.note, NEW.payload_json, NEW.before_json,
            NEW.after_json, NEW.request_idempotency_key, NEW.ip,
            NEW.user_agent, NEW.created_at
          );
        END
      `,
      trigger: "add_test_extra_submitted_event",
    },
  ];

  for (const testCase of cases) {
    const idempotencyKey = `atomic-invariant-${testCase.name}`;
    const beforeBusiness = await businessSnapshot(db);
    const beforeRows = await creationRowsSnapshot(db);
    await db.prepare(testCase.sql(idempotencyKey)).run();

    const failed = await post(
      "employee-a-uid",
      "/api/core/hr/employee-requests/mine",
      {
        requestType: "attendance_correction",
        idempotencyKey,
        payload: {
          correctionType: "add_check_in",
          date: "2035-02-14",
          requestedTime: "09:00",
          reason: `Synthetic ${testCase.name}`,
        },
      }
    );
    assert.equal(failed.status, 500, JSON.stringify(failed.body));
    assert.deepEqual(await businessSnapshot(db), beforeBusiness);
    assert.deepEqual(await creationRowsSnapshot(db), beforeRows);
    await db.prepare(`DROP TRIGGER ${testCase.trigger}`).run();
  }
});

test("salary certificate request, submitted event, and notifications roll back atomically on notification failure", async t => {
  const { db, post } = await setup(t);
  const idempotencyKey = "atomic-salary-notification-failure";
  const body = {
    requestType: "salary_certificate",
    idempotencyKey,
    payload: {
      addressee: "Synthetic bank",
      reason: "Synthetic atomic notification failure",
      notes: "",
    },
  };
  const before = await businessSnapshot(db);
  await db.prepare(`
    CREATE TRIGGER reject_test_employee_request_notification
    BEFORE INSERT ON notification_records
    WHEN NEW.related_type = 'employee_request'
    BEGIN
      SELECT RAISE(ABORT, 'synthetic_notification_failure');
    END
  `).run();

  const failed = await post(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine",
    body
  );
  assert.equal(failed.status, 500, JSON.stringify(failed.body));
  assert.deepEqual(await businessSnapshot(db), before);
  assert.equal(
    Number((await db.prepare(`
      SELECT COUNT(*) AS count
        FROM employee_requests
       WHERE salon_id = 'main' AND idempotency_key = ?
    `).bind(idempotencyKey).first()).count),
    0
  );

  await db.prepare("DROP TRIGGER reject_test_employee_request_notification").run();
  const retry = await post(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine",
    body
  );
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  const requestId = retry.body.data.id;
  const request = await db.prepare(`
    SELECT request_type, employee_id, salon_id, payload_json
      FROM employee_requests WHERE id = ?
  `).bind(requestId).first();
  assert.equal(request.request_type, "salary_certificate");
  assert.equal(request.employee_id, "employee-a");
  assert.equal(request.salon_id, "main");
  assert.equal(JSON.parse(request.payload_json).baseSalaryHalalas, 250000);
  assert.equal(
    Number((await db.prepare(`
      SELECT COUNT(*) AS count FROM employee_request_events
       WHERE salon_id = 'main' AND request_id = ? AND event_type = 'submitted'
    `).bind(requestId).first()).count),
    1
  );
  assert.equal(
    Number((await db.prepare(`
      SELECT COUNT(*) AS count FROM notification_records
       WHERE salon_id = 'main' AND related_id = ?
         AND related_type = 'employee_request'
    `).bind(requestId).first()).count),
    1
  );

  const authorizedReplay = await post(
    "employee-a-uid",
    "/api/core/hr/employee-requests/mine",
    body
  );
  assert.equal(authorizedReplay.status, 200, JSON.stringify(authorizedReplay.body));
  assert.equal(authorizedReplay.body.data.id, requestId);
  assert.equal(authorizedReplay.body.data.idempotent, true);
  assert.equal(
    Number((await db.prepare(`
      SELECT COUNT(*) AS count FROM employee_requests
       WHERE salon_id = 'main' AND idempotency_key = ?
    `).bind(idempotencyKey).first()).count),
    1
  );
  assert.equal(
    Number((await db.prepare(`
      SELECT COUNT(*) AS count FROM employee_request_events
       WHERE salon_id = 'main' AND request_id = ? AND event_type = 'submitted'
    `).bind(requestId).first()).count),
    1
  );
  assert.equal(
    Number((await db.prepare(`
      SELECT COUNT(*) AS count FROM notification_records
       WHERE salon_id = 'main' AND related_id = ?
         AND related_type = 'employee_request'
    `).bind(requestId).first()).count),
    1
  );
});


test("ARC-113 HTTP: overtime revocation enforces live authorization", async t => {
  const { db, post } = await setup(t);

  const { executeStatutoryOvertimeRequest } =
    await import("./core/repositories/employee-request-overtime.js");

  const now = new Date().toISOString();

  const requestId = "arc113-http-overtime";
  const pendingId = "arc113-http-pending-overtime";

  const pathFor = id =>
    `/api/core/hr/employee-requests/${id}/overtime-booking-revocation`;

  async function seedApprovedRequest(id, date) {
    await db.prepare(`
      INSERT INTO employee_requests (
        id,
        request_number,
        salon_id,
        employee_id,
        employee_uid,
        employee_name_snapshot,
        request_type,
        status,
        priority,
        title,
        payload_json,
        execution_status,
        execution_attempts,
        idempotency_key,
        version,
        submitted_at,
        approved_at,
        created_at,
        updated_at
      ) VALUES (
        ?, ?,
        'main',
        'employee-a',
        'employee-a-uid',
        'Synthetic Employee',
        'overtime',
        'approved',
        'normal',
        'ARC-113 HTTP authorization',
        ?,
        'not_started',
        0,
        ?,
        3,
        ?, ?, ?, ?
      )
    `).bind(
      id,
      `REQ-${id}`,
      JSON.stringify({
        date,
        startTime: "20:00",
        endTime: "22:00",
        requestedMinutes: 120,
        reason: "Synthetic overtime authorization",
      }),
      `key-${id}`,
      now,
      now,
      now,
      now
    ).run();
  }

  await seedApprovedRequest(requestId, "2099-06-15");
  await seedApprovedRequest(pendingId, "2099-06-16");

  const executed = await executeStatutoryOvertimeRequest(
    db,
    "main",
    requestId,
    {
      version: 3,
      approvedMinutes: 120,
      approvedStartTime: "20:00",
      approvedEndTime: "22:00",
      compensationMode: "cash_overtime",
    },
    {
      uid: "owner-uid",
      role: "owner",
    }
  );

  assert.equal(executed.status, "completed");

  const body = {
    reason: "Operational schedule changed",
    idempotencyKey: "arc113-http-revocation-key",
  };

  const headers = {
    "Idempotency-Key": body.idempotencyKey,
  };

  async function readState() {
    const requests = await db.prepare(`
      SELECT *
      FROM employee_requests
      WHERE id IN (?, ?)
      ORDER BY id
    `).bind(requestId, pendingId).all();

    const overtime = await db.prepare(`
      SELECT *
      FROM employee_overtime_records
      WHERE request_id = ?
    `).bind(requestId).all();

    const revocations = await db.prepare(`
      SELECT *
      FROM employee_overtime_booking_revocations
      WHERE request_id IN (?, ?)
      ORDER BY request_id
    `).bind(requestId, pendingId).all();

    return {
      requests: requests.results,
      overtime: overtime.results,
      revocations: revocations.results,
    };
  }

  async function setRole(uid, role, salonId = "main") {
    await db.prepare(`
      UPDATE app_users
      SET primary_role = ?, updated_at = ?
      WHERE firebase_uid = ? AND salon_id = ?
    `).bind(
      role,
      new Date().toISOString(),
      uid,
      salonId
    ).run();

    const user = await db.prepare(`
      SELECT primary_role
      FROM app_users
      WHERE firebase_uid = ? AND salon_id = ?
    `).bind(uid, salonId).first();

    assert.equal(user?.primary_role, role);
  }

  async function expectRejected(
    uid,
    id,
    input,
    expectedStatus,
    expectedError = null,
    salonId = "main",
    extraHeaders = {}
  ) {
    const before = await readState();

    const response = await post(
      uid,
      pathFor(id),
      input,
      salonId,
      extraHeaders
    );

    assert.equal(
      response.status,
      expectedStatus,
      JSON.stringify(response.body)
    );

    if (expectedError) {
      assert.equal(response.body.error, expectedError);
    }

    assert.deepEqual(
      await readState(),
      before,
      "Rejected HTTP requests must not mutate overtime authority"
    );
  }

  // Ordinary employee must not revoke overtime.

  await expectRejected(
    "employee-a-uid",
    requestId,
    body,
    403,
    null,
    "main",
    headers
  );

  // Even elevated administrative permissions must not
  // allow an employee to revoke her own authorization.

  const originalEmployee = await db.prepare(`
    SELECT primary_role
    FROM app_users
    WHERE firebase_uid = 'employee-a-uid'
      AND salon_id = 'main'
  `).first();

  assert.ok(originalEmployee);

  await setRole("owner-uid", "staff");
  await setRole("employee-a-uid", "owner");

  await expectRejected(
    "employee-a-uid",
    requestId,
    body,
    403,
    "core_overtime:self_booking_revocation_forbidden",
    "main",
    headers
  );

  await setRole(
    "employee-a-uid",
    originalEmployee.primary_role
  );

  await setRole("owner-uid", "owner");

  // Missing reasons must be rejected without mutation.

  await expectRejected(
    "owner-uid",
    requestId,
    { reason: "" },
    400,
    "core_overtime:booking_revocation_reason_required"
  );

  // An approved but unexecuted request is not revocable.

  await expectRejected(
    "owner-uid",
    pendingId,
    { reason: "Synthetic pending request test" },
    409,
    "core_overtime:booking_revocation_requires_completed_request"
  );

  // An administrator from a different tenant cannot access
  // the overtime request belonging to main.

  await setRole("foreign-uid", "owner", "other-salon");

  await expectRejected(
    "foreign-uid",
    requestId,
    body,
    404,
    null,
    "other-salon",
    headers
  );

  const before = await readState();

  // Authorized owner can revoke the operational window.

  const first = await post(
    "owner-uid",
    pathFor(requestId),
    body,
    "main",
    headers
  );

  assert.equal(
    first.status,
    200,
    JSON.stringify(first.body)
  );

  assert.equal(first.body.data.idempotent, false);

  assert.equal(
    first.body.data.revocation.request_id,
    requestId
  );

  assert.equal(
    first.body.data.revocation.revoked_by_uid,
    "owner-uid"
  );

  const after = await readState();

  assert.deepEqual(after.requests, before.requests);
  assert.deepEqual(after.overtime, before.overtime);
  assert.equal(after.revocations.length, 1);

  // A repeated request must return the original evidence.

  const replay = await post(
    "owner-uid",
    pathFor(requestId),
    body,
    "main",
    headers
  );

  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.data.idempotent, true);

  assert.deepEqual(
    replay.body.data.revocation,
    first.body.data.revocation
  );

  assert.deepEqual(await readState(), after);

  // Revoking the administrator's permissions must also
  // block replay of a previously successful operation.

  await setRole("owner-uid", "staff");

  await expectRejected(
    "owner-uid",
    requestId,
    body,
    403,
    null,
    "main",
    headers
  );
});

test("ARC-113 HTTP: booking conflict report permissions and tenant scope", async t => {
  const { db, request, get } = await setup(t);

  const now = new Date().toISOString();
  const date = "2099-06-15";

  const path = `/api/core/booking-conflicts?date=${date}`;

  async function seedConflict(salonId, suffix) {
    const clientId = `conflict-http-client-${suffix}`;
    const serviceId = `conflict-http-service-${suffix}`;
    const bookingId = `conflict-http-booking-${suffix}`;

    await db.prepare(`
      INSERT INTO clients (
        id, salon_id, name,
        canonical_client_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).bind(
      clientId, salonId, "Synthetic client",
      clientId, now, now
    ).run();

    await db.prepare(`
      INSERT INTO services (
        id, salon_id, name,
        duration_minutes, price_halalas,
        active, created_at, updated_at
      ) VALUES (?, ?, ?, 30, 5000, 1, ?, ?)
    `).bind(
      serviceId, salonId, "Synthetic service",
      now, now
    ).run();

    await db.prepare(`
      INSERT INTO bookings (
        id, salon_id, client_id,
        staff_id, booking_date,
        start_time, end_time,
        status, source,
        subtotal_halalas, discount_halalas,
        total_halalas, payment_status,
        package_sessions_used,
        created_at, updated_at
      ) VALUES (
        ?, ?, ?, NULL, ?,
        '10:00', '10:30',
        'confirmed', 'test',
        5000, 0, 5000, 'unpaid',
        0, ?, ?
      )
    `).bind(
      bookingId, salonId, clientId,
      date, now, now
    ).run();

    await db.prepare(`
      INSERT INTO booking_items (
        id, booking_id, salon_id,
        service_id, service_name_snapshot,
        staff_id, quantity,
        unit_price_halalas, total_halalas,
        package_covered, duration_minutes,
        created_at, booking_date,
        start_time, end_time
      ) VALUES (
        ?, ?, ?, ?, 'Synthetic service',
        NULL, 1, 5000, 5000, 0, 30,
        ?, ?, '10:00', '10:30'
      )
    `).bind(
      `item-${bookingId}`,
      bookingId,
      salonId,
      serviceId,
      now,
      date
    ).run();

    return bookingId;
  }

  const localBooking = await seedConflict(
    "main", "local"
  );

  const foreignBooking = await seedConflict(
    "other-salon", "foreign"
  );

  async function bookingSnapshot() {
    const snapshot = {};

    for (const table of [
      "bookings",
      "booking_items",
      "booking_slot_locks",
      "booking_availability_revisions",
    ]) {
      const rows = await db.prepare(
        `SELECT * FROM ${table} ORDER BY rowid`
      ).all();

      snapshot[table] = rows.results;
    }

    return snapshot;
  }

  async function setViewPermission(salonId, enabled) {
    if (!enabled) {
      await db.prepare(`
        DELETE FROM role_permissions
         WHERE salon_id = ?
           AND role_key = 'staff'
           AND permission_key = 'bookings.view'
      `).bind(salonId).run();

      return;
    }

    await db.prepare(`
      INSERT OR IGNORE INTO role_permissions (
        salon_id, role_key, permission_key, created_at
      )
      SELECT ?, 'staff', permission_key, ?
        FROM permissions
       WHERE permission_key = 'bookings.view'
    `).bind(salonId, now).run();
  }

  await setViewPermission("main", false);
  await setViewPermission("other-salon", true);

  const before = await bookingSnapshot();

  const owner = await get("owner-uid", path);

  assert.equal(
    owner.status,
    200,
    JSON.stringify(owner.body)
  );

  assert.equal(owner.body.data.scannedCount, 1);
  assert.equal(owner.body.data.conflictCount, 1);

  assert.equal(
    owner.body.data.conflicts[0].bookingId,
    localBooking
  );

  assert.equal(
    owner.body.data.conflicts[0].reason,
    "staff_unassigned"
  );

  console.log("PASS: owner can review local conflicts");

  const denied = await get("employee-a-uid", path);

  assert.equal(
    denied.status,
    403,
    JSON.stringify(denied.body)
  );

  assert.equal(
    JSON.stringify(denied.body).includes(localBooking),
    false
  );

  console.log("PASS: staff without permission denied");

  await setViewPermission("main", true);

  const allowed = await get("employee-a-uid", path);

  assert.equal(
    allowed.status,
    200,
    JSON.stringify(allowed.body)
  );

  assert.equal(
    allowed.body.data.conflicts[0].bookingId,
    localBooking
  );

  console.log("PASS: explicit booking view permission");

  await setViewPermission("main", false);

  const revoked = await get("employee-a-uid", path);

  assert.equal(
    revoked.status,
    403,
    JSON.stringify(revoked.body)
  );

  console.log("PASS: permission removal takes effect");

  const foreign = await request(
    "GET",
    "foreign-uid",
    path,
    undefined,
    {
      CORE_DB: db,
      SALON_ID: "other-salon",
      FIREBASE_PROJECT_ID: "synthetic-project",
      PACKAGES_AUTH_TEST_MODE: "true",
    }
  );

  assert.equal(
    foreign.status,
    200,
    JSON.stringify(foreign.body)
  );

  assert.equal(foreign.body.data.conflictCount, 1);

  assert.equal(
    foreign.body.data.conflicts[0].bookingId,
    foreignBooking
  );

  assert.equal(
    JSON.stringify(foreign.body).includes(localBooking),
    false
  );

  assert.equal(
    JSON.stringify(owner.body).includes(foreignBooking),
    false
  );

  console.log("PASS: authenticated tenant isolation");

  const invalid = await get(
    "owner-uid",
    "/api/core/booking-conflicts?date=2099-02-30"
  );

  assert.equal(invalid.status, 400);

  console.log("PASS: invalid calendar date rejected");

  const unsupported = await request(
    "POST",
    "owner-uid",
    path,
    {},
    undefined,
    {
      "Idempotency-Key": "arc113-conflict-http-method-test",
    }
  );

  assert.ok(
    unsupported.status >= 400 &&
    unsupported.status < 500,
    JSON.stringify(unsupported.body)
  );

  console.log("PASS: unsupported write method rejected");

  assert.deepEqual(
    await bookingSnapshot(),
    before
  );

  console.log("PASS: HTTP review preserves booking records");
  console.log("VERIFIED_BOOKING_CONFLICT_HTTP_CONTRACT");
});

test("ARC-111 HTTP: employee account projection", async t => {
  const { db, get } = await setup(t);

  const path = "/api/core/hr/employees";
  const detail = `${path}/employee-a`;

  async function assertState(expected) {
    const list = await get("owner-uid", path);
    assert.equal(list.status, 200, JSON.stringify(list.body));

    const row = list.body.data.find(
      employee => employee.id === "employee-a"
    );

    assert.ok(row);
    assert.equal(row.account_status, expected);
    assert.equal(row.status, "active");

    const single = await get("owner-uid", detail);

    assert.equal(
      single.status,
      200,
      JSON.stringify(single.body)
    );

    assert.equal(single.body.data.account_status, expected);

    assert.ok(
      !list.body.data.some(
        employee => employee.id === "foreign-employee"
      )
    );
  }

  await assertState("active");

  await db.prepare(`
    UPDATE app_users
       SET status = 'disabled'
     WHERE salon_id = 'main'
       AND id = 'employee-a-uid'
  `).run();

  await assertState("disabled");

  await db.prepare(`
    UPDATE user_employee_links
       SET link_status = 'pending'
     WHERE salon_id = 'main'
       AND employee_id = 'employee-a'
  `).run();

  await assertState("pending");

  await db.prepare(`
    UPDATE user_employee_links
       SET link_status = 'unlinked'
     WHERE salon_id = 'main'
       AND employee_id = 'employee-a'
  `).run();

  await assertState("unlinked");

  console.log("PASS: list and detail account status parity");
  console.log("PASS: employment remains independent");
  console.log("PASS: tenant isolation");
  console.log("VERIFIED_CENTRAL_ACCOUNT_HTTP_AUTHORITY");
});
