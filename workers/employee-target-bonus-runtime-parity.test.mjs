import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

import {
  prepareTargetBonusToPayrollData,
  applyTargetBonusToPayrollData,
} from './core/repositories/employee-targets.js';

const SALON = 'runtime-test-salon';
const EMPLOYEE = 'runtime-test-employee';
const PERIOD = 'runtime-test-period';
const NOW = '2026-08-01T00:00:00.000Z';

function createFixture() {
  const sqlite = new DatabaseSync(':memory:');

  sqlite.exec(`
    CREATE TABLE permissions (
      permission_key TEXT PRIMARY KEY,
      group_key TEXT,
      label TEXT,
      description TEXT,
      sensitive INTEGER,
      created_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE role_permissions (
      salon_id TEXT,
      role_key TEXT,
      permission_key TEXT,
      created_at TEXT,
      UNIQUE(salon_id, role_key, permission_key)
    );

    CREATE TABLE payroll_periods (
      id TEXT PRIMARY KEY,
      salon_id TEXT,
      payroll_month TEXT,
      month_start TEXT,
      month_end TEXT
    );

    CREATE TABLE employee_profiles (
      id TEXT PRIMARY KEY,
      salon_id TEXT,
      firebase_uid TEXT,
      name TEXT,
      email TEXT,
      phone_normalized TEXT,
      avatar_file_id TEXT,
      status TEXT
    );

    CREATE TABLE staff (
      id TEXT PRIMARY KEY,
      salon_id TEXT,
      firebase_uid TEXT,
      name TEXT,
      phone_normalized TEXT,
      active INTEGER,
      employment_status TEXT
    );

    CREATE TABLE app_users (
      id TEXT PRIMARY KEY,
      salon_id TEXT,
      firebase_uid TEXT,
      display_name TEXT,
      email TEXT,
      primary_role TEXT,
      status TEXT
    );

    CREATE TABLE user_employee_links (
      salon_id TEXT,
      user_id TEXT,
      employee_id TEXT,
      link_status TEXT
    );

    CREATE TABLE bookings (
      id TEXT PRIMARY KEY,
      salon_id TEXT,
      status TEXT,
      booking_date TEXT,
      start_time TEXT,
      discount_halalas INTEGER DEFAULT 0,
      total_halalas INTEGER DEFAULT 0,
      staff_id TEXT,
      deleted_at TEXT
    );

    CREATE TABLE booking_items (
      id TEXT PRIMARY KEY,
      salon_id TEXT,
      booking_id TEXT,
      service_id TEXT,
      service_name_snapshot TEXT,
      staff_id TEXT,
      client_package_id TEXT,
      package_reservation_id TEXT,
      package_covered INTEGER DEFAULT 0,
      total_halalas INTEGER DEFAULT 0,
      discount_halalas INTEGER DEFAULT 0,
      final_total_halalas INTEGER DEFAULT 0,
      booking_date TEXT,
      start_time TEXT,
      created_at TEXT
    );

    CREATE TABLE invoices (
      id TEXT PRIMARY KEY,
      salon_id TEXT,
      booking_id TEXT,
      total_halalas INTEGER,
      paid_halalas INTEGER,
      discount_halalas INTEGER DEFAULT 0
    );

    CREATE TABLE services (
      id TEXT PRIMARY KEY,
      salon_id TEXT,
      category_id TEXT
    );

    CREATE TABLE refunds (
      id TEXT PRIMARY KEY,
      salon_id TEXT,
      booking_id TEXT,
      status TEXT,
      refunded_at TEXT,
      created_at TEXT
    );
  `);

  sqlite.exec(readFileSync(
    new URL(
      '../migrations/core/0021_employee_target_bonus.sql',
      import.meta.url
    ),
    'utf8'
  ));

  sqlite.prepare(`
    INSERT INTO payroll_periods
    VALUES (?, ?, '2026-08', '2026-08-01', '2026-08-31')
  `).run(PERIOD, SALON);

  sqlite.prepare(`
    INSERT INTO employee_profiles
      (id, salon_id, name, status)
    VALUES (?, ?, 'Runtime Employee', 'active')
  `).run(EMPLOYEE, SALON);

  const stats = {
    reads: 0,
    writes: 0,
    batches: 0,
  };

  function wrap(sql, params = []) {
    const statement = sqlite.prepare(sql);

    return {
      bind(...values) {
        return wrap(sql, values);
      },

      async first(column) {
        stats.reads++;
        const row = statement.get(...params) ?? null;

        return column && row
          ? row[column]
          : row;
      },

      async all() {
        stats.reads++;

        return {
          success: true,
          results: statement.all(...params),
        };
      },

      async run() {
        stats.writes++;

        const result = statement.run(...params);

        return {
          success: true,
          meta: {
            changes: Number(result.changes),
            last_row_id: Number(result.lastInsertRowid),
          },
        };
      },
    };
  }

  const db = {
    prepare(sql) {
      return wrap(sql);
    },

    async batch(statements) {
      stats.batches++;

      sqlite.exec('BEGIN');

      try {
        const results = [];

        for (const statement of statements) {
          results.push(await statement.run());
        }

        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };

  function snapshot() {
    return {
      ledger: sqlite.prepare(`
        SELECT *
        FROM employee_target_ledger
        ORDER BY id
      `).all(),

      summaries: sqlite.prepare(`
        SELECT *
        FROM employee_target_period_summaries
        ORDER BY id
      `).all(),
    };
  }

  return { sqlite, db, stats, snapshot };
}

function payrollData() {
  return {
    employeeId: EMPLOYEE,
    payrollMonth: '2026-08',
    periodId: PERIOD,
    additions: [],
    manualAdditionsHalalas: 10000,
    grossSalaryHalalas: 310000,
    finalSalaryHalalas: 300000,
    netSalaryHalalas: 300000,
  };
}

function financialResult(result) {
  return {
    additions: result.additions,
    targetBonusHalalas: result.targetBonusHalalas,
    manualAdditionsHalalas: result.manualAdditionsHalalas,
    grossSalaryHalalas: result.grossSalaryHalalas,
    finalSalaryHalalas: result.finalSalaryHalalas,
    netSalaryHalalas: result.netSalaryHalalas,
  };
}

function addTargetPlan(fixture) {
  const { sqlite } = fixture;

  sqlite.prepare(`
    INSERT INTO employee_target_plans
      (id, salon_id, name, effective_start,
       bonus_type, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'fixed', ?, ?)
  `).run(
    'runtime-plan',
    SALON,
    'Runtime Plan',
    '2026-08-01',
    NOW,
    NOW
  );

  sqlite.prepare(`
    INSERT INTO employee_target_tiers
      (id, salon_id, plan_id, tier_name,
       tier_order, target_amount, bonus_amount,
       created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, 10000, 2500, ?, ?)
  `).run(
    'runtime-tier',
    SALON,
    'runtime-plan',
    'Tier 1',
    NOW,
    NOW
  );

  sqlite.prepare(`
    INSERT INTO employee_target_assignments
      (id, salon_id, plan_id, scope_type,
       employee_id, effective_start,
       created_at, updated_at)
    VALUES (?, ?, ?, 'employee', ?, ?, ?, ?)
  `).run(
    'runtime-assignment',
    SALON,
    'runtime-plan',
    EMPLOYEE,
    '2026-08-01',
    NOW,
    NOW
  );
}

function addManualAdjustment(fixture, amount) {
  fixture.sqlite.prepare(`
    INSERT INTO employee_target_ledger
      (id, salon_id, employee_id,
       transaction_type, eligible_amount,
       performed_at, payroll_period_id,
       source_reference, created_at, updated_at)
    VALUES (
      'runtime-manual', ?, ?,
      'manual_adjustment', ?,
      '2026-08-15T12:00:00.000Z', ?,
      'runtime-manual-source', ?, ?
    )
  `).run(
    SALON,
    EMPLOYEE,
    amount,
    PERIOD,
    NOW,
    NOW
  );
}

function addCompletedBooking(fixture, paid = false, paidAmount = 20000) {
  const { sqlite } = fixture;

  sqlite.prepare(`
    INSERT INTO services
    VALUES ('runtime-service', ?, 'runtime-category')
  `).run(SALON);

  sqlite.prepare(`
    INSERT INTO bookings
      (id, salon_id, status, booking_date,
       start_time, total_halalas, staff_id)
    VALUES (
      'runtime-booking', ?, 'completed',
      '2026-08-15', '12:00', 20000, ?
    )
  `).run(SALON, EMPLOYEE);

  sqlite.prepare(`
    INSERT INTO booking_items
      (id, salon_id, booking_id, service_id,
       service_name_snapshot, staff_id,
       total_halalas, final_total_halalas,
       booking_date, start_time, created_at)
    VALUES (
      'runtime-item', ?, 'runtime-booking',
      'runtime-service', 'Runtime Service', ?,
      20000, 20000, '2026-08-15', '12:00', ?
    )
  `).run(SALON, EMPLOYEE, NOW);

  if (paid) {
    sqlite.prepare(`
      INSERT INTO invoices
        (id, salon_id, booking_id, total_halalas,
         paid_halalas, discount_halalas)
      VALUES (
        'runtime-invoice', ?, 'runtime-booking',
        20000, ?, 0
      )
    `).run(SALON, paidAmount);
  }
}

async function comparePaths(seed, expectedBonus) {
  const preparedFixture = createFixture();
  const legacyFixture = createFixture();

  try {
    seed(preparedFixture);
    seed(legacyFixture);

    const before = preparedFixture.snapshot();

    const prepared = await prepareTargetBonusToPayrollData(
      preparedFixture.db,
      SALON,
      payrollData(),
      { uid: 'runtime-actor' }
    );

    assert.deepEqual(
      preparedFixture.snapshot(),
      before,
      'Preparation must preserve persisted financial state'
    );

    assert.equal(preparedFixture.stats.writes, 0);
    assert.equal(preparedFixture.stats.batches, 0);
    assert.ok(preparedFixture.stats.reads > 0);

    const legacy = await applyTargetBonusToPayrollData(
      legacyFixture.db,
      SALON,
      payrollData(),
      { uid: 'runtime-actor' }
    );

    assert.deepEqual(
      financialResult(prepared),
      financialResult(legacy)
    );

    if (prepared.targetBonusHalalas !== expectedBonus) {
      console.log('TARGET BONUS DIAGNOSTIC:', JSON.stringify({
        expectedBonus,
        preparedBonus: prepared.targetBonusHalalas,
        persistedBonus: legacy.targetBonusHalalas,
        preparedComputation: prepared.targetComputation,
        persistedComputation: legacy.targetComputation,
        preparedMutation: prepared.ledgerMutation,
        persistedLedger: legacyFixture.snapshot().ledger,
      }, null, 2));
    }

    assert.equal(
      prepared.targetBonusHalalas,
      expectedBonus
    );

    assert.equal(
      prepared.netSalaryHalalas,
      300000 + expectedBonus
    );

    assert.equal(
      prepared.targetSummary.id,
      legacy.targetSummary.id
    );

    assert.ok(prepared.ledgerMutation);
    assert.ok(prepared.targetSnapshot);
    assert.ok(prepared.evidenceGuard);

    assert.ok(legacyFixture.stats.writes > 0);

  } finally {
    preparedFixture.sqlite.close();
    legacyFixture.sqlite.close();
  }
}

test('runtime parity: employee without sales or target plan', async () => {
  await comparePaths(() => {}, 0);
});

test('runtime parity: active target below threshold', async () => {
  await comparePaths(fixture => {
    addTargetPlan(fixture);
    addManualAdjustment(fixture, 5000);
  }, 0);
});

test('runtime parity: manual adjustment earns fixed bonus', async () => {
  await comparePaths(fixture => {
    addTargetPlan(fixture);
    addManualAdjustment(fixture, 15000);
  }, 2500);
});

test('runtime parity: completed and fully paid booking earns fixed bonus', async () => {
  await comparePaths(fixture => {
    addTargetPlan(fixture);
    addCompletedBooking(fixture, true);
  }, 2500);
});

test('runtime parity: unpaid completed booking earns no bonus', async () => {
  await comparePaths(fixture => {
    addTargetPlan(fixture);
    addCompletedBooking(fixture, false);
  }, 0);
});

test('runtime parity: partially paid booking below threshold earns no bonus', async () => {
  await comparePaths(fixture => {
    addTargetPlan(fixture);
    addCompletedBooking(fixture, true, 5000);
  }, 0);
});

test('runtime parity: partially paid booking reaching threshold earns bonus', async () => {
  await comparePaths(fixture => {
    addTargetPlan(fixture);
    addCompletedBooking(fixture, true, 10000);
  }, 2500);
});

test('runtime parity: fully paid excluded service earns no bonus', async () => {
  await comparePaths(fixture => {
    addTargetPlan(fixture);
    addCompletedBooking(fixture, true);

    fixture.sqlite.prepare(`
      UPDATE employee_target_plans
         SET excluded_service_ids_json = ?
       WHERE id = ?
         AND salon_id = ?
    `).run(
      JSON.stringify(['runtime-service']),
      'runtime-plan',
      SALON
    );
  }, 0);
});

test('runtime preparation: unpaid booking generates no ledger entries', async () => {
  const fixture = createFixture();

  try {
    addTargetPlan(fixture);
    addCompletedBooking(fixture, false);

    const before = fixture.snapshot();

    const result = await prepareTargetBonusToPayrollData(
      fixture.db,
      SALON,
      payrollData(),
      { uid: 'runtime-actor' }
    );

    assert.equal(result.targetBonusHalalas, 0);
    assert.equal(result.targetComputation.total_eligible_services, 0);
    assert.equal(result.targetComputation.net_target_amount, 0);
    assert.equal(result.ledgerMutation.rowCount, 0);
    assert.equal(fixture.stats.writes, 0);
    assert.equal(fixture.stats.batches, 0);
    assert.deepEqual(fixture.snapshot(), before);
  } finally {
    fixture.sqlite.close();
  }
});

test('runtime preparation rejects a mismatched payroll month without writes', async () => {
  const fixture = createFixture();

  try {
    const before = fixture.snapshot();

    await assert.rejects(
      prepareTargetBonusToPayrollData(
        fixture.db,
        SALON,
        {
          ...payrollData(),
          payrollMonth: '2026-09',
        }
      ),
      /payroll_period_month_mismatch/
    );

    assert.equal(fixture.stats.writes, 0);
    assert.equal(fixture.stats.batches, 0);
    assert.deepEqual(fixture.snapshot(), before);

  } finally {
    fixture.sqlite.close();
  }
});
