import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import {
  buildRecurringPayrollEvidenceGuard,
} from './core/repositories/payroll-obligations.js';

const SALON = 'salon-a';
const EMPLOYEE = 'employee-a';
const MONTH = '2026-09';

const columns = [
  'id',
  'salon_id',
  'employee_id',
  'title',
  'deduction_kind',
  'amount_halalas',
  'cadence',
  'start_payroll_month',
  'end_payroll_month',
  'status',
  'reason',
  'note',
  'source_type',
  'source_ref',
  'created_by_uid',
  'created_by_email',
  'updated_by_uid',
  'updated_by_email',
  'created_at',
  'updated_at',
  'labor_deduction_class',
  'written_consent_reference',
  'court_order_reference',
  'judicial_monthly_cap_bps',
  'evidence_reference',
  'compliance_classification_reason',
  'compliance_classified_by_uid',
  'compliance_classified_by_email',
  'compliance_classified_at',
];

function fixture() {
  const db = new DatabaseSync(':memory:');

  db.exec(`
    CREATE TABLE employee_recurring_deductions (
      ${columns.map(column =>
        column === 'id'
          ? 'id TEXT PRIMARY KEY'
          : ['amount_halalas', 'judicial_monthly_cap_bps'].includes(column)
            ? `${column} INTEGER`
            : `${column} TEXT`
      ).join(', ')}
    );

    CREATE TABLE payroll_entries (
      id TEXT PRIMARY KEY,
      salon_id TEXT,
      employee_id TEXT,
      payroll_month TEXT,
      status TEXT
    );

    CREATE TABLE financial_writes (
      id TEXT PRIMARY KEY,
      amount INTEGER
    );
  `);

  function addRecurring(overrides = {}) {
    const row = {
      ...Object.fromEntries(
        columns.map(column => [column, null])
      ),
      id: 'recurring-a',
      salon_id: SALON,
      employee_id: EMPLOYEE,
      title: 'Recurring deduction',
      deduction_kind: 'other',
      amount_halalas: 12500,
      cadence: 'monthly',
      start_payroll_month: '2026-01',
      status: 'active',
      reason: 'Financial test',
      source_type: 'manual',
      created_at: '2026-01-01',
      updated_at: '2026-01-01',
      labor_deduction_class: 'other_with_written_consent',
      written_consent_reference: 'consent-a',
      evidence_reference: 'evidence-a',
      ...overrides,
    };

    db.prepare(`
      INSERT INTO employee_recurring_deductions
      (${columns.join(', ')})
      VALUES (${columns.map(() => '?').join(', ')})
    `).run(...columns.map(column => row[column]));

    return row;
  }

  function addPayroll(status) {
    db.prepare(`
      INSERT INTO payroll_entries
      VALUES (?, ?, ?, ?, ?)
    `).run('payroll-a', SALON, EMPLOYEE, MONTH, status);
  }

  function prepare() {
    return {
      salonId: SALON,
      employeeId: EMPLOYEE,
      payrollMonth: MONTH,
      recurringRows: db.prepare(`
        SELECT *
        FROM employee_recurring_deductions
        WHERE salon_id = ?
          AND employee_id = ?
          AND status = 'active'
          AND start_payroll_month <= ?
          AND (
            end_payroll_month IS NULL
            OR end_payroll_month = ''
            OR end_payroll_month >= ?
          )
        ORDER BY created_at, id
      `).all(SALON, EMPLOYEE, MONTH, MONTH),
    };
  }

  function execute(statements) {
    db.exec('BEGIN');

    try {
      // Prove rollback also protects a write performed
      // before the evidence assertion.
      db.prepare(`
        INSERT INTO financial_writes
        VALUES ('before-guard', 12500)
      `).run();

      for (const statement of statements) {
        db.prepare(statement.sql).all(...statement.params);
      }

      db.prepare(`
        INSERT INTO financial_writes
        VALUES ('after-guard', 12500)
      `).run();

      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function writes() {
    return db.prepare(`
      SELECT * FROM financial_writes ORDER BY id
    `).all();
  }

  return {
    db,
    addRecurring,
    addPayroll,
    prepare,
    execute,
    writes,
  };
}

function withFixture(fn) {
  const f = fixture();

  try {
    return fn(f);
  } finally {
    f.db.close();
  }
}

const scenarios = [
  [
    'amount changed',
    f => f.db.exec(`
      UPDATE employee_recurring_deductions
      SET amount_halalas = 30000
    `),
  ],
  [
    'cancelled',
    f => f.db.exec(`
      UPDATE employee_recurring_deductions
      SET status = 'cancelled'
    `),
  ],
  [
    'expired',
    f => f.db.exec(`
      UPDATE employee_recurring_deductions
      SET end_payroll_month = '2026-08'
    `),
  ],
  [
    'legal evidence changed',
    f => f.db.exec(`
      UPDATE employee_recurring_deductions
      SET written_consent_reference = NULL,
          evidence_reference = NULL
    `),
  ],
  [
    'source deleted',
    f => f.db.exec(`
      DELETE FROM employee_recurring_deductions
    `),
  ],
  [
    'payroll approved',
    f => f.addPayroll('approved'),
  ],
  [
    'payroll paid',
    f => f.addPayroll('paid'),
  ],
  [
    'new recurring source',
    f => f.addRecurring({
      id: 'recurring-new',
      amount_halalas: 25000,
    }),
  ],
  [
    'same count but replaced source',
    f => {
      f.db.exec('DELETE FROM employee_recurring_deductions');
      f.addRecurring({ id: 'replacement' });
    },
  ],
  [
    'reason changed without timestamp update',
    f => f.db.exec(`
      UPDATE employee_recurring_deductions
      SET reason = 'Changed reason'
    `),
  ],
  [
    'classification changed',
    f => f.db.exec(`
      UPDATE employee_recurring_deductions
      SET labor_deduction_class = 'judicial_debt'
    `),
  ],
  [
    'court order changed',
    f => f.db.exec(`
      UPDATE employee_recurring_deductions
      SET court_order_reference = 'new-order'
    `),
  ],
  [
    'judicial cap changed',
    f => f.db.exec(`
      UPDATE employee_recurring_deductions
      SET judicial_monthly_cap_bps = 5000
    `),
  ],
];

for (const [name, mutate] of scenarios) {
  test(`R10 rejects ${name} and rolls back`, () => {
    withFixture(f => {
      f.addRecurring();

      const guard = buildRecurringPayrollEvidenceGuard(
        f.prepare()
      );

      mutate(f);

      assert.throws(
        () => f.execute(guard),
        /malformed JSON/i,
      );

      assert.equal(f.writes().length, 0);
    });
  });
}

test('R10 accepts unchanged financial evidence', () => {
  withFixture(f => {
    f.addRecurring();

    f.execute(
      buildRecurringPayrollEvidenceGuard(f.prepare())
    );

    assert.equal(f.writes().length, 2);
  });
});

for (const status of ['draft', 'reviewed']) {
  test(`R10 accepts mutable payroll ${status}`, () => {
    withFixture(f => {
      f.addRecurring();
      f.addPayroll(status);

      f.execute(
        buildRecurringPayrollEvidenceGuard(f.prepare())
      );

      assert.equal(f.writes().length, 2);
    });
  });
}

test('R10 detects a new source after empty preparation', () => {
  withFixture(f => {
    const guard = buildRecurringPayrollEvidenceGuard(
      f.prepare()
    );

    f.addRecurring();

    assert.throws(
      () => f.execute(guard),
      /malformed JSON/i,
    );

    assert.equal(f.writes().length, 0);
  });
});

test('R10 accepts unchanged empty preparation', () => {
  withFixture(f => {
    f.execute(
      buildRecurringPayrollEvidenceGuard(f.prepare())
    );

    assert.equal(f.writes().length, 2);
  });
});

test('R10 isolates other salons', () => {
  withFixture(f => {
    f.addRecurring();

    const guard = buildRecurringPayrollEvidenceGuard(
      f.prepare()
    );

    f.addRecurring({
      id: 'other-salon',
      salon_id: 'salon-b',
    });

    f.execute(guard);

    assert.equal(f.writes().length, 2);
  });
});

test('R10 isolates other employees', () => {
  withFixture(f => {
    f.addRecurring();

    const guard = buildRecurringPayrollEvidenceGuard(
      f.prepare()
    );

    f.addRecurring({
      id: 'other-employee',
      employee_id: 'employee-b',
    });

    f.execute(guard);

    assert.equal(f.writes().length, 2);
  });
});

test('R10 ignores deductions starting in a future month', () => {
  withFixture(f => {
    f.addRecurring();

    const guard = buildRecurringPayrollEvidenceGuard(
      f.prepare()
    );

    f.addRecurring({
      id: 'future-source',
      start_payroll_month: '2026-10',
    });

    f.execute(guard);

    assert.equal(f.writes().length, 2);
  });
});

test('R10 rejects duplicate source identities', () => {
  withFixture(f => {
    f.addRecurring();

    const prepared = f.prepare();

    prepared.recurringRows.push(
      prepared.recurringRows[0]
    );

    assert.throws(
      () => buildRecurringPayrollEvidenceGuard(prepared),
      /obligation_snapshot_stale/,
    );
  });
});

test('R10 rejects incomplete financial evidence', () => {
  withFixture(f => {
    f.addRecurring();

    const prepared = f.prepare();

    delete prepared.recurringRows[0].evidence_reference;

    assert.throws(
      () => buildRecurringPayrollEvidenceGuard(prepared),
      /obligation_snapshot_stale/,
    );
  });
});

test('R10 guard statements are immutable', () => {
  withFixture(f => {
    f.addRecurring();

    const guard = buildRecurringPayrollEvidenceGuard(
      f.prepare()
    );

    assert.ok(Object.isFrozen(guard));

    for (const statement of guard) {
      assert.ok(Object.isFrozen(statement));
      assert.ok(Object.isFrozen(statement.params));
    }
  });
});
