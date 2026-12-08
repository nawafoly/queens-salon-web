import assert from 'node:assert/strict';
import test from 'node:test';
import { Miniflare } from 'miniflare';
import {
  getSaLeaveTypePolicy,
  SA_LEAVE_TYPES,
} from '../src/helpers/hr/saLeaveEntitlements.js';
import {
  createLeave,
  decideLeave,
} from './core/repositories/leaves.js';
import { applyCoreTestMigrations } from './test-support/miniflare-core-migrations.mjs';

async function setup(t, name) {
  const mf = new Miniflare({
    workers: [{
      config: {
        name,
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
        env: { CORE_DB: { type: 'd1', id: name } },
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

async function seedEmployment(db, employeeId, leaveBalance = 10) {
  const now = new Date().toISOString();
  await db.prepare(`
    INSERT INTO employee_employment (
      salon_id, employee_id, employment_status, start_date,
      leave_balance, created_at, updated_at
    ) VALUES ('main', ?, 'active', '2025-01-01', ?, ?, ?)
  `).bind(employeeId, leaveBalance, now, now).run();
}

async function createPendingLeave(db, {
  id,
  requestId = `request-${id}`,
  employeeId = 'employee-overlap',
  leaveType = SA_LEAVE_TYPES.annual,
  date = '2099-02-01',
  durationKind = 'full_day',
  partialStartTime = null,
  partialEndTime = null,
  daysCount = 1,
  entitlementMinutes,
}) {
  return createLeave(
    db,
    'main',
    {
      id,
      requestId,
      employeeId,
      status: 'pending',
      leaveType,
      startDate: date,
      endDate: date,
      daysCount,
      durationKind,
      partialStartTime,
      partialEndTime,
      entitlementMinutes,
    },
    {
      uid: 'employee-overlap-uid',
      name: 'Synthetic Employee',
      role: 'employee',
    },
    { registration: { source: 'employee_request' } }
  );
}

async function approve(db, leave, actor = {}) {
  return decideLeave(
    db,
    'main',
    leave.id,
    { status: 'approved', hrNote: 'Synthetic approval' },
    {
      uid: actor.uid || 'hr-overlap-uid',
      name: 'Synthetic HR',
      role: 'hr',
    },
    { skipPayrollReconciliation: true }
  );
}

test('all canonical leave types persist policy in the creation INSERT', async t => {
  const db = await setup(t, 'hr-leave-policy-insert-test');
  await db.prepare(`
    CREATE TRIGGER reject_leave_policy_updates
    BEFORE UPDATE OF
      policy_version, balance_bucket, legal_basis, documentation_status,
      statutory_review_required, deduct_from_balance, affects_payroll,
      entitlement_minutes_requested
    ON employee_leaves
    BEGIN
      SELECT RAISE(ABORT, 'policy_post_update_forbidden');
    END
  `).run();

  const leaveTypes = Object.values(SA_LEAVE_TYPES);
  assert.equal(leaveTypes.length, 17);
  for (let index = 0; index < leaveTypes.length; index += 1) {
    const leaveType = leaveTypes[index];
    const options = {
      registration: { source: 'employee_request' },
    };
    if (leaveType === SA_LEAVE_TYPES.otherHrReview) {
      options.manualPolicy = {
        deductFromBalance: false,
        affectsPayroll: true,
      };
    }
    const leave = await createLeave(
      db,
      'main',
      {
        id: `policy-leave-${index}`,
        requestId: `policy-request-${index}`,
        employeeId: 'policy-employee',
        status: 'pending',
        leaveType,
        startDate: `2099-03-${String(index + 1).padStart(2, '0')}`,
        endDate: `2099-03-${String(index + 1).padStart(2, '0')}`,
        daysCount: 1,
        durationKind: 'full_day',
        entitlementMinutes:
          leaveType === SA_LEAVE_TYPES.overtimeCompTimeUse ? 60 : undefined,
      },
      { uid: 'policy-employee-uid', role: 'employee' },
      options
    );
    const stored = await db.prepare(`
      SELECT registration_source, policy_version, balance_bucket,
             legal_basis, documentation_status, statutory_review_required,
             deduct_from_balance, affects_payroll,
             entitlement_minutes_requested
        FROM employee_leaves
       WHERE salon_id = 'main' AND id = ?
    `).bind(leave.id).first();
    const policy = getSaLeaveTypePolicy(leaveType);

    assert.equal(stored.registration_source, 'employee_request');
    assert.ok(stored.policy_version);
    assert.equal(stored.balance_bucket, policy.entitlementBucket);
    assert.ok(stored.legal_basis);
    assert.equal(
      stored.documentation_status,
      policy.documentationRequired ? 'required' : 'not_required'
    );
    assert.equal(
      Number(stored.statutory_review_required),
      leaveType === SA_LEAVE_TYPES.otherHrReview ? 0 : Number(policy.reviewRequired)
    );
    assert.equal(
      Number(stored.deduct_from_balance),
      leaveType === SA_LEAVE_TYPES.otherHrReview ? 0 : Number(policy.deductAnnualBalance)
    );
    assert.equal(
      Number(stored.affects_payroll),
      leaveType === SA_LEAVE_TYPES.otherHrReview ? 1 : Number(policy.affectsPayroll)
    );
    if (leaveType === SA_LEAVE_TYPES.overtimeCompTimeUse) {
      assert.equal(Number(stored.entitlement_minutes_requested), 60);
    }
  }
});

test('concurrent overlapping approvals are serialized at the D1 boundary', async t => {
  const db = await setup(t, 'hr-leave-overlap-concurrency-test');
  await seedEmployment(db, 'employee-overlap', 10);
  const first = await createPendingLeave(db, { id: 'overlap-first' });
  const second = await createPendingLeave(db, { id: 'overlap-second' });
  const startingBalance = await db.prepare(`
    SELECT leave_balance
      FROM employee_employment
     WHERE salon_id = 'main' AND employee_id = 'employee-overlap'
  `).first();

  const results = await Promise.allSettled([
    db.prepare(`
      UPDATE employee_leaves
         SET status = 'approved'
       WHERE salon_id = 'main' AND id = ?
    `).bind(first.id).run(),
    db.prepare(`
      UPDATE employee_leaves
         SET status = 'approved'
       WHERE salon_id = 'main' AND id = ?
    `).bind(second.id).run(),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);

  const approved = await db.prepare(`
    SELECT COUNT(*) AS count
      FROM employee_leaves
     WHERE salon_id = 'main' AND employee_id = 'employee-overlap'
       AND status = 'approved'
  `).first();
  const balance = await db.prepare(`
    SELECT leave_balance
      FROM employee_employment
     WHERE salon_id = 'main' AND employee_id = 'employee-overlap'
  `).first();
  const ledger = await db.prepare(`
    SELECT COUNT(*) AS count
      FROM employee_leave_balance_ledger
     WHERE salon_id = 'main' AND employee_id = 'employee-overlap'
  `).first();

  assert.equal(Number(approved.count), 1);
  assert.equal(Number(ledger.count), 0);
  assert.equal(
    Number(balance.leave_balance),
    Number(startingBalance.leave_balance)
  );
  assert.match(
    String(results.find(result => result.status === 'rejected').reason),
    /employee_leave_overlap/
  );
});

test('database overlap rejection rolls back the second annual leave debit', async t => {
  const db = await setup(t, 'hr-leave-overlap-financial-rollback-test');
  await seedEmployment(db, 'employee-overlap', 10);
  const first = await createPendingLeave(db, { id: 'rollback-first' });
  const second = await createPendingLeave(db, { id: 'rollback-second' });

  await approve(db, first);
  const afterFirst = await db.prepare(`
    SELECT leave_balance
      FROM employee_employment
     WHERE salon_id = 'main' AND employee_id = 'employee-overlap'
  `).first();
  const firstLedgerCount = await db.prepare(`
    SELECT COUNT(*) AS count
      FROM employee_leave_balance_ledger
     WHERE salon_id = 'main' AND employee_id = 'employee-overlap'
  `).first();

  await assert.rejects(
    () => approve(db, second),
    /employee_leave_overlap/
  );

  const afterRejectedApproval = await db.prepare(`
    SELECT leave_balance
      FROM employee_employment
     WHERE salon_id = 'main' AND employee_id = 'employee-overlap'
  `).first();
  const ledgerCount = await db.prepare(`
    SELECT COUNT(*) AS count
      FROM employee_leave_balance_ledger
     WHERE salon_id = 'main' AND employee_id = 'employee-overlap'
  `).first();
  const secondLeave = await db.prepare(`
    SELECT status
      FROM employee_leaves
     WHERE salon_id = 'main' AND id = 'rollback-second'
  `).first();

  assert.equal(Number(afterRejectedApproval.leave_balance), Number(afterFirst.leave_balance));
  assert.equal(Number(ledgerCount.count), Number(firstLedgerCount.count));
  assert.equal(secondLeave.status, 'pending');
});

test('partial leave intervals allow adjacent approvals and reject actual overlap', async t => {
  const db = await setup(t, 'hr-leave-partial-overlap-boundary-test');
  await seedEmployment(db, 'employee-overlap', 10);
  const date = '2099-04-10';
  const first = await createPendingLeave(db, {
    id: 'partial-first',
    leaveType: SA_LEAVE_TYPES.unpaid,
    date,
    durationKind: 'partial',
    partialStartTime: '09:00',
    partialEndTime: '10:00',
    daysCount: 0.125,
  });
  const adjacent = await createPendingLeave(db, {
    id: 'partial-adjacent',
    leaveType: SA_LEAVE_TYPES.unpaid,
    date,
    durationKind: 'partial',
    partialStartTime: '10:00',
    partialEndTime: '11:00',
    daysCount: 0.125,
  });
  const overlapping = await createPendingLeave(db, {
    id: 'partial-overlapping',
    leaveType: SA_LEAVE_TYPES.unpaid,
    date,
    durationKind: 'partial',
    partialStartTime: '09:30',
    partialEndTime: '10:30',
    daysCount: 0.125,
  });
  await assert.rejects(
    () => createLeave(
      db,
      'main',
      {
        id: 'admin-direct-overlap',
        employeeId: 'employee-overlap',
        status: 'pending',
        leaveType: SA_LEAVE_TYPES.unpaid,
        startDate: date,
        endDate: date,
        daysCount: 1,
        durationKind: 'full_day',
      },
      { uid: 'admin-overlap-uid', role: 'hr' },
      {
        registration: {
          source: 'admin_direct',
          operationId: 'admin-direct-overlap-operation',
        },
      }
    ),
    /admin_direct_leave_overlap/
  );

  await approve(db, first);
  await approve(db, adjacent);
  await assert.rejects(
    () => approve(db, overlapping),
    /employee_leave_overlap/
  );

  const approved = await db.prepare(`
    SELECT COUNT(*) AS count
      FROM employee_leaves
     WHERE salon_id = 'main' AND employee_id = 'employee-overlap'
       AND status = 'approved'
  `).first();
  assert.equal(Number(approved.count), 2);
});
