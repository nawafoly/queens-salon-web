import assert from "node:assert/strict";
import { test } from "node:test";
import { Miniflare } from "miniflare";

import {
  applyCoreTestMigrations,
} from "./test-support/miniflare-core-migrations.mjs";

import {
  createEmployeeRequest,
  transitionEmployeeRequest,
} from "./core/repositories/employee-requests.js";

import {
  requireFinalLeaveAuthority,
} from "./core/repositories/approval-authorities.js";

test("real D1 weekly-rest leave request approval and execution", async t => {
  const mf = new Miniflare({
    workers: [{
      config: {
        name: "hr-leave-request-d1-test",
        compatibilityDate: "2026-06-24",
        manifest: {
          mainModule: "script-0.mjs",
          modulesRoot: process.cwd(),
          modules: {
            "script-0.mjs": {
              type: "esm",
              contents:
                'export default { fetch() { return new Response("ok"); } }',
            },
          },
        },
        env: {
          CORE_DB: {
            type: "d1",
            id: "hr-leave-request-d1-test",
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

  const salon = "main";
  const now = new Date().toISOString();

  const owner = {
    userId: "leave-final-owner",
    uid: "leave-final-owner-uid",
    email: "owner@example.test",
    name: "Final Approver",
    role: "owner",
    employeeId: "owner-employee",
  };

  const employee = {
    uid: "employee-1-uid",
    employeeId: "employee-1",
    email: "employee@example.test",
    name: "Test Employee",
    role: "employee",
  };

  for (const [id, uid, email] of [
    [owner.userId, owner.uid, owner.email],
    ["another-owner", "another-owner-uid", "another@example.test"],
  ]) {
    await db.prepare(`
      INSERT INTO app_users (
        id, firebase_uid, salon_id,
        email, display_name, primary_role,
        status, email_verified,
        created_at, updated_at
      )
      VALUES (
        ?, ?, 'main', ?, 'Test Owner',
        'owner', 'active', 1, ?, ?
      )
    `).bind(id, uid, email, now, now).run();
  }

  await db.prepare(`
    INSERT INTO approval_authorities (
      salon_id, authority_key,
      approver_user_id, assigned_by_user_id,
      assigned_at, updated_at
    )
    VALUES (
      'main', 'hr.leave.final',
      ?, 'another-owner', ?, ?
    )
  `).bind(owner.userId, now, now).run();

  for (const [id, uid] of [
    [employee.employeeId, employee.uid],
    [owner.employeeId, owner.uid],
  ]) {
    await db.prepare(`
      INSERT INTO employee_profiles (
        id, salon_id, name, firebase_uid,
        status, created_at, updated_at
      )
      VALUES (
        ?, 'main', ?, ?, 'active', ?, ?
      )
    `).bind(id, id, uid, now, now).run();

    await db.prepare(`
      INSERT INTO employee_employment (
        salon_id, employee_id,
        employment_status, start_date,
        leave_balance, created_at, updated_at
      )
      VALUES (
        'main', ?, 'active', '2025-01-01',
        10, ?, ?
      )
    `).bind(id, now, now).run();
  }

  await db.prepare(`
    INSERT INTO employee_comp_time_balances (
      salon_id, employee_id, entitlement_type,
      balance_minutes, last_entry_id,
      version, updated_at
    )
    VALUES (
      'main', 'employee-1', 'weekly_rest_due',
      1440, NULL, 0, ?
    )
  `).bind(now).run();

  const getBalance = async () => {
    const row = await db.prepare(`
      SELECT balance_minutes
      FROM employee_comp_time_balances
      WHERE salon_id = 'main'
        AND employee_id = 'employee-1'
        AND entitlement_type = 'weekly_rest_due'
    `).first();

    return Number(row.balance_minutes);
  };

  const getAnnualBalance = async () => {
    const row = await db.prepare(`
      SELECT leave_balance
      FROM employee_employment
      WHERE salon_id = 'main'
        AND employee_id = 'employee-1'
    `).first();

    return Number(row.leave_balance);
  };

  assert.equal(await getBalance(), 1440);
  assert.equal(await getAnnualBalance(), 10);

  const date = new Date(Date.now() + 45 * 86400000)
    .toISOString()
    .slice(0, 10);

  const request = await createEmployeeRequest(
    db,
    salon,
    {
      requestType: "leave",
      employeeId: employee.employeeId,
      idempotencyKey: "hr-d1-weekly-rest-request",
      payload: {
        leaveType: "weekly_rest_substitute_use",
        startDate: date,
        endDate: date,
        durationKind: "full_day",
        entitlementMinutes: 1440,
        reason: "Synthetic weekly-rest leave",
      },
    },
    employee,
    { employeeSelfService: true }
  );

  assert.equal(request.status, "submitted");

  assert.equal(
    request.payload.entitlementMinutes,
    1440
  );

  assert.equal(await getBalance(), 1440);

  console.log("PASS: real request stored without premature debit");

  await assert.rejects(
    () => requireFinalLeaveAuthority(
      db,
      salon,
      {
        ...owner,
        userId: "another-owner",
        uid: "another-owner-uid",
        employeeId: "",
      },
      employee.employeeId
    ),
    /final_approver_required/
  );

  await requireFinalLeaveAuthority(
    db,
    salon,
    owner,
    employee.employeeId
  );

  const received = await transitionEmployeeRequest(
    db,
    salon,
    request.id,
    "receive",
    { version: request.version },
    owner
  );

  assert.equal(received.status, "received");

  const reviewed = await transitionEmployeeRequest(
    db,
    salon,
    request.id,
    "start-review",
    { version: received.version },
    owner
  );

  assert.equal(reviewed.status, "under_review");
  assert.equal(await getBalance(), 1440);

  const approve = () => transitionEmployeeRequest(
    db,
    salon,
    request.id,
    "approve",
    {
      version: reviewed.version,
      idempotencyKey: "hr-d1-weekly-rest-approval",
    },
    owner,
    {
      autoExecuteApprovedLeave: true,
      manualLeavePolicyAuthorized: true,
    }
  );

  let completed;

  try {
    completed = await approve();
  } catch (error) {
    const state = await db.prepare(`
      SELECT status, execution_status,
             execution_error, version,
             source_reference_id
      FROM employee_requests
      WHERE salon_id = 'main' AND id = ?
    `).bind(request.id).first();

    console.log(
      "FAILED_REQUEST_STATE:",
      JSON.stringify(state)
    );

    throw error;
  }

  assert.equal(completed.status, "completed");
  assert.equal(completed.execution_status, "completed");

  assert.ok(completed.source_reference_id);

  const operationalLeaves = await db.prepare(`
    SELECT *
    FROM employee_leaves
    WHERE salon_id = 'main'
      AND request_id = ?
  `).bind(request.id).all();

  assert.equal(operationalLeaves.results.length, 1);

  const leave = operationalLeaves.results[0];

  assert.equal(leave.id, completed.source_reference_id);
  assert.equal(leave.status, "approved");
  assert.equal(leave.employee_id, employee.employeeId);
  assert.equal(leave.start_date, date);
  assert.equal(leave.end_date, date);

  assert.equal(
    Number(leave.entitlement_minutes_applied),
    1440
  );

  assert.ok(leave.entitlement_ledger_entry_id);

  assert.equal(await getBalance(), 0);
  assert.equal(await getAnnualBalance(), 10);

  const ledgerCount = async () => {
    const row = await db.prepare(`
      SELECT COUNT(*) AS count
      FROM employee_comp_time_ledger
      WHERE salon_id = 'main'
        AND employee_id = 'employee-1'
        AND entitlement_type = 'weekly_rest_due'
        AND entry_kind = 'debit'
        AND source_type = 'leave_request'
        AND source_id = ?
    `).bind(leave.id).first();

    return Number(row.count);
  };

  assert.equal(await ledgerCount(), 1);

  console.log("PASS: automatic approval and operational leave");
  console.log("PASS: exactly one 1440-minute debit");
  console.log("PASS: annual leave balance isolated");

  const replay = await Promise.allSettled([
    approve(),
    approve(),
    approve(),
  ]);

  assert.equal(replay.length, 3);
  assert.equal(await getBalance(), 0);
  assert.equal(await ledgerCount(), 1);

  const finalLeaves = await db.prepare(`
    SELECT COUNT(*) AS count
    FROM employee_leaves
    WHERE salon_id = 'main'
      AND request_id = ?
  `).bind(request.id).first();

  assert.equal(Number(finalLeaves.count), 1);

  const finalRequest = await db.prepare(`
    SELECT *
    FROM employee_requests
    WHERE salon_id = 'main' AND id = ?
  `).bind(request.id).first();

  assert.equal(finalRequest.status, "completed");
  assert.equal(finalRequest.execution_status, "completed");
  assert.equal(Number(finalRequest.execution_attempts), 1);

  const events = await db.prepare(`
    SELECT event_type, from_status, to_status
    FROM employee_request_events
    WHERE salon_id = 'main'
      AND request_id = ?
  `).bind(request.id).all();

  for (const eventType of [
    "submitted",
    "receive",
    "start_review",
    "approve",
    "execution_started",
    "execution_completed",
  ]) {
    assert.equal(
      events.results.filter(
        event => event.event_type === eventType
      ).length,
      1,
      "Unexpected event count: " + eventType
    );
  }

  console.log("PASS: repeated approval cannot duplicate debit");
  console.log("PASS: complete request audit lifecycle");

  console.log("HR_REAL_D1_LEAVE_LIFECYCLE_VERIFIED");
});

test("concurrent D1 leave approvals cannot duplicate operational effects", async t => {
  const mf = new Miniflare({
    workers: [{
      config: {
        name: "hr-leave-request-d1-test",
        compatibilityDate: "2026-06-24",
        manifest: {
          mainModule: "script-0.mjs",
          modulesRoot: process.cwd(),
          modules: {
            "script-0.mjs": {
              type: "esm",
              contents:
                'export default { fetch() { return new Response("ok"); } }',
            },
          },
        },
        env: {
          CORE_DB: {
            type: "d1",
            id: "hr-leave-request-d1-test",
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

  const salon = "main";
  const now = new Date().toISOString();

  const owner = {
    userId: "leave-final-owner",
    uid: "leave-final-owner-uid",
    email: "owner@example.test",
    name: "Final Approver",
    role: "owner",
    employeeId: "owner-employee",
  };

  const employee = {
    uid: "employee-1-uid",
    employeeId: "employee-1",
    email: "employee@example.test",
    name: "Test Employee",
    role: "employee",
  };

  for (const [id, uid, email] of [
    [owner.userId, owner.uid, owner.email],
    ["another-owner", "another-owner-uid", "another@example.test"],
  ]) {
    await db.prepare(`
      INSERT INTO app_users (
        id, firebase_uid, salon_id,
        email, display_name, primary_role,
        status, email_verified,
        created_at, updated_at
      )
      VALUES (
        ?, ?, 'main', ?, 'Test Owner',
        'owner', 'active', 1, ?, ?
      )
    `).bind(id, uid, email, now, now).run();
  }

  await db.prepare(`
    INSERT INTO approval_authorities (
      salon_id, authority_key,
      approver_user_id, assigned_by_user_id,
      assigned_at, updated_at
    )
    VALUES (
      'main', 'hr.leave.final',
      ?, 'another-owner', ?, ?
    )
  `).bind(owner.userId, now, now).run();

  for (const [id, uid] of [
    [employee.employeeId, employee.uid],
    [owner.employeeId, owner.uid],
  ]) {
    await db.prepare(`
      INSERT INTO employee_profiles (
        id, salon_id, name, firebase_uid,
        status, created_at, updated_at
      )
      VALUES (
        ?, 'main', ?, ?, 'active', ?, ?
      )
    `).bind(id, id, uid, now, now).run();

    await db.prepare(`
      INSERT INTO employee_employment (
        salon_id, employee_id,
        employment_status, start_date,
        leave_balance, created_at, updated_at
      )
      VALUES (
        'main', ?, 'active', '2025-01-01',
        10, ?, ?
      )
    `).bind(id, now, now).run();
  }

  await db.prepare(`
    INSERT INTO employee_comp_time_balances (
      salon_id, employee_id, entitlement_type,
      balance_minutes, last_entry_id,
      version, updated_at
    )
    VALUES (
      'main', 'employee-1', 'weekly_rest_due',
      1440, NULL, 0, ?
    )
  `).bind(now).run();

  const getBalance = async () => {
    const row = await db.prepare(`
      SELECT balance_minutes
      FROM employee_comp_time_balances
      WHERE salon_id = 'main'
        AND employee_id = 'employee-1'
        AND entitlement_type = 'weekly_rest_due'
    `).first();

    return Number(row.balance_minutes);
  };

  const getAnnualBalance = async () => {
    const row = await db.prepare(`
      SELECT leave_balance
      FROM employee_employment
      WHERE salon_id = 'main'
        AND employee_id = 'employee-1'
    `).first();

    return Number(row.leave_balance);
  };

  assert.equal(await getBalance(), 1440);
  assert.equal(await getAnnualBalance(), 10);

  const date = new Date(Date.now() + 45 * 86400000)
    .toISOString()
    .slice(0, 10);

  const request = await createEmployeeRequest(
    db,
    salon,
    {
      requestType: "leave",
      employeeId: employee.employeeId,
      idempotencyKey: "hr-d1-weekly-rest-request",
      payload: {
        leaveType: "weekly_rest_substitute_use",
        startDate: date,
        endDate: date,
        durationKind: "full_day",
        entitlementMinutes: 1440,
        reason: "Synthetic weekly-rest leave",
      },
    },
    employee,
    { employeeSelfService: true }
  );

  assert.equal(request.status, "submitted");

  assert.equal(
    request.payload.entitlementMinutes,
    1440
  );

  assert.equal(await getBalance(), 1440);

  console.log("PASS: real request stored without premature debit");

  await assert.rejects(
    () => requireFinalLeaveAuthority(
      db,
      salon,
      {
        ...owner,
        userId: "another-owner",
        uid: "another-owner-uid",
        employeeId: "",
      },
      employee.employeeId
    ),
    /final_approver_required/
  );

  await requireFinalLeaveAuthority(
    db,
    salon,
    owner,
    employee.employeeId
  );

  const received = await transitionEmployeeRequest(
    db,
    salon,
    request.id,
    "receive",
    { version: request.version },
    owner
  );

  assert.equal(received.status, "received");

  const reviewed = await transitionEmployeeRequest(
    db,
    salon,
    request.id,
    "start-review",
    { version: received.version },
    owner
  );

  assert.equal(reviewed.status, "under_review");
  assert.equal(await getBalance(), 1440);

  const approve = () => transitionEmployeeRequest(
    db,
    salon,
    request.id,
    "approve",
    {
      version: reviewed.version,
      idempotencyKey: "hr-d1-weekly-rest-approval",
    },
    owner,
    {
      autoExecuteApprovedLeave: true,
      manualLeavePolicyAuthorized: true,
    }
  );

  let completed;

  try {
    const competing = await Promise.allSettled(
      Array.from({ length: 10 }, () => approve())
    );

    const fulfilled = competing.filter(
      item => item.status === "fulfilled"
    );

    const rejected = competing.filter(
      item => item.status === "rejected"
    );

    console.log("CONCURRENT_APPROVAL_RESULTS:", JSON.stringify({
      fulfilled: fulfilled.length,
      rejected: rejected.map(item => ({
        code: item.reason?.code,
        message: item.reason?.message,
      })),
    }));

    assert.ok(fulfilled.length >= 1);

    for (const item of rejected) {
      assert.match(
        String(item.reason?.code || item.reason?.message),
        /version_conflict|invalid_transition|execute_requires_approval|invalid_status|leave_auto_execution_state_conflict/
      );
    }

    const winner = fulfilled.find(
      item => item.value?.status === "completed"
    );

    assert.ok(winner, "No completed approval");
    completed = winner.value;
  } catch (error) {
    const state = await db.prepare(`
      SELECT status, execution_status,
             execution_error, version,
             source_reference_id
      FROM employee_requests
      WHERE salon_id = 'main' AND id = ?
    `).bind(request.id).first();

    console.log(
      "FAILED_REQUEST_STATE:",
      JSON.stringify(state)
    );

    throw error;
  }

  assert.equal(completed.status, "completed");
  assert.equal(completed.execution_status, "completed");

  assert.ok(completed.source_reference_id);

  const operationalLeaves = await db.prepare(`
    SELECT *
    FROM employee_leaves
    WHERE salon_id = 'main'
      AND request_id = ?
  `).bind(request.id).all();

  assert.equal(operationalLeaves.results.length, 1);

  const leave = operationalLeaves.results[0];

  assert.equal(leave.id, completed.source_reference_id);
  assert.equal(leave.status, "approved");
  assert.equal(leave.employee_id, employee.employeeId);
  assert.equal(leave.start_date, date);
  assert.equal(leave.end_date, date);

  assert.equal(
    Number(leave.entitlement_minutes_applied),
    1440
  );

  assert.ok(leave.entitlement_ledger_entry_id);

  assert.equal(await getBalance(), 0);
  assert.equal(await getAnnualBalance(), 10);

  const ledgerCount = async () => {
    const row = await db.prepare(`
      SELECT COUNT(*) AS count
      FROM employee_comp_time_ledger
      WHERE salon_id = 'main'
        AND employee_id = 'employee-1'
        AND entitlement_type = 'weekly_rest_due'
        AND entry_kind = 'debit'
        AND source_type = 'leave_request'
        AND source_id = ?
    `).bind(leave.id).first();

    return Number(row.count);
  };

  assert.equal(await ledgerCount(), 1);

  console.log("PASS: automatic approval and operational leave");
  console.log("PASS: exactly one 1440-minute debit");
  console.log("PASS: annual leave balance isolated");

  const replay = await Promise.allSettled([
    approve(),
    approve(),
    approve(),
  ]);

  assert.equal(replay.length, 3);
  assert.equal(await getBalance(), 0);
  assert.equal(await ledgerCount(), 1);

  const finalLeaves = await db.prepare(`
    SELECT COUNT(*) AS count
    FROM employee_leaves
    WHERE salon_id = 'main'
      AND request_id = ?
  `).bind(request.id).first();

  assert.equal(Number(finalLeaves.count), 1);

  const finalRequest = await db.prepare(`
    SELECT *
    FROM employee_requests
    WHERE salon_id = 'main' AND id = ?
  `).bind(request.id).first();

  assert.equal(finalRequest.status, "completed");
  assert.equal(finalRequest.execution_status, "completed");
  assert.equal(Number(finalRequest.execution_attempts), 1);

  const events = await db.prepare(`
    SELECT event_type, from_status, to_status
    FROM employee_request_events
    WHERE salon_id = 'main'
      AND request_id = ?
  `).bind(request.id).all();

  for (const eventType of [
    "submitted",
    "receive",
    "start_review",
    "approve",
    "execution_started",
    "execution_completed",
  ]) {
    assert.equal(
      events.results.filter(
        event => event.event_type === eventType
      ).length,
      1,
      "Unexpected event count: " + eventType
    );
  }

  console.log("PASS: repeated approval cannot duplicate debit");
  console.log("PASS: complete request audit lifecycle");

  console.log("HR_CONCURRENT_LEAVE_APPROVAL_VERIFIED");
});