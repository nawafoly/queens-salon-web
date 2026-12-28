import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import {
  prepareRecurringPayrollObligations,
  preparePayrollObligationTransaction,
  listPayrollObligationDeductions,
  materializeRecurringPayrollObligations,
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
      cadence TEXT NOT NULL DEFAULT 'monthly',
      source_type TEXT NOT NULL DEFAULT 'manual',
      source_ref TEXT,
      updated_by_uid TEXT,
      updated_by_email TEXT,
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

  let beforeBatch = null;

  function wrap(sql, params = []) {
    return {
      sql,
      params,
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

    async batch(statements) {
      stats.batches++;

      if (beforeBatch) {
        const hook = beforeBatch;
        beforeBatch = null;
        hook(sqlite);
      }

      return execute(statements);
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
      const results = statements.map(statement => {
        const query = sqlite.prepare(statement.sql);

        if (/^\s*SELECT\b/i.test(statement.sql)) {
          return {
            success: true,
            results: query.all(...statement.params),
            meta: { changes: 0 },
          };
        }

        const result = query.run(...statement.params);

        return {
          success: true,
          results: [],
          meta: { changes: Number(result.changes) },
        };
      });

      sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    sqlite,
    db,
    stats,
    setBeforeBatch(hook) {
      beforeBatch = hook;
    },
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


// A2.11-R11 mandatory concurrency protection

async function inspectConcurrentMutation(f, mutate, scenario) {
  f.addRecurring({ amount: 12500 });

  let beforeExecution;

  f.setBeforeBatch(sqlite => {
    mutate(sqlite);
    beforeExecution = f.snapshot();
  });

  await assert.rejects(
    () => materializeRecurringPayrollObligations(
      f.db,
      SALON,
      EMPLOYEE,
      MONTH
    ),
    /malformed JSON/i,
    scenario
  );

  assert.ok(beforeExecution, 'Concurrency hook must execute');
  assert.equal(f.stats.batches, 1);

  assert.deepEqual(
    f.snapshot(),
    beforeExecution,
    'Rejected transaction must preserve financial state'
  );

  assert.equal(f.snapshot().obligations.length, 0);
  assert.equal(f.snapshot().installments.length, 0);

  console.log(`R11 PROTECTED: ${scenario}`);
}

test('R11 rejects: recurring amount changes after preparation', async () => {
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

test('R11 rejects: recurring deduction cancelled after preparation', async () => {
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

test('R11 rejects: recurring deduction expires after preparation', async () => {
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

test('R11 rejects: legal evidence changes after preparation', async () => {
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

test('R11 rejects: recurring source deleted after preparation', async () => {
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

test('R11 rejects: payroll becomes approved after preparation', async () => {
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

test('R11 rejects: payroll becomes paid after preparation', async () => {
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

test('R11 rejects: new recurring deduction appears after preparation', async () => {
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


test('R11 materialization succeeds with unchanged evidence', async () => {
  await withFixture(async f => {
    f.addRecurring({ amount: 12500 });

    const result = await materializeRecurringPayrollObligations(
      f.db,
      SALON,
      EMPLOYEE,
      MONTH
    );

    assert.equal(result.length, 1);
    assert.equal(f.stats.batches, 1);

    const state = f.snapshot();

    assert.equal(state.obligations.length, 1);
    assert.equal(state.installments.length, 1);
    assert.equal(state.obligations[0].original_amount_halalas, 12500);
    assert.equal(state.installments[0].amount_halalas, 12500);
  });
});

test('R11 repeated materialization cannot duplicate financial balances', async () => {
  await withFixture(async f => {
    f.addRecurring();

    const materialize = () => materializeRecurringPayrollObligations(
      f.db,
      SALON,
      EMPLOYEE,
      MONTH
    );

    await materialize();
    const before = f.snapshot();

    await materialize();
    await materialize();

    assert.deepEqual(f.snapshot(), before);
    assert.equal(f.stats.batches, 3);
  });
});

test('R11 materialization rolls back when installment creation fails', async () => {
  await withFixture(async f => {
    f.addRecurring();

    const before = f.snapshot();

    f.sqlite.exec(`
      CREATE TRIGGER r11_reject_installment
      BEFORE INSERT ON employee_payroll_obligation_installments
      BEGIN
        SELECT RAISE(ABORT, 'R11_INSTALLMENT_FAILURE');
      END;
    `);

    await assert.rejects(
      () => materializeRecurringPayrollObligations(
        f.db,
        SALON,
        EMPLOYEE,
        MONTH
      ),
      /R11_INSTALLMENT_FAILURE/
    );

    assert.deepEqual(f.snapshot(), before);
  });
});

test('R11 materialization ignores concurrent unrelated employee deductions', async () => {
  await withFixture(async f => {
    f.addRecurring();

    f.setBeforeBatch(() => {
      f.addRecurring({
        id: 'unrelated-employee',
        employeeId: 'employee-b',
        amount: 999999,
      });
    });

    await materializeRecurringPayrollObligations(
      f.db,
      SALON,
      EMPLOYEE,
      MONTH
    );

    const state = f.snapshot();

    assert.equal(state.recurring.length, 2);
    assert.equal(state.obligations.length, 1);
    assert.equal(state.installments.length, 1);
    assert.equal(state.installments[0].amount_halalas, 12500);
  });
});

test('R11 materialization rejects unknown concurrent payroll status', async () => {
  await withFixture(async f => {
    await inspectConcurrentMutation(
      f,
      sqlite => sqlite.prepare(`
        INSERT INTO payroll_entries
          (id, salon_id, employee_id, payroll_month, status)
        VALUES (?, ?, ?, ?, ?)
      `).run(
        'unknown-status-payroll',
        SALON,
        EMPLOYEE,
        MONTH,
        'unexpected-status'
      ),
      'unknown_payroll_status'
    );
  });
});


// A2.11-R14 transaction preparation tests

async function prepareTransaction(f, data = {}) {
  const before = f.snapshot();
  const writes = f.stats.writes;
  const batches = f.stats.batches;

  const result = await preparePayrollObligationTransaction(
    f.db,
    SALON,
    {
      employeeId: EMPLOYEE,
      payrollMonth: MONTH,
      deductions: [],
      ...data,
    }
  );

  assert.deepEqual(f.snapshot(), before);
  assert.equal(f.stats.writes, writes);
  assert.equal(f.stats.batches, batches);

  return result;
}

function financialIdentity(items) {
  return items.map(item => ({
    id: item.id,
    amountHalalas: item.amountHalalas,
  })).sort((a, b) =>
    String(a.id).localeCompare(String(b.id))
  );
}

test('R14 empty preparation performs no writes', async () => {
  await withFixture(async f => {
    const result = await prepareTransaction(f);

    assert.equal(result.obligationDeductions.length, 0);
    assert.equal(result.obligationDeductionHalalas, 0);
    assert.equal(result.recurring.statements.length, 0);
    assert.ok(result.evidenceGuard.length > 0);
    assert.ok(result.statements.length > 0);

    f.execute(result.statements);

    assert.equal(f.snapshot().obligations.length, 0);
    assert.equal(f.snapshot().installments.length, 0);
  });
});

test('R14 recurring preparation preserves exact financial amount', async () => {
  await withFixture(async f => {
    f.addRecurring({ amount: 12500 });

    const result = await prepareTransaction(f);

    assert.equal(result.obligationDeductions.length, 1);
    assert.equal(result.obligationDeductionHalalas, 12500);
    assert.equal(result.recurring.statements.length, 2);

    f.execute(result.statements);

    const state = f.snapshot();

    assert.equal(state.obligations.length, 1);
    assert.equal(state.installments.length, 1);
    assert.equal(state.installments[0].amount_halalas, 12500);
  });
});

test('R14 predicted deductions match persisted deductions', async () => {
  await withFixture(async f => {
    f.addRecurring({ amount: 12500 });

    const result = await prepareTransaction(f);

    f.execute(result.statements);

    const persisted = await listPayrollObligationDeductions(
      f.db,
      SALON,
      {
        employeeId: EMPLOYEE,
        payrollMonth: MONTH,
      }
    );

    assert.deepEqual(
      financialIdentity(result.obligationDeductions),
      financialIdentity(persisted)
    );
  });
});

test('R14 multiple recurring deductions preserve exact total', async () => {
  await withFixture(async f => {
    f.addRecurring({ id: 'recurring-a', amount: 12500 });
    f.addRecurring({ id: 'recurring-b', amount: 7500 });

    const result = await prepareTransaction(f);

    assert.equal(result.obligationDeductions.length, 2);
    assert.equal(result.obligationDeductionHalalas, 20000);

    f.execute(result.statements);

    assert.equal(
      f.snapshot().installments.reduce(
        (sum, row) => sum + row.amount_halalas,
        0
      ),
      20000
    );
  });
});

test('R14 preserves independent manual deductions', async () => {
  await withFixture(async f => {
    f.addRecurring();

    const manual = {
      id: 'manual-a',
      source: 'manual',
      label: 'Manual deduction',
      amountHalalas: 3000,
    };

    const result = await prepareTransaction(f, {
      deductions: [manual],
    });

    assert.equal(result.deductions.length, 2);
    assert.deepEqual(result.deductions[0], manual);
    assert.equal(result.obligationDeductionHalalas, 12500);
  });
});

test('R14 removes previously submitted canonical obligation duplicates', async () => {
  await withFixture(async f => {
    f.addRecurring();

    const first = await prepareTransaction(f);

    const second = await prepareTransaction(f, {
      deductions: first.deductions,
    });

    assert.equal(second.deductions.length, 1);
    assert.equal(second.obligationDeductionHalalas, 12500);

    assert.deepEqual(
      financialIdentity(first.deductions),
      financialIdentity(second.deductions)
    );
  });
});

test('R14 existing materialized obligation is not counted twice', async () => {
  await withFixture(async f => {
    f.addRecurring();

    const first = await prepareTransaction(f);
    f.execute(first.statements);

    const before = f.snapshot();
    const second = await prepareTransaction(f);

    assert.equal(second.obligationDeductions.length, 1);
    assert.equal(second.obligationDeductionHalalas, 12500);

    f.execute(second.statements);

    assert.deepEqual(f.snapshot(), before);
  });
});

test('R14 excludes unrelated employees and salons', async () => {
  await withFixture(async f => {
    f.addRecurring();

    f.addRecurring({
      id: 'other-employee',
      employeeId: 'employee-b',
      amount: 999999,
    });

    f.addRecurring({
      id: 'other-salon',
      salonId: 'salon-b',
      amount: 999999,
    });

    const result = await prepareTransaction(f);

    assert.equal(result.obligationDeductions.length, 1);
    assert.equal(result.obligationDeductionHalalas, 12500);
  });
});

test('R14 rejects changed recurring amount before transaction', async () => {
  await withFixture(async f => {
    f.addRecurring();

    const result = await prepareTransaction(f);

    f.sqlite.prepare(`
      UPDATE employee_recurring_deductions
      SET amount_halalas = 30000
      WHERE id = ?
    `).run('recurring-a');

    const before = f.snapshot();

    assert.throws(
      () => f.execute(result.statements),
      /malformed JSON/i
    );

    assert.deepEqual(f.snapshot(), before);
  });
});

test('R14 rejects new recurring source after empty preparation', async () => {
  await withFixture(async f => {
    const result = await prepareTransaction(f);

    f.addRecurring();

    const before = f.snapshot();

    assert.throws(
      () => f.execute(result.statements),
      /malformed JSON/i
    );

    assert.deepEqual(f.snapshot(), before);
  });
});

test('R14 rolls back all mutations when installment insertion fails', async () => {
  await withFixture(async f => {
    f.addRecurring();

    const result = await prepareTransaction(f);
    const before = f.snapshot();

    f.sqlite.exec(`
      CREATE TRIGGER r14_reject_installment
      BEFORE INSERT ON employee_payroll_obligation_installments
      BEGIN
        SELECT RAISE(ABORT, 'R14_INSTALLMENT_FAILURE');
      END;
    `);

    assert.throws(
      () => f.execute(result.statements),
      /R14_INSTALLMENT_FAILURE/
    );

    assert.deepEqual(f.snapshot(), before);
  });
});

test('R14 prepared transaction is immutable', async () => {
  await withFixture(async f => {
    f.addRecurring();

    const result = await prepareTransaction(f);

    assert.ok(Object.isFrozen(result));
    assert.ok(Object.isFrozen(result.deductions));
    assert.ok(Object.isFrozen(result.obligationDeductions));
    assert.ok(Object.isFrozen(result.obligationDeductions[0]));
    assert.ok(Object.isFrozen(result.statements));
    assert.ok(Object.isFrozen(result.evidenceGuard));
    assert.ok(Object.isFrozen(result.recurring));

    assert.throws(() => {
      result.obligationDeductions[0].amountHalalas = 999999;
    }, TypeError);
  });
});
// A2.11-R17 existing obligation concurrency diagnostics

async function diagnoseExistingObligationMutation(
  f,
  scenario,
  mutate
) {
  f.addRecurring({ amount: 12500 });

  const initial = await prepareTransaction(f);

  f.execute(initial.statements);

  const prepared = await prepareTransaction(f);

  assert.equal(
    prepared.obligationDeductionHalalas,
    12500
  );

  const state = f.snapshot();

  assert.equal(state.obligations.length, 1);
  assert.equal(state.installments.length, 1);

  mutate(
    f.sqlite,
    state.obligations[0],
    state.installments[0]
  );

  const beforeExecution = f.snapshot();

  let rejected = false;
  let rejection = null;

  try {
    f.execute(prepared.statements);
  } catch (error) {
    rejected = true;
    rejection = String(error.message || error);
  }

  const afterExecution = f.snapshot();

  const current = await listPayrollObligationDeductions(
    f.db,
    SALON,
    {
      employeeId: EMPLOYEE,
      payrollMonth: MONTH,
    }
  );

  const currentTotal = current.reduce(
    (sum, item) => sum + Number(item.amountHalalas || 0),
    0
  );

  console.log(
    'R17_DIAGNOSTIC ' +
    JSON.stringify({
      scenario,
      rejected,
      rejection,
      preparedTotal: prepared.obligationDeductionHalalas,
      currentTotal,
      preparedItems: financialIdentity(
        prepared.obligationDeductions
      ),
      currentItems: financialIdentity(current),
      transactionChangedState:
        JSON.stringify(beforeExecution) !==
        JSON.stringify(afterExecution),
      beforeExecution,
      afterExecution,
    })
  );

  if (rejected) {
    assert.deepEqual(
      afterExecution,
      beforeExecution,
      'Rejected transaction must preserve database state'
    );
  }
}

const r17Scenarios = [
  [
    'existing_installment_amount_changed',
    (sqlite, parent, child) => {
      sqlite.prepare(`
        UPDATE employee_payroll_obligation_installments
        SET amount_halalas = 25000
        WHERE id = ?
      `).run(child.id);
    },
  ],
  [
    'existing_installment_cancelled',
    (sqlite, parent, child) => {
      sqlite.prepare(`
        UPDATE employee_payroll_obligation_installments
        SET status = 'cancelled'
        WHERE id = ?
      `).run(child.id);
    },
  ],
  [
    'existing_installment_deferred',
    (sqlite, parent, child) => {
      sqlite.prepare(`
        UPDATE employee_payroll_obligation_installments
        SET status = 'deferred'
        WHERE id = ?
      `).run(child.id);
    },
  ],
  [
    'existing_installment_month_changed',
    (sqlite, parent, child) => {
      sqlite.prepare(`
        UPDATE employee_payroll_obligation_installments
        SET target_payroll_month = '2027-01'
        WHERE id = ?
      `).run(child.id);
    },
  ],
  [
    'existing_parent_cancelled',
    (sqlite, parent) => {
      sqlite.prepare(`
        UPDATE employee_payroll_obligations
        SET status = 'cancelled'
        WHERE id = ?
      `).run(parent.id);
    },
  ],
  [
    'existing_parent_remaining_changed',
    (sqlite, parent) => {
      sqlite.prepare(`
        UPDATE employee_payroll_obligations
        SET remaining_amount_halalas = 5000
        WHERE id = ?
      `).run(parent.id);
    },
  ],
  [
    'existing_parent_consent_removed',
    (sqlite, parent) => {
      sqlite.prepare(`
        UPDATE employee_payroll_obligations
        SET written_consent_reference = NULL
        WHERE id = ?
      `).run(parent.id);
    },
  ],
  [
    'existing_parent_evidence_changed',
    (sqlite, parent) => {
      sqlite.prepare(`
        UPDATE employee_payroll_obligations
        SET evidence_reference = 'changed-evidence'
        WHERE id = ?
      `).run(parent.id);
    },
  ],
  [
    'existing_parent_classification_changed',
    (sqlite, parent) => {
      sqlite.prepare(`
        UPDATE employee_payroll_obligations
        SET labor_deduction_class = 'judicial_order'
        WHERE id = ?
      `).run(parent.id);
    },
  ],
  [
    'existing_installment_deleted',
    (sqlite, parent, child) => {
      sqlite.prepare(`
        DELETE FROM employee_payroll_obligation_installments
        WHERE id = ?
      `).run(child.id);
    },
  ],
];

for (const [scenario, mutate] of r17Scenarios) {
  test(`R17 diagnostic: ${scenario}`, async () => {
    await withFixture(async f => {
      await diagnoseExistingObligationMutation(
        f,
        scenario,
        mutate
      );
    });
  });
}
