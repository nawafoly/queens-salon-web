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
    INSERT INTO employee_profiles (
      id, salon_id, name, status, created_at, updated_at
    ) VALUES (?, 'main', ?, 'active', ?, ?)
  `).bind(
    employeeId,
    'Synthetic Recovery Employee',
    now,
    now
  ).run();

  await db.prepare(`
    INSERT INTO employee_employment (
      salon_id,
      employee_id,
      employment_status,
      start_date,
      leave_balance,
      base_salary_halalas,
      housing_allowance_halalas,
      transportation_allowance_halalas,
      other_allowances_halalas,
      expected_work_days,
      expected_work_hours,
      daily_scheduled_hours,
      attendance_payroll_mode,
      attendance_payroll_exemption_reason,
      social_insurance_category,
      social_insurance_effective_from,
      gosi_wage_mode,
      created_at,
      updated_at
    ) VALUES (
      'main', ?, 'active', '2025-01-01',
      10, 3000000, 0, 0, 0,
      30, 240, 8,
      'exempt',
      'Recovery fixture isolates financial execution from attendance calculation',
      'non_saudi', '2026-01-01', 'derived',
      ?, ?
    )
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
      approved_start_time, approved_end_time,
      payroll_month, payout_status, approved_at, created_at, updated_at
    ) VALUES (
      'overtime-existing', 'main', 'recover-overtime',
      'recovery-employee', '2099-04-10', '09:00', '10:00',
      60, 60, '09:00', '10:00', '2099-04', 'approved', ?, ?, ?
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
  assert.equal(Number(payrollByMonth.get('2099-04').overtime_hours), 0, 'Unreconciled overtime must not become payroll hours');
  assert.equal(Number(payrollByMonth.get('2099-04').overtime_value_halalas), 0, 'Unreconciled overtime must not create payroll money');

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


test('request payroll refresh is atomic and rejects stale draft writes', async t => {
  const db = await setup(t);
  await seedEmployment(db);

  await insertRunningRequest(db, {
    id: 'atomic-advance-request',
    requestType: 'salary_advance',
    payload: {
      amountHalalas: 100001,
      repaymentMethod: 'installments',
      installmentCount: 2,
    },
  });

  await seedSalaryAdvance(
    db,
    'atomic-advance-request',
    'recovery-employee',
    'atomic-advance'
  );

  await seedPayrollEntry(db, '2099-01');

  const { refreshExistingPayrollDraftForRequest } =
    await import('./core/repositories/payroll.js');

  const refresh = () => refreshExistingPayrollDraftForRequest(
    db,
    'main',
    'recovery-employee',
    '2099-01',
    { uid: 'atomic-test' }
  );

  const readPayroll = () => db.prepare(`
    SELECT * FROM payroll_entries
    WHERE id = 'payroll-2099-01'
  `).first();

  const readInstallment = () => db.prepare(`
    SELECT * FROM salary_advance_installments
    WHERE id = 'atomic-advance-installment-1'
  `).first();

  const before = await readPayroll();

  await db.prepare(`
    CREATE TRIGGER test_request_payroll_link_failure
    BEFORE UPDATE OF payroll_entry_id
    ON salary_advance_installments
    WHEN NEW.payroll_entry_id IS NOT NULL
    BEGIN
      SELECT RAISE(ABORT, 'injected_request_payroll_link_failure');
    END
  `).run();

  await assert.rejects(refresh);

  assert.deepEqual(
    await readPayroll(),
    before,
    'Payroll must roll back when installment linking fails'
  );

  assert.equal(
    (await readInstallment()).payroll_entry_id,
    null
  );

  await db.prepare(`
    DROP TRIGGER test_request_payroll_link_failure
  `).run();

  await db.prepare(`
    CREATE TRIGGER test_request_payroll_stale_write
    BEFORE UPDATE ON payroll_entries
    WHEN OLD.id = 'payroll-2099-01'
    BEGIN
      SELECT RAISE(IGNORE);
    END
  `).run();

  await assert.rejects(
    refresh,
    /request_draft_conflict/
  );

  assert.deepEqual(await readPayroll(), before);

  assert.equal(
    (await readInstallment()).payroll_entry_id,
    null,
    'A rejected payroll update must not link installments'
  );

  await db.prepare(`
    DROP TRIGGER test_request_payroll_stale_write
  `).run();

  assert.equal(await refresh(), 'payroll-2099-01');

  assert.equal(
    Number((await readPayroll()).advances_halalas),
    50001
  );

  assert.equal(
    (await readInstallment()).payroll_entry_id,
    'payroll-2099-01'
  );
});


test('ARC-113 D1: executed overtime becomes operational booking authority', async t => {
  const db = await setup(t);
  await seedEmployment(db);

  const { executeStatutoryOvertimeRequest } =
    await import('./core/repositories/employee-request-overtime.js');

  const {
    loadBookingOvertimeFacts,
    deriveBookingWorkingRanges,
  } = await import('./core/repositories/booking-staff-policy.js');

  const salonId = 'main';
  const employeeId = 'recovery-employee';
  const date = '2099-06-15';
  const now = new Date().toISOString();

  const actor = {
    uid: 'arc113-admin',
    role: 'hr',
  };

  async function createApprovedOvertime(id, startTime, endTime, minutes) {
    await db.prepare(`
      INSERT INTO employee_requests (
        id, request_number, salon_id, employee_id,
        employee_name_snapshot, request_type, status,
        priority, title, payload_json, execution_status,
        execution_attempts, idempotency_key, version,
        submitted_at, approved_at, created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, 'Synthetic Employee',
        'overtime', 'approved', 'normal',
        'ARC-113 overtime integration', ?,
        'not_started', 0, ?, 3, ?, ?, ?, ?
      )
    `).bind(
      id,
      `REQ-${id}`,
      salonId,
      employeeId,
      JSON.stringify({
        date,
        startTime,
        endTime,
        requestedMinutes: minutes,
        reason: 'ARC-113 integration test',
      }),
      `key-${id}`,
      now,
      now,
      now,
      now
    ).run();
  }

  const base = {
    startTime: '15:00',
    endTime: '20:00',
  };

  const scope = { salonId, employeeId, date };

  async function getFacts() {
    const result = await loadBookingOvertimeFacts(
      db, salonId, [employeeId], date
    );
    return result.get(employeeId) || [];
  }

  await createApprovedOvertime(
    'arc113-full-overtime',
    '20:00',
    '22:00',
    120
  );

  assert.deepEqual(
    deriveBookingWorkingRanges(base, await getFacts(), scope),
    [base],
    'Approval without execution must not extend booking'
  );

  const executed = await executeStatutoryOvertimeRequest(
    db,
    salonId,
    'arc113-full-overtime',
    {
      version: 3,
      approvedMinutes: 120,
      compensationMode: 'cash_overtime',
    },
    actor
  );

  assert.equal(executed.status, 'completed');
  assert.equal(executed.execution_status, 'completed');
  assert.equal(executed.overtimeRecord.financial_status, 'pending_attendance');
  assert.equal(Number(executed.overtimeRecord.actual_worked_minutes), 0);

  const facts = await getFacts();

  assert.equal(facts.length, 1);
  assert.equal(facts[0].record.id, executed.overtimeRecord.id);

  assert.deepEqual(
    deriveBookingWorkingRanges(base, facts, scope),
    [{ startTime: '15:00', endTime: '22:00' }]
  );

  const replay = await executeStatutoryOvertimeRequest(
    db,
    salonId,
    'arc113-full-overtime',
    { version: 3, approvedMinutes: 120 },
    actor
  );

  assert.equal(replay.idempotent, true);
  assert.equal(replay.overtimeRecord.id, executed.overtimeRecord.id);
  assert.equal((await getFacts()).length, 1);

  await createApprovedOvertime(
    'arc113-partial-overtime',
    '12:00',
    '14:00',
    120
  );

  const executePartial = (input = {}) =>
    executeStatutoryOvertimeRequest(
      db,
      salonId,
      'arc113-partial-overtime',
      {
        version: 3,
        approvedMinutes: 60,
        compensationMode: 'cash_overtime',
        ...input,
      },
      actor
    );

  await assert.rejects(
    () => executePartial(),
    /overtime_approved_window_required/
  );

  await assert.rejects(
    () => executePartial({
      approvedStartTime: '11:00',
      approvedEndTime: '12:00',
    }),
    /invalid_overtime_approved_window/
  );

  await assert.rejects(
    () => executePartial({
      approvedStartTime: '12:00',
      approvedEndTime: '14:00',
    }),
    /invalid_overtime_approved_window/
  );

  assert.deepEqual(
    deriveBookingWorkingRanges(base, await getFacts(), scope),
    [{ startTime: '15:00', endTime: '22:00' }],
    'Ambiguous partial approval must not extend booking'
  );

  const partial = await executePartial({
    approvedStartTime: '13:00',
    approvedEndTime: '14:00',
  });

  assert.equal(partial.status, 'completed');
  assert.equal(partial.overtimeRecord.start_time, '12:00');
  assert.equal(partial.overtimeRecord.end_time, '14:00');
  assert.equal(partial.overtimeRecord.approved_start_time, '13:00');
  assert.equal(partial.overtimeRecord.approved_end_time, '14:00');

  assert.deepEqual(
    deriveBookingWorkingRanges(base, await getFacts(), scope),
    [
      { startTime: '13:00', endTime: '14:00' },
      { startTime: '15:00', endTime: '22:00' },
    ]
  );

  const { overtimeRecordAttendanceOverlapMinutes } =
    await import('./core/repositories/overtime-reconciliation.js');

  const attendance = (start, end) => ({
    complete: true,
    intervals: [{
      checkInAt: `${date}T${start}:00+03:00`,
      checkOutAt: `${date}T${end}:00+03:00`,
    }],
  });

  assert.equal(
    overtimeRecordAttendanceOverlapMinutes(
      attendance('12:00', '13:00'),
      partial.overtimeRecord
    ),
    0,
    'Attendance outside approved partial interval is not payable'
  );

  assert.equal(
    overtimeRecordAttendanceOverlapMinutes(
      attendance('13:00', '14:00'),
      partial.overtimeRecord
    ),
    60
  );

  assert.throws(
    () => overtimeRecordAttendanceOverlapMinutes(
      attendance('12:00', '14:00'),
      {
        ...partial.overtimeRecord,
        approved_start_time: null,
        approved_end_time: null,
      }
    ),
    /authorized_window_requires_review/
  );

  // Database-level protection: bypass the repository intentionally
  // using direct SQL against the isolated test database.

  const immutableRecordId = partial.overtimeRecord.id;

  const readImmutableRecord = () => db.prepare(`
    SELECT *
      FROM employee_overtime_records
     WHERE id = ? AND salon_id = ?
  `).bind(immutableRecordId, salonId).first();

  const immutableBefore = await readImmutableRecord();

  for (const assignment of [
    "approved_start_time = '12:00'",
    "approved_end_time = '13:00'",
    "approved_start_time = '12:00', approved_end_time = '13:00'",
    "approved_minutes = 120",
    "requested_minutes = 180",
    "start_time = '11:00'",
    "end_time = '15:00'",
    "date_key = '2099-06-16'",
    "employee_id = 'another-employee'",
    "approved_start_time = NULL, approved_end_time = NULL",
  ]) {
    await assert.rejects(
      () => db.prepare(`
        UPDATE employee_overtime_records
           SET ${assignment}
         WHERE id = ? AND salon_id = ?
      `).bind(immutableRecordId, salonId).run(),
      /overtime_authorization_is_immutable/
    );

    assert.deepEqual(
      await readImmutableRecord(),
      immutableBefore
    );
  }

  const invalidWindows = [
    [null, null],
    ['13:00', null],
    ['12:00', '14:00'],
    ['11:00', '12:00'],
    ['13:00', '14:01'],
    ['25:00', '26:00'],
    ['14:00', '13:00'],
    ['13:00', '13:00'],
  ];

  for (const [index, times] of invalidWindows.entries()) {
    const [approvedStart, approvedEnd] = times;

    await assert.rejects(
      () => db.prepare(`
        INSERT INTO employee_overtime_records (
          id, salon_id, request_id, employee_id, date_key,
          start_time, end_time,
          requested_minutes, approved_minutes,
          approved_start_time, approved_end_time,
          approved_at, created_at, updated_at
        )
        SELECT ?, salon_id, ?, employee_id, date_key,
               start_time, end_time,
               requested_minutes, approved_minutes,
               ?, ?, approved_at, created_at, updated_at
          FROM employee_overtime_records
         WHERE id = ? AND salon_id = ?
      `).bind(
        `arc113-invalid-record-${index}`,
        `arc113-invalid-request-${index}`,
        approvedStart,
        approvedEnd,
        immutableRecordId,
        salonId
      ).run(),
      /invalid_overtime_authorized_window/
    );
  }

  await assert.rejects(
    () => db.prepare(`
      INSERT OR REPLACE INTO employee_overtime_records
      SELECT *
        FROM employee_overtime_records
       WHERE id = ? AND salon_id = ?
    `).bind(immutableRecordId, salonId).run(),
    /overtime_authorization_already_exists/
  );

  // A legitimate financial metadata update remains possible.

  await db.prepare(`
    UPDATE employee_overtime_records
       SET reconciliation_note = 'Synthetic reconciliation note'
     WHERE id = ? AND salon_id = ?
  `).bind(immutableRecordId, salonId).run();

  const metadataUpdated = await readImmutableRecord();

  assert.equal(
    metadataUpdated.reconciliation_note,
    'Synthetic reconciliation note'
  );

  assert.equal(
    metadataUpdated.approved_start_time,
    immutableBefore.approved_start_time
  );

  assert.equal(
    metadataUpdated.approved_end_time,
    immutableBefore.approved_end_time
  );

  await db.prepare(`
    UPDATE employee_overtime_records
       SET reconciliation_note = ?
     WHERE id = ? AND salon_id = ?
  `).bind(
    immutableBefore.reconciliation_note,
    immutableRecordId,
    salonId
  ).run();

  assert.deepEqual(
    await readImmutableRecord(),
    immutableBefore
  );

  const otherSalon = await loadBookingOvertimeFacts(
    db, 'another-salon', [employeeId], date
  );

  assert.equal(otherSalon.size, 0);

  const otherDate = await loadBookingOvertimeFacts(
    db, salonId, [employeeId], '2099-06-16'
  );

  assert.equal(otherDate.size, 0);

  const batchIds = [
    ...Array.from({ length: 81 }, (_, i) => `unrelated-employee-${i}`),
    employeeId,
  ];

  const batch = await loadBookingOvertimeFacts(
    db, salonId, batchIds, date
  );

  assert.equal(batch.size, 1);
  assert.equal(batch.get(employeeId).length, 2);

  const { revokeOvertimeBookingAuthorization } =
    await import('./core/repositories/overtime-booking-revocations.js');

  const readOvertimeRecord = () => db.prepare(`
    SELECT * FROM employee_overtime_records
     WHERE salon_id = ? AND id = ?
  `).bind(salonId, executed.overtimeRecord.id).first();

  const beforeRevocation = await readOvertimeRecord();

  const {
    readBookingAvailabilityRevision,
    bookingAvailabilityGuardStatements,
    isBookingAvailabilityConflict,
  } = await import(
    './core/repositories/booking-availability-revision.js'
  );

  const { dbBatch } = await import('./core/d1.js');

  const revisionBefore =
    await readBookingAvailabilityRevision(db, salonId);

  const otherSalonRevisionBefore =
    await readBookingAvailabilityRevision(db, 'another-salon');

  // A valid availability snapshot must pass.

  await dbBatch(
    db,
    bookingAvailabilityGuardStatements(salonId, revisionBefore)
  );

  await assert.rejects(
    () => revokeOvertimeBookingAuthorization(
      db,
      'another-salon',
      'arc113-full-overtime',
      { reason: 'Cross-tenant attempt' },
      actor
    ),
    /booking_revocation_requires_completed_request/
  );

  await assert.rejects(
    () => revokeOvertimeBookingAuthorization(
      db,
      salonId,
      'arc113-full-overtime',
      { reason: 'Missing administrator' },
      {}
    ),
    /booking_revocation_actor_required/
  );

  await assert.rejects(
    () => revokeOvertimeBookingAuthorization(
      db,
      salonId,
      'arc113-full-overtime',
      { reason: '' },
      actor
    ),
    /booking_revocation_reason_required/
  );

  const revoked = await revokeOvertimeBookingAuthorization(
    db,
    salonId,
    'arc113-full-overtime',
    { reason: 'Operational schedule changed' },
    actor
  );

  assert.equal(revoked.idempotent, false);

  const revisionAfter =
    await readBookingAvailabilityRevision(db, salonId);

  assert.equal(
    revisionAfter,
    revisionBefore + 1,
    'Revocation and revision increment must commit together'
  );

  assert.equal(
    await readBookingAvailabilityRevision(db, 'another-salon'),
    otherSalonRevisionBefore,
    'Revocation must not change another tenant revision'
  );

  // Simulate a booking operation holding a stale availability snapshot.
  // Even a write made before the guard must roll back with the D1 batch.

  const beforeRejectedBatch = await readOvertimeRecord();

  await assert.rejects(
    () => dbBatch(db, [
      {
        sql: `UPDATE employee_overtime_records
                 SET reconciliation_note = ?
               WHERE salon_id = ? AND id = ?`,
        params: [
          'Synthetic write that must roll back',
          salonId,
          executed.overtimeRecord.id,
        ],
      },
      ...bookingAvailabilityGuardStatements(
        salonId,
        revisionBefore
      ),
    ]),
    error => isBookingAvailabilityConflict(error)
  );

  assert.deepEqual(
    await readOvertimeRecord(),
    beforeRejectedBatch,
    'A stale availability guard must roll back the entire D1 batch'
  );

  await dbBatch(
    db,
    bookingAvailabilityGuardStatements(salonId, revisionAfter)
  );

  await dbBatch(
    db,
    bookingAvailabilityGuardStatements(
      'another-salon',
      otherSalonRevisionBefore
    )
  );
  assert.equal(
    revoked.revocation.overtime_record_id,
    executed.overtimeRecord.id
  );

  assert.equal(
    revoked.revocation.revoked_by_uid,
    actor.uid
  );

  assert.deepEqual(
    await readOvertimeRecord(),
    beforeRevocation,
    'Revocation must not mutate financial overtime evidence'
  );

  assert.deepEqual(
    deriveBookingWorkingRanges(base, await getFacts(), scope),
    [
      { startTime: '13:00', endTime: '14:00' },
      { startTime: '15:00', endTime: '20:00' },
    ],
    'Only the revoked overtime window must close'
  );

  const revokedReplay = await revokeOvertimeBookingAuthorization(
    db,
    salonId,
    'arc113-full-overtime',
    { reason: 'Repeated revocation attempt' },
    actor
  );

  assert.equal(revokedReplay.idempotent, true);

  assert.equal(
    await readBookingAvailabilityRevision(db, salonId),
    revisionAfter,
    'Idempotent revocation replay must not increment revision'
  );
  assert.deepEqual(
    revokedReplay.revocation,
    revoked.revocation,
    'Replay must preserve the original audit evidence'
  );

  const executeAfterRevocation = await executeStatutoryOvertimeRequest(
    db,
    salonId,
    'arc113-full-overtime',
    { version: 3, approvedMinutes: 120 },
    actor
  );

  assert.equal(executeAfterRevocation.idempotent, true);

  assert.deepEqual(
    deriveBookingWorkingRanges(base, await getFacts(), scope),
    [
      { startTime: '13:00', endTime: '14:00' },
      { startTime: '15:00', endTime: '20:00' },
    ],
    'Replaying execution must not restore revoked booking authority'
  );

  await assert.rejects(
    () => db.prepare(`
      DELETE FROM employee_overtime_booking_revocations
      WHERE salon_id = ? AND overtime_record_id = ?
    `).bind(salonId, executed.overtimeRecord.id).run(),
    /overtime_booking_revocation_is_immutable/
  );

  const payrollCount = await db.prepare(`
    SELECT COUNT(*) AS count
    FROM payroll_entries
    WHERE salon_id = ? AND employee_id = ?
  `).bind(salonId, employeeId).first();

  assert.equal(
    Number(payrollCount.count),
    0,
    'Overtime execution must not create payroll entries'
  );
});



async function arc113RecallFixture(t) {
  const db = await setup(t);

  await seedEmployment(db);

  const employeeId = 'recovery-employee';
  const leaveId = 'arc113-annual-leave';
  const recallId = 'arc113-recall';

  const now = new Date().toISOString();

  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Riyadh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

  const workflows = await import(
    './core/repositories/leave-rest-workflows.js'
  );

  const { getAnnualLeaveState } = await import(
    './core/repositories/annual-leave.js'
  );

  const { readBookingAvailabilityRevision } = await import(
    './core/repositories/booking-availability-revision.js'
  );

  const actor = {
    uid: 'arc113-hr-admin',
    role: 'hr',
    name: 'Synthetic HR administrator',
  };

  const revision = () =>
    readBookingAvailabilityRevision(db, 'main');

  const state = () =>
    getAnnualLeaveState(db, 'main', employeeId, {
      asOfDate: date,
    });

  const initial = await state();

  assert.equal(initial.reviewRequired, false);
  assert.ok(initial.availableDays >= 1);

  const before = Number(initial.availableDays);
  const after = Math.round((before - 1) * 10000) / 10000;

  // Seed a synthetic previously consumed annual leave day.

  await db.prepare(`
    INSERT INTO employee_leave_balance_ledger (
      id, salon_id, employee_id,
      action_type, days, change_amount,
      balance_before, balance_after,
      operation_date, effective_date,
      source_type, source_id,
      entry_code, policy_version,
      created_by_uid, created_at
    ) VALUES (
      'arc113-original-usage', 'main', ?,
      'deduct', 1, -1, ?, ?, ?, ?,
      'leave_request', ?,
      'LEAVE_USED', 'sa-labor-2025-amended-v1',
      ?, ?
    )
  `).bind(
    employeeId,
    before,
    after,
    date,
    date,
    leaveId,
    actor.uid,
    now
  ).run();

  await db.prepare(`
    INSERT INTO employee_leaves (
      id, salon_id, employee_id,
      status, leave_type, start_date, end_date,
      days_count, duration_kind,
      deduct_from_balance, balance_adjustment_id,
      created_at, updated_at
    ) VALUES (
      ?, 'main', ?, 'approved', 'annual', ?, ?,
      1, 'full_day', 1, 'arc113-original-usage', ?, ?
    )
  `).bind(
    leaveId,
    employeeId,
    date,
    date,
    now,
    now
  ).run();

  await db.prepare(`
    UPDATE employee_employment
       SET leave_balance = ?,
           leave_balance_last_entry_id = 'arc113-original-usage'
     WHERE salon_id = 'main'
       AND employee_id = ?
  `).bind(after, employeeId).run();

  const create = () =>
    workflows.createAnnualLeaveRecall(
      db,
      'main',
      leaveId,
      {
        id: recallId,
        recallDate: date,
        reason: 'Synthetic operational recall test',
      },
      actor
    );

  const cancel = () =>
    workflows.cancelAnnualLeaveRecall(
      db,
      'main',
      leaveId,
      recallId,
      {
        reason: 'Synthetic recall cancellation test',
      },
      actor
    );

  const authorization = () =>
    workflows.resolveAttendanceWorkAuthorization(
      db, 'main', employeeId, date
    );

  async function snapshot() {
    const output = {};

    for (const table of [
      'employee_employment',
      'employee_leaves',
      'employee_leave_recalls',
      'employee_leave_balance_ledger',
      'booking_availability_revisions',
      'employee_comp_time_balances',
      'employee_comp_time_ledger',
      'payroll_entries',
    ]) {
      output[table] = (
        await db.prepare(`
          SELECT * FROM ${table}
          WHERE salon_id = 'main'
          ORDER BY rowid
        `).all()
      ).results;
    }

    return output;
  }

  return {
    db,
    employeeId,
    leaveId,
    recallId,
    date,
    actor,
    workflows,
    revision,
    state,
    create,
    cancel,
    snapshot,
    authorization,
  };
}

test('ARC-113 D1 recall atomicity: lifecycle and exact replay', async t => {
  const f = await arc113RecallFixture(t);

  const initial = await f.state();
  const revision = await f.revision();

  const originalLeave = (
    await f.authorization()
  ).approvedLeave;

  assert.equal(originalLeave.id, f.leaveId);

  const created = await f.create();

  assert.equal(created.idempotent, false);
  assert.equal(created.recall.id, f.recallId);
  assert.equal(created.recall.status, 'active');

  assert.equal(await f.revision(), revision + 1);

  assert.equal(
    (await f.authorization()).approvedLeave,
    null
  );

  assert.ok(
    Math.abs(
      (await f.state()).availableDays -
      initial.availableDays - 1
    ) < 0.0001
  );

  const afterCreate = await f.snapshot();

  assert.equal((await f.create()).idempotent, true);

  assert.deepEqual(
    await f.snapshot(),
    afterCreate
  );

  const cancelled = await f.cancel();

  assert.equal(cancelled.idempotent, false);
  assert.equal(cancelled.recall.status, 'cancelled');

  assert.equal(await f.revision(), revision + 2);

  assert.deepEqual(
    (await f.authorization()).approvedLeave,
    originalLeave
  );

  assert.ok(
    Math.abs(
      (await f.state()).availableDays -
      initial.availableDays
    ) < 0.0001
  );

  const ledger = (
    await f.db.prepare(`
      SELECT source_type, change_amount
        FROM employee_leave_balance_ledger
       WHERE salon_id = 'main'
         AND source_id = ?
       ORDER BY change_amount DESC
    `).bind(f.recallId).all()
  ).results;

  assert.deepEqual(ledger, [
    {
      source_type: 'leave_recall',
      change_amount: 1,
    },
    {
      source_type: 'leave_recall_reversal',
      change_amount: -1,
    },
  ]);

  const afterCancel = await f.snapshot();

  assert.equal((await f.cancel()).idempotent, true);

  assert.deepEqual(
    await f.snapshot(),
    afterCancel
  );

  console.log('VERIFIED_RECALL_BALANCE_AND_REPLAY');
});

for (const operation of ['create', 'cancel']) {
  test(
    'ARC-113 D1 recall atomicity: zero-row rollback/' + operation,
    async t => {
      const f = await arc113RecallFixture(t);

      if (operation === 'cancel') {
        await f.create();
      }

      const expectedCode =
        operation === 'create'
          ? 'core_annual_leave:recall_concurrency_conflict'
          : 'core_annual_leave:recall_cancellation_concurrency_conflict';

      const targets = [
        {
          event: 'UPDATE',
          table: 'employee_employment',
        },
        {
          event: 'INSERT',
          table: 'employee_leave_balance_ledger',
        },
        {
          event: operation === 'create'
            ? 'INSERT'
            : 'UPDATE',
          table: 'employee_leave_recalls',
        },
      ];

      for (const target of targets) {
        const before = await f.snapshot();

        await f.db.prepare(`
          CREATE TRIGGER arc113_test_ignore_mutation
          BEFORE ${target.event} ON ${target.table}
          BEGIN
            SELECT RAISE(IGNORE);
          END
        `).run();

        try {
          await assert.rejects(
            () => f[operation](),
            error =>
              error?.status === 409 &&
              error?.code === expectedCode
          );

          assert.deepEqual(
            await f.snapshot(),
            before,
            'Partial commit: ' + target.table
          );

          console.log(
            'VERIFIED_ZERO_ROW_ROLLBACK:',
            operation,
            target.table
          );
        } finally {
          await f.db.prepare(
            'DROP TRIGGER arc113_test_ignore_mutation'
          ).run();
        }
      }

      // The operation must remain executable after rollback.

      const result = await f[operation]();

      assert.equal(result.idempotent, false);
    }
  );
}

test('ARC-113 D1 recall atomicity: weekly rest assignment lifecycle', async t => {
  const db = await setup(t);

  await seedEmployment(db);

  const employeeId = 'recovery-employee';
  const date = '2099-06-16';
  const now = new Date().toISOString();

  const actor = {
    uid: 'arc113-hr-admin',
    role: 'hr',
  };

  const {
    createWeeklyRestWorkAssignment,
    cancelWeeklyRestWorkAssignment,
    resolveAttendanceWorkAuthorization,
  } = await import(
    './core/repositories/leave-rest-workflows.js'
  );

  const {
    readBookingAvailabilityRevision,
  } = await import(
    './core/repositories/booking-availability-revision.js'
  );

  await db.prepare(`
    INSERT INTO hr_schedule_exceptions (
      id, salon_id, employee_id,
      date_from, date_to,
      exception_type, enabled,
      note, status, created_at, updated_at
    ) VALUES (
      'arc113-rest-exception', 'main', ?,
      ?, ?, 'off', 0,
      '[temp_weekly_off:arc113] Synthetic rest day',
      'approved', ?, ?
    )
  `).bind(
    employeeId,
    date,
    date,
    now,
    now
  ).run();

  const revision = () =>
    readBookingAvailabilityRevision(db, 'main');

  const authorization = () =>
    resolveAttendanceWorkAuthorization(
      db, 'main', employeeId, date
    );

  const data = {
    id: 'arc113-rest-assignment',
    employeeId,
    restDate: date,
    startTime: '15:00',
    endTime: '23:00',
    reason: 'Synthetic weekly rest assignment',
  };

  const before = await revision();

  assert.equal(
    (await authorization()).weeklyRestAssignment,
    null
  );

  const created = await createWeeklyRestWorkAssignment(
    db, 'main', data, actor
  );

  assert.equal(created.idempotent, false);
  assert.equal(created.assignment.status, 'assigned');
  assert.equal(await revision(), before + 1);

  assert.equal(
    (await authorization()).weeklyRestAssignment.id,
    data.id
  );

  const replay = await createWeeklyRestWorkAssignment(
    db, 'main', data, actor
  );

  assert.equal(replay.idempotent, true);
  assert.equal(await revision(), before + 1);

  const cancelled = await cancelWeeklyRestWorkAssignment(
    db,
    'main',
    data.id,
    { reason: 'Synthetic cancellation' },
    actor
  );

  assert.equal(cancelled.idempotent, false);
  assert.equal(cancelled.assignment.status, 'cancelled');
  assert.equal(await revision(), before + 2);

  assert.equal(
    (await authorization()).weeklyRestAssignment,
    null
  );

  const cancelReplay =
    await cancelWeeklyRestWorkAssignment(
      db,
      'main',
      data.id,
      { reason: 'Synthetic cancellation' },
      actor
    );

  assert.equal(cancelReplay.idempotent, true);
  assert.equal(await revision(), before + 2);

  const credits = await db.prepare(`
    SELECT COUNT(*) AS count
      FROM employee_comp_time_ledger
     WHERE salon_id = 'main'
       AND employee_id = ?
       AND entitlement_type = 'weekly_rest_due'
  `).bind(employeeId).first();

  assert.equal(Number(credits.count), 0);

  console.log('VERIFIED_REST_AUTHORIZATION_WITHOUT_PREMATURE_CREDIT');
});

for (const operation of ['create', 'cancel']) {
  test('FINAL recall stale balance protection: ' + operation, async t => {
    const f = await arc113RecallFixture(t);

    if (operation === 'cancel') {
      await f.create();
    }

    const before = Number((await f.state()).availableDays);
    const after = Math.round((before + 1) * 10000) / 10000;
    const now = new Date().toISOString();

    let injected = false;
    let committedSnapshot;

    const racingDb = {
      batch: f.db.batch.bind(f.db),

      prepare(sql) {
        const statement = f.db.prepare(sql);

        if (
          !sql.includes('employee_leave_balance_ledger') ||
          !sql.includes('entry_code IS NOT NULL')
        ) {
          return statement;
        }

        return {
          bind(...params) {
            const bound = statement.bind(...params);

            return {
              async all() {
                const result = await bound.all();

                if (!injected) {
                  injected = true;

                  await f.db.batch([
                    f.db.prepare(`
                      INSERT INTO employee_leave_balance_ledger (
                        id, salon_id, employee_id,
                        action_type, days, change_amount,
                        balance_before, balance_after,
                        operation_date, effective_date,
                        source_type, entry_code,
                        policy_version, created_at
                      ) VALUES (
                        'final-concurrent-adjustment', 'main', ?,
                        'add', 1, 1, ?, ?, ?, ?,
                        'manual_adjustment', 'MANUAL_CORRECTION',
                        'sa-labor-2025-amended-v1', ?
                      )
                    `).bind(
                      f.employeeId, before, after,
                      f.date, f.date, now
                    ),

                    f.db.prepare(`
                      UPDATE employee_employment
                      SET leave_balance = ?,
                          leave_balance_last_entry_id =
                            'final-concurrent-adjustment'
                      WHERE salon_id = 'main'
                        AND employee_id = ?
                    `).bind(after, f.employeeId),
                  ]);

                  committedSnapshot = await f.snapshot();
                }

                return result;
              },
            };
          },
        };
      },
    };

    const action = operation === 'create'
      ? () => f.workflows.createAnnualLeaveRecall(
          racingDb, 'main', f.leaveId,
          {
            id: f.recallId,
            recallDate: f.date,
            reason: 'Synthetic concurrent adjustment test',
          },
          f.actor
        )
      : () => f.workflows.cancelAnnualLeaveRecall(
          racingDb, 'main', f.leaveId, f.recallId,
          { reason: 'Synthetic concurrent cancellation test' },
          f.actor
        );

    const expectedCode = operation === 'create'
      ? 'core_annual_leave:recall_concurrency_conflict'
      : 'core_annual_leave:recall_cancellation_concurrency_conflict';

    await assert.rejects(
      action,
      error => error?.status === 409 &&
        error?.code === expectedCode
    );

    assert.equal(injected, true);
    assert.deepEqual(await f.snapshot(), committedSnapshot);

    const retry = await f[operation]();
    assert.equal(retry.idempotent, false);

    console.log('PASS: concurrent balance preserved:', operation);
  });
}
