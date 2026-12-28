import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildExistingPayrollObligationEvidenceGuard,
} from './core/repositories/payroll-obligations.js';

const empty = () => ({
  salonId: 'salon-a',
  employeeId: 'employee-a',
  payrollMonth: '2026-09',
  obligations: [],
  installments: [],
});

test('R18 empty evidence creates a scoped count guard', () => {
  const statements =
    buildExistingPayrollObligationEvidenceGuard(empty());

  assert.equal(statements.length, 2);

  assert.deepEqual(
    statements[0].params,
    ['salon-a', 'salon-a', 'employee-a', '2026-09', 0]
  );

  assert.match(
    statements[0].sql,
    /PAYROLL_EXISTING_OBLIGATION_EVIDENCE_CONFLICT/
  );
});

test('R18 guard statements and parameters are immutable', () => {
  const statements =
    buildExistingPayrollObligationEvidenceGuard(empty());

  assert.ok(Object.isFrozen(statements));
  assert.ok(Object.isFrozen(statements[0]));
  assert.ok(Object.isFrozen(statements[0].params));
});

for (const [name, patch] of [
  ['missing salon', { salonId: '' }],
  ['missing employee', { employeeId: '' }],
  ['invalid month', { payrollMonth: '2026-13' }],
  ['invalid obligations', { obligations: null }],
  ['invalid installments', { installments: null }],
  ['incomplete parent', { obligations: [{ id: 'a' }] }],
  ['incomplete child', { installments: [{ id: 'a' }] }],
]) {
  test(`R18 rejects ${name}`, () => {
    assert.throws(() =>
      buildExistingPayrollObligationEvidenceGuard({
        ...empty(),
        ...patch,
      })
    );
  });
}


// A2.11-R19 transactional evidence protection

function createEvidenceFixture() {
  const sqlite = new DatabaseSync(':memory:');

  const parent = {
    id: 'obligation-a',
    salon_id: 'salon-a',
    employee_id: 'employee-a',
    recurring_deduction_id: null,
    obligation_kind: 'other',
    source_type: 'manual',
    source_ref: null,
    original_payroll_month: '2026-09',
    original_amount_halalas: 12500,
    remaining_amount_halalas: 12500,
    status: 'scheduled',
    reason: 'Original reason',
    note: 'Original note',
    created_by_uid: 'actor-a',
    created_by_email: 'actor@example.test',
    created_at: '2026-09-01T00:00:00.000Z',
    updated_at: '2026-09-01T00:00:00.000Z',
    labor_deduction_class: null,
    written_consent_reference: 'consent-a',
    court_order_reference: null,
    judicial_monthly_cap_bps: null,
    evidence_reference: 'evidence-a',
    compliance_classification_reason: null,
    compliance_classified_by_uid: null,
    compliance_classified_by_email: null,
    compliance_classified_at: null,
  };

  const child = {
    id: 'installment-a',
    salon_id: 'salon-a',
    obligation_id: 'obligation-a',
    sequence_no: 1,
    target_payroll_month: '2026-09',
    amount_halalas: 12500,
    status: 'scheduled',
    decision_reason: 'Original decision',
    note: 'Original note',
    created_by_uid: 'actor-a',
    created_by_email: 'actor@example.test',
    created_at: '2026-09-01T00:00:00.000Z',
    updated_at: '2026-09-01T00:00:00.000Z',
    applied_payroll_entry_id: null,
    applied_at: null,
  };

  function createTable(table, row) {
    const columns = Object.keys(row).map(key => {
      if (key === 'id') return 'id TEXT PRIMARY KEY';

      const integer =
        key.endsWith('_halalas') ||
        key.endsWith('_bps') ||
        key === 'sequence_no';

      return `${key} ${integer ? 'INTEGER' : 'TEXT'}`;
    });

    sqlite.exec(
      `CREATE TABLE ${table} (${columns.join(', ')})`
    );
  }

  function insert(table, row) {
    const keys = Object.keys(row);

    sqlite.prepare(`
      INSERT INTO ${table}
      (${keys.join(', ')})
      VALUES (${keys.map(() => '?').join(', ')})
    `).run(...keys.map(key => row[key]));
  }

  createTable('employee_payroll_obligations', parent);

  createTable(
    'employee_payroll_obligation_installments',
    child
  );

  sqlite.exec(`
    CREATE TABLE financial_writes (
      id TEXT PRIMARY KEY,
      amount_halalas INTEGER NOT NULL
    )
  `);

  insert('employee_payroll_obligations', parent);

  insert(
    'employee_payroll_obligation_installments',
    child
  );

  function snapshot() {
    return {
      obligations: sqlite.prepare(`
        SELECT *
        FROM employee_payroll_obligations
        ORDER BY id
      `).all(),

      installments: sqlite.prepare(`
        SELECT *
        FROM employee_payroll_obligation_installments
        ORDER BY id
      `).all(),

      financialWrites: sqlite.prepare(`
        SELECT *
        FROM financial_writes
        ORDER BY id
      `).all(),
    };
  }

  function prepareEvidence() {
    const current = snapshot();

    const obligations = current.obligations.filter(
      row =>
        row.salon_id === 'salon-a' &&
        row.employee_id === 'employee-a'
    );

    const parentIds = new Set(
      obligations.map(row => row.id)
    );

    const installments = current.installments.filter(
      row =>
        row.salon_id === 'salon-a' &&
        row.target_payroll_month === '2026-09' &&
        parentIds.has(row.obligation_id)
    );

    const usedParents = new Set(
      installments.map(row => row.obligation_id)
    );

    return buildExistingPayrollObligationEvidenceGuard({
      salonId: 'salon-a',
      employeeId: 'employee-a',
      payrollMonth: '2026-09',
      obligations: obligations.filter(
        row => usedParents.has(row.id)
      ),
      installments,
    });
  }

  function execute(statements) {
    sqlite.exec('BEGIN');

    try {
      sqlite.prepare(`
        INSERT INTO financial_writes
        VALUES ('before-guard', 12500)
      `).run();

      for (const statement of statements) {
        sqlite.prepare(statement.sql)
          .all(...statement.params);
      }

      sqlite.prepare(`
        INSERT INTO financial_writes
        VALUES ('after-guard', 12500)
      `).run();

      sqlite.exec('COMMIT');
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    sqlite,
    parent,
    child,
    insert,
    snapshot,
    prepareEvidence,
    execute,
  };
}

const parentTable = 'employee_payroll_obligations';

const childTable =
  'employee_payroll_obligation_installments';

const scenarios = [
  [
    'installment amount changed',
    `UPDATE ${childTable}
     SET amount_halalas = 25000`,
  ],
  [
    'installment cancelled',
    `UPDATE ${childTable}
     SET status = 'cancelled'`,
  ],
  [
    'installment deferred',
    `UPDATE ${childTable}
     SET status = 'deferred'`,
  ],
  [
    'installment month changed',
    `UPDATE ${childTable}
     SET target_payroll_month = '2027-01'`,
  ],
  [
    'parent cancelled',
    `UPDATE ${parentTable}
     SET status = 'cancelled'`,
  ],
  [
    'parent balance changed',
    `UPDATE ${parentTable}
     SET remaining_amount_halalas = 5000`,
  ],
  [
    'written consent removed',
    `UPDATE ${parentTable}
     SET written_consent_reference = NULL`,
  ],
  [
    'legal evidence changed',
    `UPDATE ${parentTable}
     SET evidence_reference = 'changed'`,
  ],
  [
    'legal classification changed',
    `UPDATE ${parentTable}
     SET labor_deduction_class = 'judicial_order'`,
  ],
  [
    'installment deleted',
    `DELETE FROM ${childTable}`,
  ],
  [
    'parent deleted',
    `DELETE FROM ${parentTable}`,
  ],
  [
    'court order changed',
    `UPDATE ${parentTable}
     SET court_order_reference = 'court-b'`,
  ],
  [
    'judicial cap changed',
    `UPDATE ${parentTable}
     SET judicial_monthly_cap_bps = 2500`,
  ],
  [
    'installment linked to another payroll',
    `UPDATE ${childTable}
     SET applied_payroll_entry_id = 'payroll-b'`,
  ],
  [
    'installment sequence changed',
    `UPDATE ${childTable}
     SET sequence_no = 2`,
  ],
  [
    'parent employee changed',
    `UPDATE ${parentTable}
     SET employee_id = 'employee-b'`,
  ],
  [
    'parent salon changed',
    `UPDATE ${parentTable}
     SET salon_id = 'salon-b'`,
  ],
];

for (const [name, sql] of scenarios) {
  test(`R19 rejects ${name} and rolls back`, () => {
    const f = createEvidenceFixture();

    try {
      const statements = f.prepareEvidence();

      assert.equal(statements.length, 4);

      const original = f.snapshot();

      f.sqlite.exec(sql);

      const concurrentState = f.snapshot();

      assert.notDeepEqual(
        concurrentState,
        original,
        'Mutation must actually change evidence'
      );

      assert.throws(
        () => f.execute(statements),
        /malformed JSON/i
      );

      assert.deepEqual(
        f.snapshot(),
        concurrentState,
        'Rejected transaction must preserve concurrent state'
      );

      assert.equal(
        f.snapshot().financialWrites.length,
        0,
        'No financial writes may survive'
      );

      console.log(`R19 PROTECTED: ${name}`);
    } finally {
      f.sqlite.close();
    }
  });
}

test('R19 unchanged evidence permits transaction', () => {
  const f = createEvidenceFixture();

  try {
    f.execute(f.prepareEvidence());

    assert.equal(
      f.snapshot().financialWrites.length,
      2
    );
  } finally {
    f.sqlite.close();
  }
});

test('R19 rejects newly added installment', () => {
  const f = createEvidenceFixture();

  try {
    const statements = f.prepareEvidence();

    f.insert(childTable, {
      ...f.child,
      id: 'installment-b',
      sequence_no: 2,
    });

    const before = f.snapshot();

    assert.throws(
      () => f.execute(statements),
      /malformed JSON/i
    );

    assert.deepEqual(f.snapshot(), before);
  } finally {
    f.sqlite.close();
  }
});

test('R19 rejects replacement with identical row count', () => {
  const f = createEvidenceFixture();

  try {
    const statements = f.prepareEvidence();

    f.sqlite.exec(`DELETE FROM ${childTable}`);

    f.insert(childTable, {
      ...f.child,
      id: 'replacement-installment',
    });

    const before = f.snapshot();

    assert.throws(
      () => f.execute(statements),
      /malformed JSON/i
    );

    assert.deepEqual(f.snapshot(), before);
  } finally {
    f.sqlite.close();
  }
});

test('R19 empty evidence rejects new financial obligation', () => {
  const f = createEvidenceFixture();

  try {
    f.sqlite.exec(`DELETE FROM ${childTable}`);
    f.sqlite.exec(`DELETE FROM ${parentTable}`);

    const statements = f.prepareEvidence();

    assert.equal(statements.length, 2);

    f.insert(parentTable, f.parent);
    f.insert(childTable, f.child);

    const before = f.snapshot();

    assert.throws(
      () => f.execute(statements),
      /malformed JSON/i
    );

    assert.deepEqual(f.snapshot(), before);
  } finally {
    f.sqlite.close();
  }
});

test('R19 unrelated employee does not block transaction', () => {
  const f = createEvidenceFixture();

  try {
    const statements = f.prepareEvidence();

    f.insert(parentTable, {
      ...f.parent,
      id: 'obligation-b',
      employee_id: 'employee-b',
    });

    f.insert(childTable, {
      ...f.child,
      id: 'installment-b',
      obligation_id: 'obligation-b',
    });

    f.execute(statements);

    assert.equal(
      f.snapshot().financialWrites.length,
      2
    );
  } finally {
    f.sqlite.close();
  }
});

test('R19 unrelated salon does not block transaction', () => {
  const f = createEvidenceFixture();

  try {
    const statements = f.prepareEvidence();

    f.insert(parentTable, {
      ...f.parent,
      id: 'obligation-b',
      salon_id: 'salon-b',
    });

    f.insert(childTable, {
      ...f.child,
      id: 'installment-b',
      salon_id: 'salon-b',
      obligation_id: 'obligation-b',
    });

    f.execute(statements);

    assert.equal(
      f.snapshot().financialWrites.length,
      2
    );
  } finally {
    f.sqlite.close();
  }
});

test('R19 unrelated month does not block transaction', () => {
  const f = createEvidenceFixture();

  try {
    const statements = f.prepareEvidence();

    f.insert(childTable, {
      ...f.child,
      id: 'installment-future',
      sequence_no: 2,
      target_payroll_month: '2027-01',
    });

    f.execute(statements);

    assert.equal(
      f.snapshot().financialWrites.length,
      2
    );
  } finally {
    f.sqlite.close();
  }
});


test('R23.1 empty evidence rejects newly inserted recurring parent without installments', () => {
  const f = createEvidenceFixture();

  try {
    f.sqlite.exec(`DELETE FROM ${childTable}`);
    f.sqlite.exec(`DELETE FROM ${parentTable}`);

    const empty = f.prepareEvidence();

    assert.equal(empty.length, 2);

    f.insert(parentTable, {
      ...f.parent,
      recurring_deduction_id: 'r231-recurring-parent',
    });

    const before = f.snapshot();

    assert.throws(
      () => f.execute(empty),
      /malformed JSON/i
    );

    assert.deepEqual(f.snapshot(), before);
    assert.equal(f.snapshot().financialWrites.length, 0);
  } finally {
    f.sqlite.close();
  }
});

test('R23.1 parent-only evidence permits unchanged recurring obligation', () => {
  const f = createEvidenceFixture();

  try {
    f.sqlite.exec(`DELETE FROM ${childTable}`);
    f.sqlite.exec(`DELETE FROM ${parentTable}`);

    const parent = {
      ...f.parent,
      recurring_deduction_id: 'r231-recurring-parent',
    };

    f.insert(parentTable, parent);

    const statements = buildExistingPayrollObligationEvidenceGuard({
      salonId: parent.salon_id,
      employeeId: parent.employee_id,
      payrollMonth: parent.original_payroll_month,
      obligations: [parent],
      installments: [],
    });

    assert.equal(statements.length, 3);

    f.execute(statements);

    assert.equal(f.snapshot().financialWrites.length, 2);
  } finally {
    f.sqlite.close();
  }
});

test('R23.1 parent-only evidence rejects deleted recurring obligation', () => {
  const f = createEvidenceFixture();

  try {
    f.sqlite.exec(`DELETE FROM ${childTable}`);
    f.sqlite.exec(`DELETE FROM ${parentTable}`);

    const parent = {
      ...f.parent,
      recurring_deduction_id: 'r231-recurring-parent',
    };

    f.insert(parentTable, parent);

    const statements = buildExistingPayrollObligationEvidenceGuard({
      salonId: parent.salon_id,
      employeeId: parent.employee_id,
      payrollMonth: parent.original_payroll_month,
      obligations: [parent],
      installments: [],
    });

    f.sqlite.exec(`DELETE FROM ${parentTable}`);

    const before = f.snapshot();

    assert.throws(
      () => f.execute(statements),
      /malformed JSON/i
    );

    assert.deepEqual(f.snapshot(), before);
    assert.equal(f.snapshot().financialWrites.length, 0);
  } finally {
    f.sqlite.close();
  }
});

test('R23.1 parent-only evidence rejects changed remaining balance', () => {
  const f = createEvidenceFixture();

  try {
    f.sqlite.exec(`DELETE FROM ${childTable}`);
    f.sqlite.exec(`DELETE FROM ${parentTable}`);

    const parent = {
      ...f.parent,
      recurring_deduction_id: 'r231-recurring-parent',
    };

    f.insert(parentTable, parent);

    const statements = buildExistingPayrollObligationEvidenceGuard({
      salonId: parent.salon_id,
      employeeId: parent.employee_id,
      payrollMonth: parent.original_payroll_month,
      obligations: [parent],
      installments: [],
    });

    f.sqlite.exec(`
      UPDATE ${parentTable}
         SET remaining_amount_halalas = remaining_amount_halalas - 1
    `);

    const before = f.snapshot();

    assert.throws(
      () => f.execute(statements),
      /malformed JSON/i
    );

    assert.deepEqual(f.snapshot(), before);
    assert.equal(f.snapshot().financialWrites.length, 0);
  } finally {
    f.sqlite.close();
  }
});

test('R23.1 unrelated recurring parent does not block empty evidence', () => {
  const f = createEvidenceFixture();

  try {
    f.sqlite.exec(`DELETE FROM ${childTable}`);
    f.sqlite.exec(`DELETE FROM ${parentTable}`);

    const statements = f.prepareEvidence();

    f.insert(parentTable, {
      ...f.parent,
      employee_id: 'r231-unrelated-employee',
      recurring_deduction_id: 'r231-unrelated-recurring',
    });

    f.execute(statements);

    assert.equal(f.snapshot().financialWrites.length, 2);
  } finally {
    f.sqlite.close();
  }
});
