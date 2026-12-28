import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import {
  buildD1SafePayrollDraftPlan,
  prepareAtomicPayrollApprovalDraft,
  buildPayrollApprovalRowGuard,
} from './core/repositories/payroll.js';

const source = readFileSync(
  new URL('./core/repositories/payroll.js', import.meta.url),
  'utf8',
);

const declaration = source.match(
  /const PAYROLL_ENTRY_MUTATION_COLUMNS\s*=\s*\[([\s\S]*?)\];/
);

assert.ok(declaration, 'Payroll column declaration missing');

const columns = Array.from(
  declaration[1].matchAll(/'([a-z_]+)'/g),
  match => match[1],
);

assert.equal(columns.length, 64);
assert.equal(new Set(columns).size, columns.length);

function fixtureRow(overrides = {}) {
  const row = Object.fromEntries(
    columns.map((column, index) => [
      column,
      index % 5 === 0 ? null : `value-${index}`,
    ])
  );

  return {
    ...row,
    id: 'payroll-a',
    salon_id: 'salon-a',
    employee_id: 'employee-a',
    payroll_month: '2026-09',
    status: 'draft',
    base_salary_halalas: 300000,
    net_salary_halalas: 275000,
    created_at: '2026-09-01T00:00:00.000Z',
    updated_at: '2026-09-30T00:00:00.000Z',
    ...overrides,
  };
}

function calculatedRow(original) {
  return {
    ...original,
    base_salary_halalas: 350000,
    net_salary_halalas: 325000,
    updated_at: '2026-10-01T00:00:00.000Z',
  };
}

function createDatabase() {
  const db = new DatabaseSync(':memory:');

  db.exec(`
    CREATE TABLE payroll_entries (
      ${columns.map(column => `"${column}"`).join(', ')},
      PRIMARY KEY (salon_id, id)
    );

    CREATE TABLE payroll_approval_transaction_guards (
      id TEXT PRIMARY KEY,
      salon_id TEXT NOT NULL,
      payroll_entry_id TEXT NOT NULL,
      transition_matches INTEGER NOT NULL
        CHECK (transition_matches = 1)
    );
  `);

  return db;
}

function insertRow(db, row) {
  db.prepare(`
    INSERT INTO payroll_entries (
      ${columns.join(', ')}
    ) VALUES (
      ${columns.map(() => '?').join(', ')}
    )
  `).run(...columns.map(column => row[column]));
}

function readRows(db) {
  return db.prepare(`
    SELECT * FROM payroll_entries
    ORDER BY salon_id, id
  `).all().map(row => ({ ...row }));
}

function readGuards(db) {
  return db.prepare(`
    SELECT * FROM payroll_approval_transaction_guards
    ORDER BY id
  `).all().map(row => ({ ...row }));
}

function executeStatement(db, statement) {
  assert.ok(statement.params.length <= 100);
  assert.equal(
    (statement.sql.match(/\?/g) || []).length,
    statement.params.length,
  );

  return db.prepare(statement.sql).run(
    ...statement.params
  );
}

function executePlan(db, plan, options = {}) {
  db.exec('BEGIN IMMEDIATE');

  try {
    executeStatement(db, plan.evidence);

    const mutation = executeStatement(
      db,
      plan.mutation,
    );

    assert.equal(Number(mutation.changes), 1);

    if (options.failAfterMutation) {
      throw new Error('INJECTED_LATE_FAILURE');
    }

    db.prepare(`
      DELETE FROM payroll_approval_transaction_guards
      WHERE id = ?
        AND salon_id = ?
        AND payroll_entry_id = ?
    `).run(
      plan.evidence.params[0],
      plan.evidence.params[1],
      plan.evidence.params[2],
    );

    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

test('D1 safe draft plan contains bounded immutable statements', () => {
  const original = fixtureRow();
  const calculated = calculatedRow(original);

  const plan = buildD1SafePayrollDraftPlan(
    original,
    calculated,
    'guard-a',
  );

  assert.ok(Object.isFrozen(plan));

  for (const statement of [
    plan.evidence,
    plan.mutation,
  ]) {
    assert.ok(Object.isFrozen(statement));
    assert.ok(Object.isFrozen(statement.params));
    assert.ok(statement.params.length <= 100);

    assert.equal(
      (statement.sql.match(/\?/g) || []).length,
      statement.params.length,
    );
  }

  const guard = buildPayrollApprovalRowGuard(original);

  assert.equal(guard.params.length, 64);
  assert.equal(
    (guard.sql.match(/\bIS\s+\?/g) || []).length,
    64,
  );

  assert.deepEqual(
    plan.evidence.params.slice(-64),
    guard.params,
  );

  assert.match(
    plan.mutation.sql,
    /transition_matches\s*=\s*1/,
  );
});

test('D1 safe draft plan updates canonical financial values and cleans evidence', () => {
  const db = createDatabase();

  try {
    const original = fixtureRow();
    const calculated = calculatedRow(original);

    insertRow(db, original);

    const plan = buildD1SafePayrollDraftPlan(
      original,
      calculated,
      'guard-a',
    );

    executePlan(db, plan);

    const [saved] = readRows(db);

    assert.equal(saved.base_salary_halalas, 350000);
    assert.equal(saved.net_salary_halalas, 325000);
    assert.equal(saved.updated_at, calculated.updated_at);
    assert.equal(saved.created_at, original.created_at);
    assert.equal(saved.status, 'draft');

    assert.deepEqual(readGuards(db), []);
  } finally {
    db.close();
  }
});

for (const column of columns) {
  test(`D1 safe draft plan rejects concurrent mutation of ${column}`, () => {
    const db = createDatabase();

    try {
      const original = fixtureRow();

      insertRow(db, original);

      const plan = buildD1SafePayrollDraftPlan(
        original,
        calculatedRow(original),
        'guard-a',
      );

      const changed = original[column] === null
        ? 'concurrent-value'
        : null;

      db.prepare(`
        UPDATE payroll_entries
        SET "${column}" = ?
        WHERE salon_id = ?
          AND id = ?
      `).run(
        changed,
        original.salon_id,
        original.id,
      );

      const before = readRows(db);

      assert.throws(() => executePlan(db, plan));

      assert.deepEqual(readRows(db), before);
      assert.deepEqual(readGuards(db), []);
    } finally {
      db.close();
    }
  });
}

test('D1 safe draft plan isolates identical payroll IDs across salons', () => {
  const db = createDatabase();

  try {
    const original = fixtureRow();

    const otherSalon = fixtureRow({
      salon_id: 'salon-b',
      base_salary_halalas: 900000,
      net_salary_halalas: 850000,
    });

    insertRow(db, original);
    insertRow(db, otherSalon);

    const plan = buildD1SafePayrollDraftPlan(
      original,
      calculatedRow(original),
      'guard-a',
    );

    executePlan(db, plan);

    const rows = readRows(db);

    assert.equal(rows[0].net_salary_halalas, 325000);
    assert.deepEqual(rows[1], otherSalon);
    assert.deepEqual(readGuards(db), []);
  } finally {
    db.close();
  }
});

test('D1 safe draft plan rolls back mutation and evidence on late failure', () => {
  const db = createDatabase();

  try {
    const original = fixtureRow();

    insertRow(db, original);

    const before = readRows(db);

    const plan = buildD1SafePayrollDraftPlan(
      original,
      calculatedRow(original),
      'guard-a',
    );

    assert.throws(
      () => executePlan(db, plan, {
        failAfterMutation: true,
      }),
      /INJECTED_LATE_FAILURE/,
    );

    assert.deepEqual(readRows(db), before);
    assert.deepEqual(readGuards(db), []);
  } finally {
    db.close();
  }
});

test('D1 safe draft plan rejects deleted payroll', () => {
  const db = createDatabase();

  try {
    const original = fixtureRow();

    const plan = buildD1SafePayrollDraftPlan(
      original,
      calculatedRow(original),
      'guard-a',
    );

    assert.throws(() => executePlan(db, plan));

    assert.deepEqual(readRows(db), []);
    assert.deepEqual(readGuards(db), []);
  } finally {
    db.close();
  }
});

for (const status of ['approved', 'paid']) {
  test(`D1 safe draft plan rejects ${status} payroll`, () => {
    const db = createDatabase();

    try {
      const original = fixtureRow();

      insertRow(db, original);

      const plan = buildD1SafePayrollDraftPlan(
        original,
        calculatedRow(original),
        'guard-a',
      );

      db.prepare(`
        UPDATE payroll_entries
        SET status = ?
        WHERE salon_id = ?
          AND id = ?
      `).run(
        status,
        original.salon_id,
        original.id,
      );

      const before = readRows(db);

      assert.throws(() => executePlan(db, plan));

      assert.deepEqual(readRows(db), before);
      assert.deepEqual(readGuards(db), []);
    } finally {
      db.close();
    }
  });
}

test('D1 safe draft plan cannot replay stale financial evidence', () => {
  const db = createDatabase();

  try {
    const original = fixtureRow();

    insertRow(db, original);

    const plan = buildD1SafePayrollDraftPlan(
      original,
      calculatedRow(original),
      'guard-a',
    );

    executePlan(db, plan);

    const before = readRows(db);

    assert.throws(() => executePlan(db, plan));

    assert.deepEqual(readRows(db), before);
    assert.deepEqual(readGuards(db), []);
  } finally {
    db.close();
  }
});

test('D1 safe draft plan rejects missing evidence fields', () => {
  const original = fixtureRow();
  const calculated = calculatedRow(original);

  delete original.net_salary_halalas;

  assert.throws(() => buildD1SafePayrollDraftPlan(
    original,
    calculated,
    'guard-a',
  ));
});

test('D1 safe draft plan rejects invalid transaction identity', () => {
  const original = fixtureRow();

  for (const guardId of [null, '', '   ', 123]) {
    assert.throws(() => buildD1SafePayrollDraftPlan(
      original,
      calculatedRow(original),
      guardId,
    ));
  }
});

test('D1 safe draft plan rejects mismatched payroll identity', () => {
  const original = fixtureRow();

  for (const field of [
    'id',
    'salon_id',
    'employee_id',
    'payroll_month',
    'status',
  ]) {
    assert.throws(() => buildD1SafePayrollDraftPlan(
      original,
      {
        ...calculatedRow(original),
        [field]: 'invalid-identity',
      },
      'guard-a',
    ));
  }
});

test('row-only preparation preserves calculated evidence without legacy SQL', () => {
  const original = fixtureRow();

  const calculated = {
    ...calculatedRow(original),
    preview: true,
  };

  const prepared = prepareAtomicPayrollApprovalDraft(
    original,
    calculated,
    { rowOnly: true },
  );

  const compatibility = prepareAtomicPayrollApprovalDraft(
    original,
    calculated,
  );

  assert.equal(prepared.mutation, null);
  assert.ok(compatibility.mutation);

  assert.deepEqual(
    prepared.calculatedRow,
    compatibility.calculatedRow,
  );

  assert.deepEqual(
    prepared.originalRow,
    compatibility.originalRow,
  );

  assert.ok(Object.isFrozen(prepared));
  assert.ok(Object.isFrozen(prepared.originalRow));
  assert.ok(Object.isFrozen(prepared.calculatedRow));

  assert.equal(
    Object.hasOwn(prepared.calculatedRow, 'preview'),
    false,
  );

  const plan = buildD1SafePayrollDraftPlan(
    prepared.originalRow,
    prepared.calculatedRow,
    'row-only-guard',
  );

  const db = createDatabase();

  try {
    insertRow(db, original);
    executePlan(db, plan);

    assert.equal(
      readRows(db)[0].net_salary_halalas,
      325000,
    );

    assert.deepEqual(readGuards(db), []);
  } finally {
    db.close();
  }
});

test('row-only preparation rejects non-preview input', () => {
  const original = fixtureRow();

  assert.throws(() => prepareAtomicPayrollApprovalDraft(
    original,
    calculatedRow(original),
    { rowOnly: true },
  ));
});

test('row-only preparation rejects incomplete calculated evidence', () => {
  const original = fixtureRow();

  const calculated = {
    ...calculatedRow(original),
    preview: true,
  };

  delete calculated.net_salary_halalas;

  assert.throws(() => prepareAtomicPayrollApprovalDraft(
    original,
    calculated,
    { rowOnly: true },
  ));
});

test('row-only preparation rejects mismatched payroll identity', () => {
  const original = fixtureRow();

  for (const field of [
    'id',
    'salon_id',
    'employee_id',
    'payroll_month',
    'status',
  ]) {
    assert.throws(() => prepareAtomicPayrollApprovalDraft(
      original,
      {
        ...calculatedRow(original),
        preview: true,
        [field]: 'invalid-identity',
      },
      { rowOnly: true },
    ));
  }
});

test('row-only preparation rejects missing original evidence', () => {
  const original = fixtureRow();

  const calculated = {
    ...calculatedRow(original),
    preview: true,
  };

  delete original.net_salary_halalas;

  assert.throws(() => prepareAtomicPayrollApprovalDraft(
    original,
    calculated,
    { rowOnly: true },
  ));
});

test('row-only preparation rejects locked original payroll', () => {
  for (const status of ['approved', 'paid']) {
    const original = fixtureRow({ status });

    assert.throws(() => prepareAtomicPayrollApprovalDraft(
      original,
      {
        ...calculatedRow(original),
        preview: true,
      },
      { rowOnly: true },
    ));
  }
});
