import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import {
  prepareRecurringPayrollObligations,
} from './core/repositories/payroll-obligations.js';

const SALON = 'salon-a';
const EMPLOYEE = 'employee-a';
const MONTH = '2026-09';
const NOW = '2026-01-01T00:00:00.000Z';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');

  sqlite.exec(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE payroll_entries (
      id TEXT PRIMARY KEY,
      salon_id TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      payroll_month TEXT NOT NULL,
      status TEXT NOT NULL
    );

    CREATE TABLE employee_recurring_deductions (
      id TEXT PRIMARY KEY,
      salon_id TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      status TEXT NOT NULL,
      start_payroll_month TEXT NOT NULL,
      end_payroll_month TEXT,
      title TEXT NOT NULL,
      deduction_kind TEXT NOT NULL,
      amount_halalas INTEGER NOT NULL,
      reason TEXT NOT NULL,
      note TEXT,
      created_by_uid TEXT,
      created_by_email TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      labor_deduction_class TEXT,
      written_consent_reference TEXT,
      court_order_reference TEXT,
      judicial_monthly_cap_bps INTEGER,
      evidence_reference TEXT,
      compliance_classification_reason TEXT,
      compliance_classified_by_uid TEXT,
      compliance_classified_by_email TEXT,
      compliance_classified_at TEXT
    );

    CREATE TABLE employee_payroll_obligations (
      id TEXT PRIMARY KEY,
      salon_id TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      recurring_deduction_id TEXT,
      obligation_kind TEXT NOT NULL,
      source_type TEXT NOT NULL,
      source_ref TEXT,
      original_payroll_month TEXT NOT NULL,
      original_amount_halalas INTEGER NOT NULL,
      remaining_amount_halalas INTEGER NOT NULL,
      status TEXT NOT NULL,
      reason TEXT,
      note TEXT,
      created_by_uid TEXT,
      created_by_email TEXT,
      created_at TEXT,
      updated_at TEXT,
      labor_deduction_class TEXT,
      written_consent_reference TEXT,
      court_order_reference TEXT,
      judicial_monthly_cap_bps INTEGER,
      evidence_reference TEXT,
      compliance_classification_reason TEXT,
      compliance_classified_by_uid TEXT,
      compliance_classified_by_email TEXT,
      compliance_classified_at TEXT,
      UNIQUE (
        salon_id,
        employee_id,
        recurring_deduction_id,
        original_payroll_month
      )
    );

    CREATE TABLE employee_payroll_obligation_installments (
      id TEXT PRIMARY KEY,
      salon_id TEXT NOT NULL,
      obligation_id TEXT NOT NULL,
      sequence_no INTEGER NOT NULL,
      target_payroll_month TEXT NOT NULL,
      amount_halalas INTEGER NOT NULL,
      status TEXT NOT NULL,
      decision_reason TEXT,
      note TEXT,
      created_by_uid TEXT,
      created_by_email TEXT,
      created_at TEXT,
      updated_at TEXT,
      applied_payroll_entry_id TEXT,
      applied_at TEXT,
      UNIQUE (salon_id, obligation_id, sequence_no),
      FOREIGN KEY (obligation_id)
        REFERENCES employee_payroll_obligations(id)
    );
  `);

  const stats = {
    reads: 0,
    writes: 0,
    batches: 0,
  };

  function wrap(sql, params = []) {
    return {
      bind(...values) {
        return wrap(sql, values);
      },

      async all() {
        assert.match(sql, /^\s*SELECT\b/i);
        stats.reads++;

        return {
          success: true,
          results: sqlite.prepare(sql).all(...params),
        };
      },

      async first(column) {
        const result = await this.all();
        const row = result.results[0] ?? null;
        return column && row ? row[column] ?? null : row;
      },

      async run() {
        stats.writes++;
        throw new Error('UNEXPECTED_PREPARATION_WRITE');
      },
    };
  }

  const db = {
    prepare(sql) {
      return wrap(sql);
    },

    async batch() {
      stats.batches++;
      throw new Error('UNEXPECTED_PREPARATION_BATCH');
    },
  };

  function addRecurring({
    id = 'recurring-a',
    salonId = SALON,
    employeeId = EMPLOYEE,
    amount = 12500,
    status = 'active',
    start = '2026-01',
    end = null,
  } = {}) {
    sqlite.prepare(`
      INSERT INTO employee_recurring_deductions (
        id, salon_id, employee_id, status,
        start_payroll_month, end_payroll_month,
        title, deduction_kind, amount_halalas,
        reason, note, created_by_uid,
        created_by_email, created_at, updated_at,
        written_consent_reference, evidence_reference
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
    `).run(
      id,
      salonId,
      employeeId,
      status,
      start,
      end,
      'Recurring test deduction',
      'other',
      amount,
      'Financial runtime test',
      'Test note',
      'creator-a',
      'creator@example.test',
      NOW,
      NOW,
      'consent-test-a',
      'evidence-test-a'
    );
  }

  function snapshot() {
    return {
      recurring: sqlite.prepare(`
        SELECT * FROM employee_recurring_deductions ORDER BY id
      `).all(),

      obligations: sqlite.prepare(`
        SELECT * FROM employee_payroll_obligations ORDER BY id
      `).all(),

      installments: sqlite.prepare(`
        SELECT * FROM employee_payroll_obligation_installments ORDER BY id
      `).all(),
    };
  }

  async function prepare(month = MONTH) {
    const before = snapshot();

    const prepared = await prepareRecurringPayrollObligations(
      db,
      SALON,
      EMPLOYEE,
      month
    );

    assert.deepEqual(snapshot(), before);
    assert.equal(stats.writes, 0);
    assert.equal(stats.batches, 0);

    return prepared;
  }

  function execute(statements) {
    sqlite.exec('BEGIN');

    try {
      const results = statements.map(statement =>
        sqlite.prepare(statement.sql).run(...statement.params)
      );

      sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    sqlite,
    stats,
    addRecurring,
    snapshot,
    prepare,
    execute,
  };
}

async function withFixture(callback) {
  const f = fixture();

  try {
    await callback(f);
  } finally {
    f.sqlite.close();
  }
}

test('preparation generates two statements without financial writes', async () => {
  await withFixture(async f => {
    f.addRecurring();

    const prepared = await f.prepare();

    assert.equal(prepared.recurringRows.length, 1);
    assert.equal(prepared.statements.length, 2);
    assert.equal(f.snapshot().obligations.length, 0);
    assert.equal(f.snapshot().installments.length, 0);
  });
});

test('materialization preserves exact amount in halalas', async () => {
  await withFixture(async f => {
    f.addRecurring({ amount: 12500 });

    const prepared = await f.prepare();

    f.execute(prepared.statements);

    const state = f.snapshot();

    assert.equal(state.obligations.length, 1);
    assert.equal(state.installments.length, 1);

    const parent = state.obligations[0];
    const child = state.installments[0];

    assert.equal(parent.original_amount_halalas, 12500);
    assert.equal(parent.remaining_amount_halalas, 12500);
    assert.equal(child.amount_halalas, 12500);
    assert.equal(child.obligation_id, parent.id);

    assert.equal(parent.status, 'scheduled');
    assert.equal(child.status, 'scheduled');
    assert.equal(parent.source_type, 'recurring_deduction');
    assert.equal(parent.original_payroll_month, MONTH);
    assert.equal(child.target_payroll_month, MONTH);
    assert.equal(parent.employee_id, EMPLOYEE);
    assert.equal(parent.salon_id, SALON);
  });
});

test('replaying prepared statements cannot duplicate deductions', async () => {
  await withFixture(async f => {
    f.addRecurring();

    const prepared = await f.prepare();

    f.execute(prepared.statements);

    const before = f.snapshot();

    f.execute(prepared.statements);
    f.execute(prepared.statements);

    assert.deepEqual(f.snapshot(), before);
  });
});

test('independent preparation preserves deterministic identities', async () => {
  await withFixture(async f => {
    f.addRecurring();

    const first = await f.prepare();

    f.execute(first.statements);

    const before = f.snapshot();

    const second = await f.prepare();

    f.execute(second.statements);

    assert.deepEqual(f.snapshot(), before);
  });
});

test('multiple deductions preserve independent balances', async () => {
  await withFixture(async f => {
    f.addRecurring({ id: 'recurring-a', amount: 12500 });
    f.addRecurring({ id: 'recurring-b', amount: 7500 });

    const prepared = await f.prepare();

    assert.equal(prepared.statements.length, 4);

    f.execute(prepared.statements);

    const state = f.snapshot();

    assert.equal(state.obligations.length, 2);
    assert.equal(state.installments.length, 2);

    assert.equal(
      state.obligations.reduce(
        (sum, row) => sum + row.remaining_amount_halalas,
        0
      ),
      20000
    );

    assert.equal(
      state.installments.reduce(
        (sum, row) => sum + row.amount_halalas,
        0
      ),
      20000
    );
  });
});

test('recurring deduction creates independent monthly obligations', async () => {
  await withFixture(async f => {
    f.addRecurring();

    f.execute((await f.prepare('2026-09')).statements);
    f.execute((await f.prepare('2026-10')).statements);

    const state = f.snapshot();

    assert.equal(state.obligations.length, 2);
    assert.equal(state.installments.length, 2);

    assert.deepEqual(
      state.obligations.map(row => row.original_payroll_month).sort(),
      ['2026-09', '2026-10']
    );

    assert.equal(
      new Set(state.obligations.map(row => row.id)).size,
      2
    );
  });
});

test('financial evidence is copied into obligation', async () => {
  await withFixture(async f => {
    f.addRecurring();

    f.execute((await f.prepare()).statements);

    const parent = f.snapshot().obligations[0];

    assert.equal(
      parent.written_consent_reference,
      'consent-test-a'
    );

    assert.equal(
      parent.evidence_reference,
      'evidence-test-a'
    );

    assert.equal(parent.created_by_uid, 'creator-a');
    assert.equal(parent.source_ref, 'recurring-a');
    assert.equal(parent.recurring_deduction_id, 'recurring-a');
  });
});

test('other employees and salons cannot affect financial totals', async () => {
  await withFixture(async f => {
    f.addRecurring({ amount: 12500 });

    f.addRecurring({
      id: 'foreign-employee',
      employeeId: 'employee-b',
      amount: 900000,
    });

    f.addRecurring({
      id: 'foreign-salon',
      salonId: 'salon-b',
      amount: 800000,
    });

    f.execute((await f.prepare()).statements);

    const state = f.snapshot();

    assert.equal(state.obligations.length, 1);
    assert.equal(state.installments.length, 1);
    assert.equal(state.installments[0].amount_halalas, 12500);
  });
});

test('prepared financial statements are immutable', async () => {
  await withFixture(async f => {
    f.addRecurring();

    const prepared = await f.prepare();

    assert.ok(Object.isFrozen(prepared));
    assert.ok(Object.isFrozen(prepared.statements));
    assert.ok(Object.isFrozen(prepared.statements[0]));
    assert.ok(Object.isFrozen(prepared.statements[0].params));
    assert.ok(Object.isFrozen(prepared.recurringRows[0]));

    assert.throws(() => {
      prepared.statements[0].params[0] = 'tampered-id';
    }, TypeError);
  });
});

test('failed installment creation rolls back parent obligation', async () => {
  await withFixture(async f => {
    f.addRecurring();

    const prepared = await f.prepare();
    const before = f.snapshot();

    f.sqlite.exec(`
      CREATE TRIGGER reject_test_installment
      BEFORE INSERT ON employee_payroll_obligation_installments
      BEGIN
        SELECT RAISE(ABORT, 'TEST_INSTALLMENT_FAILURE');
      END;
    `);

    assert.throws(
      () => f.execute(prepared.statements),
      /TEST_INSTALLMENT_FAILURE/
    );

    assert.deepEqual(f.snapshot(), before);
  });
});


// A2.11-R8 concurrency diagnostics

async function inspectConcurrentMutation(
  f,
  mutate,
  scenario
) {
  f.addRecurring({ amount: 12500 });

  const prepared = await f.prepare();

  mutate(f.sqlite);

  const beforeExecution = f.snapshot();

  let rejected = false;
  let rejection = null;

  try {
    f.execute(prepared.statements);
  } catch (error) {
    rejected = true;
    rejection = String(error.message);
  }

  const afterExecution = f.snapshot();

  if (rejected) {
    assert.deepEqual(
      afterExecution,
      beforeExecution,
      'Rejected transaction must preserve financial state'
    );
  }

  console.log(JSON.stringify({
    scenario,
    rejected,
    rejection,
    source: afterExecution.recurring,
    obligations: afterExecution.obligations,
    installments: afterExecution.installments,
  }));

  return {
    rejected,
    beforeExecution,
    afterExecution,
  };
}

test('R8 diagnostic: recurring amount changes after preparation', async () => {
  await withFixture(async f => {
    await inspectConcurrentMutation(
      f,
      sqlite => sqlite.prepare(`
        UPDATE employee_recurring_deductions
        SET amount_halalas = 30000
        WHERE id = ?
      `).run('recurring-a'),
      'amount_changed'
    );
  });
});

test('R8 diagnostic: recurring deduction cancelled after preparation', async () => {
  await withFixture(async f => {
    await inspectConcurrentMutation(
      f,
      sqlite => sqlite.prepare(`
        UPDATE employee_recurring_deductions
        SET status = 'cancelled'
        WHERE id = ?
      `).run('recurring-a'),
      'cancelled'
    );
  });
});

test('R8 diagnostic: recurring deduction expires after preparation', async () => {
  await withFixture(async f => {
    await inspectConcurrentMutation(
      f,
      sqlite => sqlite.prepare(`
        UPDATE employee_recurring_deductions
        SET end_payroll_month = '2026-08'
        WHERE id = ?
      `).run('recurring-a'),
      'expired'
    );
  });
});

test('R8 diagnostic: legal evidence changes after preparation', async () => {
  await withFixture(async f => {
    await inspectConcurrentMutation(
      f,
      sqlite => sqlite.prepare(`
        UPDATE employee_recurring_deductions
        SET written_consent_reference = NULL,
            evidence_reference = NULL
        WHERE id = ?
      `).run('recurring-a'),
      'legal_evidence_changed'
    );
  });
});

test('R8 diagnostic: recurring source deleted after preparation', async () => {
  await withFixture(async f => {
    await inspectConcurrentMutation(
      f,
      sqlite => sqlite.prepare(`
        DELETE FROM employee_recurring_deductions
        WHERE id = ?
      `).run('recurring-a'),
      'source_deleted'
    );
  });
});

test('R8 diagnostic: payroll becomes approved after preparation', async () => {
  await withFixture(async f => {
    await inspectConcurrentMutation(
      f,
      sqlite => sqlite.prepare(`
        INSERT INTO payroll_entries
          (id, salon_id, employee_id, payroll_month, status)
        VALUES (?, ?, ?, ?, 'approved')
      `).run(
        'concurrent-payroll',
        SALON,
        EMPLOYEE,
        MONTH
      ),
      'payroll_approved'
    );
  });
});

test('R8 diagnostic: payroll becomes paid after preparation', async () => {
  await withFixture(async f => {
    await inspectConcurrentMutation(
      f,
      sqlite => sqlite.prepare(`
        INSERT INTO payroll_entries
          (id, salon_id, employee_id, payroll_month, status)
        VALUES (?, ?, ?, ?, 'paid')
      `).run(
        'concurrent-payroll',
        SALON,
        EMPLOYEE,
        MONTH
      ),
      'payroll_paid'
    );
  });
});

test('R8 diagnostic: new recurring deduction appears after preparation', async () => {
  await withFixture(async f => {
    await inspectConcurrentMutation(
      f,
      () => f.addRecurring({
        id: 'recurring-new',
        amount: 25000,
      }),
      'new_recurring_source'
    );
  });
});
