import assert from 'node:assert/strict';
import test from 'node:test';
import { Miniflare } from 'miniflare';
import {
  createLeave,
} from './core/repositories/leaves.js';
import {
  recoverInterruptedEmployeeRequestExecutions,
} from './core/repositories/employee-requests.js';
import { applyCoreTestMigrations } from './test-support/miniflare-core-migrations.mjs';

async function setup(t) {
  const mf = new Miniflare({
    workers: [{
      config: {
        name: 'hr-request-execution-recovery-test',
        compatibilityDate: '2026-06-24',
        manifest: {
          mainModule: 'script-0.mjs',
          modulesRoot: process.cwd(),
          modules: {
            'script-0.mjs': {
              type: 'esm',
              contents: 'export default { fetch(){ return new Response("ok") } }',
            },
          },
        },
        env: {
          CORE_DB: {
            type: 'd1',
            id: 'hr-request-execution-recovery-test',
          },
        },
        exports: {},
      },
      dev: { rootPath: process.cwd() },
    }],
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('CORE_DB');
  await applyCoreTestMigrations(db);
  return db;
}

async function seedEmployment(db, employeeId = 'recovery-employee') {
  const now = new Date().toISOString();
  await db.prepare(`
    INSERT INTO employee_employment (
      salon_id, employee_id, employment_status, start_date,
      leave_balance, base_salary_halalas, housing_allowance_halalas,
      transportation_allowance_halalas, other_allowances_halalas,
      created_at, updated_at
    ) VALUES ('main', ?, 'active', '2025-01-01', 10, 3000000, 0, 0, 0, ?, ?)
  `).bind(employeeId, now, now).run();
}

async function insertRunningRequest(db, {
  id,
  requestType,
  payload = {},
  executionInput,
  employeeId = 'recovery-employee',
  executionStartedAt = '2000-01-01T00:00:00.000Z',
}) {
  await db.prepare(`
    INSERT INTO employee_requests (
      id, request_number, salon_id, employee_id, employee_uid,
      employee_name_snapshot, request_type, status, priority, title,
      payload_json, execution_status, execution_attempts,
      execution_started_at, idempotency_key, version,
      submitted_at, approved_at, executing_at, created_at, updated_at
    ) VALUES (
      ?, ?, 'main', ?, 'recovery-employee-uid', 'Synthetic Employee',
      ?, 'executing', 'normal', 'Synthetic request', ?, 'running', 1,
      ?, ?, 3, ?, ?, ?, ?, ?
    )
  `).bind(
    id,
    `REQ-${id}`,
    employeeId,
    requestType,
    JSON.stringify(payload),
    executionStartedAt,
    `key-${id}`,
    executionStartedAt,
    executionStartedAt,
    executionStartedAt,
    executionStartedAt,
    executionStartedAt
  ).run();

  const eventPayload = executionInput === undefined
    ? {}
    : { executionInput };
  await db.prepare(`
    INSERT INTO employee_request_events (
      id, salon_id, request_id, request_number, event_type,
      from_status, to_status, actor_uid, actor_name, actor_role,
      payload_json, request_idempotency_key, created_at
    ) VALUES (?, 'main', ?, ?, 'execution_started', 'approved',
              'executing', 'approver-uid', 'Approver', 'hr', ?, ?, ?)
  `).bind(
    `event-${id}`,
    id,
    `REQ-${id}`,
    JSON.stringify(eventPayload),
    `start-${id}`,
    executionStartedAt
  ).run();
}

async function seedSalaryAdvance(db, requestId, employeeId, id) {
  const now = new Date().toISOString();
  await db.prepare(`
    INSERT INTO salary_advances (
      id, salon_id, request_id, employee_id, employee_uid,
      requested_halalas, approved_halalas, repayment_method,
      installment_count, first_deduction_month, remaining_halalas,
      paid_halalas, payment_status, financial_reference,
      approved_by_uid, approved_at, paid_at, created_at, updated_at
    ) VALUES (?, 'main', ?, ?, 'recovery-employee-uid',
              100001, 100001, 'installments', 2, '2099-01',
              100001, 0, 'approved', 'legacy-advance-ref',
              'approver-uid', ?, NULL, ?, ?)
  `).bind(id, requestId, employeeId, now, now, now).run();
  await db.prepare(`
    INSERT INTO salary_advance_installments (
      id, salon_id, advance_id, installment_number, payroll_month,
      amount_halalas, status, created_at, updated_at
    ) VALUES
      (?, 'main', ?, 1, '2099-01', 50001, 'scheduled', ?, ?),
      (?, 'main', ?, 2, '2099-02', 50000, 'scheduled', ?, ?)
  `).bind(
    `${id}-installment-1`, id, now, now,
    `${id}-installment-2`, id, now, now
  ).run();
}

async function seedPayrollEntry(db, payrollMonth, overtimeEnabled = 0) {
  const now = new Date().toISOString();
  await db.prepare(`
    INSERT INTO payroll_entries (
      id, salon_id, employee_id, payroll_month, base_salary_halalas,
      status, overtime_enabled, hourly_rate_halalas,
      overtime_multiplier, created_at, updated_at
    ) VALUES (?, 'main', 'recovery-employee', ?, 3000000,
              'draft', ?, 10000, 1.5, ?, ?)
  `).bind(
    `payroll-${payrollMonth}`,
    payrollMonth,
    overtimeEnabled,
    now,
    now
  ).run();
}

test('recovery resumes leave, advances, and overtime from durable evidence', async t => {
  const db = await setup(t);
  await seedEmployment(db);

  await insertRunningRequest(db, {
    id: 'recover-leave',
    requestType: 'leave',
    payload: {
      leaveType: 'annual',
      startDate: '2099-05-01',
      endDate: '2099-05-01',
      durationKind: 'full_day',
      reason: 'Synthetic leave recovery',
    },
    executionInput: {},
  });
  await createLeave(
    db,
    'main',
    {
      id: 'recover-leave-effect',
      requestId: 'recover-leave',
      employeeId: 'recovery-employee',
      employeeUid: 'recovery-employee-uid',
      status: 'pending',
      leaveType: 'annual',
      startDate: '2099-05-01',
      endDate: '2099-05-01',
      daysCount: 1,
      durationKind: 'full_day',
    },
    { uid: 'recovery-employee-uid', role: 'employee' },
    { registration: { source: 'employee_request' } }
  );

  await insertRunningRequest(db, {
    id: 'recover-advance-existing',
    requestType: 'salary_advance',
    payload: {
      amountHalalas: 100001,
      repaymentMethod: 'installments',
      installmentCount: 2,
    },
  });
  await seedSalaryAdvance(
    db,
    'recover-advance-existing',
    'recovery-employee',
    'advance-existing'
  );

  await insertRunningRequest(db, {
    id: 'recover-advance-new',
    requestType: 'salary_advance',
    payload: {
      amountHalalas: 120000,
      repaymentMethod: 'installments',
      installmentCount: 2,
    },
    executionInput: {
      approvedHalalas: 120000,
      firstDeductionMonth: '2099-03',
      financialReference: 'advance-new-ref',
    },
  });

  await insertRunningRequest(db, {
    id: 'recover-payment',
    requestType: 'exceptional_financial_payment',
  });
  const now = new Date().toISOString();
  await db.prepare(`
    INSERT INTO employee_financial_payments (
      id, salon_id, request_id, request_number, employee_id,
      requested_days, base_salary_halalas, day_rate_halalas,
      amount_halalas, payroll_month, payroll_entry_id,
      financial_reference, payment_status, leave_balance_deducted,
      executed_at, created_at, updated_at
    ) VALUES (
      'payment-existing', 'main', 'recover-payment', 'REQ-recover-payment',
      'recovery-employee', 1, 3000000, 100000, 100000,
      '2099-04', 'payroll-existing', 'payment-ref', 'included', 0,
      ?, ?, ?
    )
  `).bind(now, now, now).run();

  await insertRunningRequest(db, {
    id: 'recover-overtime',
    requestType: 'overtime',
  });
  await db.prepare(`
    INSERT INTO employee_overtime_records (
      id, salon_id, request_id, employee_id, date_key,
      start_time, end_time, requested_minutes, approved_minutes,
      payroll_month, payout_status, approved_at, created_at, updated_at
    ) VALUES (
      'overtime-existing', 'main', 'recover-overtime',
      'recovery-employee', '2099-04-10', '09:00', '10:00',
      60, 60, '2099-04', 'approved', ?, ?, ?
    )
  `).bind(now, now, now).run();
  for (const month of ['2099-01', '2099-02', '2099-03']) {
    await seedPayrollEntry(db, month);
  }
  await seedPayrollEntry(db, '2099-04', 1);

  const recoveryResults = await Promise.all([
    recoverInterruptedEmployeeRequestExecutions(db, 'main'),
    recoverInterruptedEmployeeRequestExecutions(db, 'main'),
  ]);
  assert.equal(
    recoveryResults.reduce((count, result) => count + result.errors, 0),
    0
  );
  assert.equal(
    recoveryResults.reduce((count, result) => count + result.requiresReview, 0),
    1
  );

  for (const id of [
    'recover-leave',
    'recover-advance-existing',
    'recover-advance-new',
    'recover-overtime',
  ]) {
    const request = await db.prepare(`
      SELECT status, execution_status, source_reference_id
        FROM employee_requests
       WHERE salon_id = 'main' AND id = ?
    `).bind(id).first();
    assert.equal(request.status, 'completed', id);
    assert.equal(request.execution_status, 'completed', id);
    assert.ok(request.source_reference_id, id);
  }

  const blockedPayment = await db.prepare(`
    SELECT status, execution_status, execution_error
      FROM employee_requests
     WHERE salon_id = 'main' AND id = 'recover-payment'
  `).first();
  assert.equal(blockedPayment.execution_status, 'failed');
  assert.equal(
    blockedPayment.execution_error,
    'core_employee_request:execution_recovery_requires_review'
  );
  const paymentCount = await db.prepare(`
    SELECT COUNT(*) AS count
      FROM employee_financial_payments
     WHERE salon_id = 'main' AND request_id = 'recover-payment'
  `).first();
  assert.equal(Number(paymentCount.count), 1);

  const leave = await db.prepare(`
    SELECT status, policy_version, legal_basis, deduct_from_balance
      FROM employee_leaves
     WHERE salon_id = 'main' AND request_id = 'recover-leave'
  `).first();
  assert.equal(leave.status, 'approved');
  assert.ok(leave.policy_version);
  assert.equal(Number(leave.deduct_from_balance), 1);

  const balance = await db.prepare(`
    SELECT leave_balance
      FROM employee_employment
     WHERE salon_id = 'main' AND employee_id = 'recovery-employee'
  `).first();
  const leaveLedger = await db.prepare(`
    SELECT COUNT(*) AS count, SUM(change_amount) AS change_amount,
           MAX(balance_after) AS balance_after
      FROM employee_leave_balance_ledger
      WHERE salon_id = 'main' AND source_type = 'leave_request'
       AND source_id = 'recover-leave-effect'
  `).first();
  assert.equal(Number(leaveLedger.count), 1);
  assert.equal(Number(leaveLedger.change_amount), -1);
  assert.equal(Number(balance.leave_balance), Number(leaveLedger.balance_after));

  const advanceCounts = await db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM salary_advances
        WHERE salon_id = 'main' AND request_id = 'recover-advance-existing') AS existing_count,
      (SELECT COUNT(*) FROM salary_advance_installments
        WHERE salon_id = 'main' AND advance_id = 'advance-existing') AS existing_installments,
      (SELECT COUNT(*) FROM salary_advances
        WHERE salon_id = 'main' AND request_id = 'recover-advance-new') AS new_count,
      (SELECT COUNT(*) FROM salary_advance_installments sai
        JOIN salary_advances sa ON sa.id = sai.advance_id
        WHERE sa.salon_id = 'main' AND sa.request_id = 'recover-advance-new') AS new_installments
  `).first();
  assert.equal(Number(advanceCounts.existing_count), 1);
  assert.equal(Number(advanceCounts.existing_installments), 2);
  assert.equal(Number(advanceCounts.new_count), 1);
  assert.equal(Number(advanceCounts.new_installments), 2);

  const payrollAmounts = await db.prepare(`
    SELECT payroll_month, advances_halalas, overtime_hours,
           overtime_value_halalas
      FROM payroll_entries
     WHERE salon_id = 'main' AND employee_id = 'recovery-employee'
     ORDER BY payroll_month
  `).all();
  const payrollByMonth = new Map(
    payrollAmounts.results.map(row => [row.payroll_month, row])
  );
  assert.equal(Number(payrollByMonth.get('2099-01').advances_halalas), 50001);
  assert.equal(Number(payrollByMonth.get('2099-02').advances_halalas), 50000);
  assert.equal(Number(payrollByMonth.get('2099-03').advances_halalas), 60000);
  assert.equal(Number(payrollByMonth.get('2099-04').advances_halalas), 60000);
  assert.equal(Number(payrollByMonth.get('2099-04').overtime_hours), 1);
  assert.equal(Number(payrollByMonth.get('2099-04').overtime_value_halalas), 15000);

  const completionEvents = await db.prepare(`
    SELECT COUNT(*) AS count
      FROM employee_request_events
     WHERE salon_id = 'main'
       AND request_id IN (
         'recover-leave', 'recover-advance-existing', 'recover-advance-new',
         'recover-overtime'
       )
       AND event_type = 'execution_completed'
  `).first();
  assert.equal(Number(completionEvents.count), 4);
  const completionNotifications = await db.prepare(`
    SELECT COUNT(*) AS count
      FROM notification_records
     WHERE salon_id = 'main'
       AND related_id IN (
         'recover-leave', 'recover-advance-existing', 'recover-advance-new',
         'recover-overtime'
       )
       AND notification_type = 'employee_request'
  `).first();
  assert.equal(Number(completionNotifications.count), 4);
});

test('ambiguous historical execution is marked for review without retrying an effect', async t => {
  const db = await setup(t);
  await seedEmployment(db);
  await insertRunningRequest(db, {
    id: 'recover-ambiguous-advance',
    requestType: 'salary_advance',
    payload: {
      amountHalalas: 100000,
      repaymentMethod: 'single',
      installmentCount: 1,
    },
  });
  await insertRunningRequest(db, {
    id: 'recover-recent-advance',
    requestType: 'salary_advance',
    payload: {
      amountHalalas: 100000,
      repaymentMethod: 'single',
      installmentCount: 1,
    },
    executionInput: {
      approvedHalalas: 100000,
      firstDeductionMonth: '2099-01',
      financialReference: 'recent-advance-ref',
    },
    executionStartedAt: new Date().toISOString(),
  });

  const result = await recoverInterruptedEmployeeRequestExecutions(db, 'main');
  assert.deepEqual(result, { recovered: 0, requiresReview: 1, errors: 0 });

  const request = await db.prepare(`
    SELECT status, execution_status, execution_error
      FROM employee_requests
     WHERE salon_id = 'main' AND id = 'recover-ambiguous-advance'
  `).first();
  assert.equal(request.status, 'executing');
  assert.equal(request.execution_status, 'failed');
  assert.equal(
    request.execution_error,
    'core_employee_request:execution_recovery_requires_review'
  );
  const advanceCount = await db.prepare(`
    SELECT COUNT(*) AS count
      FROM salary_advances
     WHERE salon_id = 'main' AND request_id = 'recover-ambiguous-advance'
  `).first();
  const reviewEvents = await db.prepare(`
    SELECT COUNT(*) AS count
      FROM employee_request_events
     WHERE salon_id = 'main' AND request_id = 'recover-ambiguous-advance'
       AND event_type = 'execution_recovery_review'
  `).first();
  assert.equal(Number(advanceCount.count), 0);
  assert.equal(Number(reviewEvents.count), 1);
  const recentRequest = await db.prepare(`
    SELECT execution_status
      FROM employee_requests
     WHERE salon_id = 'main' AND id = 'recover-recent-advance'
  `).first();
  assert.equal(recentRequest.execution_status, 'running');
});
