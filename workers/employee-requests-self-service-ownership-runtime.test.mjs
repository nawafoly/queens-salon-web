import assert from "node:assert/strict";
import { test } from "node:test";
import { Miniflare } from "miniflare";

import { SA_LEAVE_TYPES } from "../src/helpers/hr/saLeaveEntitlements.js";
import coreWorker from "./core/index.js";
import { applyCoreTestMigrations } from "./test-support/miniflare-core-migrations.mjs";
import { EMPLOYEE_REQUEST_TYPES } from "./core/repositories/employee-requests-legacy.js";
import { resolveEmployeeRequestIdentity } from "./core/repositories/employee-request-ownership.js";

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

  const request = async (method, uid, path, body) => {
    const response = await coreWorker.fetch(
      new Request(`https://core.test${path}`, {
        method,
        headers: {
          Authorization: `Bearer test:${uid}:${uid === "owner-uid" ? "owner" : "staff"}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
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

  const post = (uid, path, body) => request("POST", uid, path, body);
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
    `historical-${id}`,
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
