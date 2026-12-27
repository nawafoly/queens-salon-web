import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

import {
  buildAtomicPayrollDraftUpdate,
  prepareAtomicPayrollApprovalDraft,
  createPayrollPreparationReadOnlyDb,
  buildPayrollApprovalRowGuard,
} from './core/repositories/payroll.js';

const source = readFileSync(
  new URL('./core/repositories/payroll.js', import.meta.url),
  'utf8',
);

const match = source.match(
  /const PAYROLL_ENTRY_MUTATION_COLUMNS\s*=\s*(\[[\s\S]*?\])\s*;/
);

assert.ok(match, 'Canonical mutation columns must exist');

const columns = JSON.parse(
  match[1].replace(/'/g, '"').replace(/,\s*\]/g, ']')
);

assert.ok(columns.length > 10);
assert.equal(new Set(columns).size, columns.length);

for (const column of columns) {
  assert.match(column, /^[a-z_][a-z0-9_]*$/);
}

function fixture() {
  const db = new DatabaseSync(':memory:');

  const schemaColumns = [...new Set([
    ...columns,
    'id',
    'salon_id',
    'employee_id',
    'payroll_month',
    'status',
    'updated_at',
    'net_salary_halalas',
    'base_salary_halalas',
  ])];

  db.exec(`
    CREATE TABLE payroll_entries (
      ${schemaColumns.map(column =>
        column === 'id'
          ? 'id TEXT PRIMARY KEY'
          : `${column}`
      ).join(', ')}
    );
  `);

  const row = Object.fromEntries(
    schemaColumns.map(column => [column, null])
  );

  Object.assign(row, {
    id: 'payroll-1',
    salon_id: 'main',
    employee_id: 'employee-1',
    payroll_month: '2026-08',
    status: 'draft',
    updated_at: '2026-12-27T10:00:00.000Z',
    net_salary_halalas: 250000,
    base_salary_halalas: 300000,
  });

  db.prepare(`
    INSERT INTO payroll_entries (
      ${schemaColumns.join(', ')}
    ) VALUES (
      ${schemaColumns.map(() => '?').join(', ')}
    )
  `).run(...schemaColumns.map(column => row[column]));

  const read = () => {
    const value = db.prepare(
      'SELECT * FROM payroll_entries WHERE id = ?'
    ).get(row.id);

    return value ? { ...value } : null;
  };

  const original = read();

  const calculated = {
    ...original,
    net_salary_halalas: 270000,
    base_salary_halalas: 320000,
    updated_at: '2026-12-27T11:00:00.000Z',
  };

  const execute = (statement) =>
    db.prepare(statement.sql).run(...statement.params);

  return {
    db,
    original,
    calculated,
    read,
    execute,
  };
}

function scenario(name, callback) {
  test(name, () => {
    const f = fixture();

    try {
      callback(f);
    } finally {
      f.db.close();
    }
  });
}

scenario('atomic draft preparation does not write', f => {
  const statement = buildAtomicPayrollDraftUpdate(
    f.original,
    f.calculated,
  );

  assert.match(statement.sql, /^\s*UPDATE payroll_entries/i);
  assert.doesNotMatch(statement.sql, /\bINSERT\b/i);
  assert.deepEqual(f.read(), f.original);
});

scenario('valid atomic draft update changes exactly one row', f => {
  const result = f.execute(
    buildAtomicPayrollDraftUpdate(f.original, f.calculated)
  );

  assert.equal(Number(result.changes), 1);
  assert.equal(f.read().net_salary_halalas, 270000);
  assert.equal(f.read().base_salary_halalas, 320000);
  assert.equal(f.read().status, 'draft');
});

scenario('concurrent salary mutation cannot be overwritten', f => {
  const statement = buildAtomicPayrollDraftUpdate(
    f.original,
    f.calculated,
  );

  f.db.exec(`
    UPDATE payroll_entries
    SET net_salary_halalas = 290000
    WHERE id = 'payroll-1'
  `);

  const concurrent = f.read();

  assert.equal(Number(f.execute(statement).changes), 0);
  assert.deepEqual(f.read(), concurrent);
});

scenario('concurrent timestamp mutation blocks stale update', f => {
  const statement = buildAtomicPayrollDraftUpdate(
    f.original,
    f.calculated,
  );

  f.db.exec(`
    UPDATE payroll_entries
    SET updated_at = '2026-12-27T12:00:00.000Z'
    WHERE id = 'payroll-1'
  `);

  const concurrent = f.read();

  assert.equal(Number(f.execute(statement).changes), 0);
  assert.deepEqual(f.read(), concurrent);
});

for (const status of ['approved', 'paid']) {
  scenario(`concurrent ${status} transition is protected`, f => {
    const statement = buildAtomicPayrollDraftUpdate(
      f.original,
      f.calculated,
    );

    f.db.prepare(`
      UPDATE payroll_entries SET status = ?
      WHERE id = 'payroll-1'
    `).run(status);

    const locked = f.read();

    assert.equal(Number(f.execute(statement).changes), 0);
    assert.deepEqual(f.read(), locked);
  });

  scenario(`${status} source cannot prepare a draft update`, f => {
    assert.throws(() =>
      buildAtomicPayrollDraftUpdate(
        { ...f.original, status },
        { ...f.calculated, status },
      )
    );
  });
}

scenario('deleted payroll cannot be recreated by atomic update', f => {
  const statement = buildAtomicPayrollDraftUpdate(
    f.original,
    f.calculated,
  );

  f.db.exec('DELETE FROM payroll_entries');

  assert.equal(Number(f.execute(statement).changes), 0);
  assert.equal(f.read(), null);
});

for (const field of [
  'id',
  'salon_id',
  'employee_id',
  'payroll_month',
  'status',
]) {
  scenario(`identity or status mutation rejected: ${field}`, f => {
    assert.throws(() =>
      buildAtomicPayrollDraftUpdate(
        f.original,
        {
          ...f.calculated,
          [field]: 'different-value',
        },
      )
    );

    assert.deepEqual(f.read(), f.original);
  });
}

scenario('reviewed payroll can be recalculated without changing status', f => {
  f.db.exec(`
    UPDATE payroll_entries SET status = 'reviewed'
    WHERE id = 'payroll-1'
  `);

  const original = f.read();

  const calculated = {
    ...original,
    net_salary_halalas: 280000,
  };

  assert.equal(Number(f.execute(
    buildAtomicPayrollDraftUpdate(original, calculated)
  ).changes), 1);

  assert.equal(f.read().status, 'reviewed');
  assert.equal(f.read().net_salary_halalas, 280000);
});

scenario('second competing update cannot overwrite first update', f => {
  const first = buildAtomicPayrollDraftUpdate(
    f.original,
    f.calculated,
  );

  const second = buildAtomicPayrollDraftUpdate(
    f.original,
    {
      ...f.calculated,
      net_salary_halalas: 290000,
    },
  );

  assert.equal(Number(f.execute(first).changes), 1);
  assert.equal(Number(f.execute(second).changes), 0);
  assert.equal(f.read().net_salary_halalas, 270000);
});

scenario('transaction rollback restores entire original draft', f => {
  const statement = buildAtomicPayrollDraftUpdate(
    f.original,
    f.calculated,
  );

  f.db.exec('BEGIN');

  try {
    assert.equal(Number(f.execute(statement).changes), 1);

    assert.throws(() => {
      f.db.exec(`
        INSERT INTO payroll_entries (id)
        VALUES ('payroll-1')
      `);
    });

  } finally {
    f.db.exec('ROLLBACK');
  }

  assert.deepEqual(f.read(), f.original);
});

scenario('canonical approval guard is preserved', f => {
  const guard = buildPayrollApprovalRowGuard(f.original);

  const statement = buildAtomicPayrollDraftUpdate(
    f.original,
    f.calculated,
  );

  assert.ok(statement.sql.includes(guard.sql));

  assert.deepEqual(
    statement.params.slice(-guard.params.length),
    guard.params,
  );
});

scenario('approval preparation requires a preview result', f => {
  assert.throws(() =>
    prepareAtomicPayrollApprovalDraft(
      f.original,
      f.calculated,
    )
  );

  assert.deepEqual(f.read(), f.original);
});

scenario('approval preparation returns guarded mutation without writing', f => {
  const prepared = prepareAtomicPayrollApprovalDraft(
    f.original,
    { ...f.calculated, preview: true },
  );

  assert.deepEqual(prepared.originalRow, f.original);
  assert.deepEqual(prepared.calculatedRow, f.calculated);
  assert.equal(prepared.calculatedRow.preview, undefined);
  assert.deepEqual(f.read(), f.original);

  assert.equal(
    Number(f.execute(prepared.mutation).changes),
    1,
  );

  assert.equal(f.read().net_salary_halalas, 270000);
});

scenario('approval preparation rejects incomplete calculation', f => {
  const calculated = {
    ...f.calculated,
    preview: true,
  };

  delete calculated.net_salary_halalas;

  assert.throws(() =>
    prepareAtomicPayrollApprovalDraft(
      f.original,
      calculated,
    )
  );

  assert.deepEqual(f.read(), f.original);
});

scenario('approval preparation protects immutable mutation plan', f => {
  const prepared = prepareAtomicPayrollApprovalDraft(
    f.original,
    { ...f.calculated, preview: true },
  );

  assert.ok(Object.isFrozen(prepared));
  assert.ok(Object.isFrozen(prepared.originalRow));
  assert.ok(Object.isFrozen(prepared.calculatedRow));
  assert.ok(Object.isFrozen(prepared.mutation));
  assert.ok(Object.isFrozen(prepared.mutation.params));

  assert.throws(() => {
    prepared.calculatedRow.net_salary_halalas = 1;
  });

  assert.throws(() => {
    prepared.mutation.params[0] = 'tampered';
  });

  assert.deepEqual(f.read(), f.original);
});

scenario('prepared approval cannot overwrite a newer draft', f => {
  const prepared = prepareAtomicPayrollApprovalDraft(
    f.original,
    { ...f.calculated, preview: true },
  );

  f.db.exec(`
    UPDATE payroll_entries
    SET net_salary_halalas = 310000
    WHERE id = 'payroll-1'
  `);

  const current = f.read();

  assert.equal(
    Number(f.execute(prepared.mutation).changes),
    0,
  );

  assert.deepEqual(f.read(), current);
});

scenario('prepared approval rolls back with transaction failure', f => {
  const prepared = prepareAtomicPayrollApprovalDraft(
    f.original,
    { ...f.calculated, preview: true },
  );

  f.db.exec('BEGIN');

  try {
    assert.equal(
      Number(f.execute(prepared.mutation).changes),
      1,
    );

    assert.throws(() => {
      f.db.exec(`
        INSERT INTO payroll_entries (id)
        VALUES ('payroll-1')
      `);
    });
  } finally {
    f.db.exec('ROLLBACK');
  }

  assert.deepEqual(f.read(), f.original);
});


function readOnlyFixture() {
  const sqlite = new DatabaseSync(':memory:');

  sqlite.exec(`
    CREATE TABLE financial_state (
      id TEXT PRIMARY KEY,
      amount INTEGER NOT NULL
    );

    INSERT INTO financial_state
    VALUES ('salary', 300000);
  `);

  function wrap(sql, params = []) {
    return {
      bind(...values) {
        return wrap(sql, values);
      },
      async first(column) {
        const row = sqlite.prepare(sql).get(...params);

        if (!row) return null;

        return column ? row[column] : { ...row };
      },
      async all() {
        return {
          results: sqlite.prepare(sql).all(...params)
            .map(row => ({ ...row })),
        };
      },
      async raw() {
        return sqlite.prepare(sql).all(...params)
          .map(row => Object.values(row));
      },
      async run() {
        return sqlite.prepare(sql).run(...params);
      },
    };
  }

  const db = {
    prepare(sql) {
      return wrap(sql);
    },
    exec(sql) {
      return sqlite.exec(sql);
    },
  };

  return {
    sqlite,
    db: createPayrollPreparationReadOnlyDb(db),
    amount() {
      return sqlite.prepare(`
        SELECT amount
        FROM financial_state
        WHERE id = 'salary'
      `).get().amount;
    },
  };
}

test('preparation database permits bound canonical reads', async () => {
  const f = readOnlyFixture();

  try {
    const row = await f.db.prepare(`
      SELECT amount
      FROM financial_state
      WHERE id = ?
    `).bind('salary').first();

    assert.equal(row.amount, 300000);
    assert.equal(f.amount(), 300000);
  } finally {
    f.sqlite.close();
  }
});

test('preparation database supports read result collections', async () => {
  const f = readOnlyFixture();

  try {
    const result = await f.db.prepare(
      'SELECT amount FROM financial_state'
    ).all();

    assert.deepEqual(result.results, [
      { amount: 300000 },
    ]);
  } finally {
    f.sqlite.close();
  }
});

for (const sql of [
  'UPDATE financial_state SET amount = 1',
  'DELETE FROM financial_state',
  "INSERT INTO financial_state VALUES ('other', 1)",
  'DROP TABLE financial_state',
  'ALTER TABLE financial_state ADD COLUMN changed TEXT',
  'PRAGMA writable_schema = ON',
  'REPLACE INTO financial_state VALUES (1, 1)',
  'SELECT 1; DELETE FROM financial_state',
  'WITH x AS (SELECT 1) DELETE FROM financial_state',
  '/* hidden */ UPDATE financial_state SET amount = 1',
]) {
  test(`preparation database blocks unsafe SQL: ${sql}`, () => {
    const f = readOnlyFixture();

    try {
      assert.throws(() => f.db.prepare(sql));
      assert.equal(f.amount(), 300000);
    } finally {
      f.sqlite.close();
    }
  });
}

test('preparation database blocks statement execution through run', () => {
  const f = readOnlyFixture();

  try {
    assert.throws(() =>
      f.db.prepare(
        'SELECT amount FROM financial_state'
      ).run()
    );

    assert.equal(f.amount(), 300000);
  } finally {
    f.sqlite.close();
  }
});

test('preparation database blocks batch execution', () => {
  const f = readOnlyFixture();

  try {
    assert.throws(() => f.db.batch([]));
    assert.equal(f.amount(), 300000);
  } finally {
    f.sqlite.close();
  }
});

test('preparation database blocks direct exec', () => {
  const f = readOnlyFixture();

  try {
    assert.throws(() =>
      f.db.exec('DELETE FROM financial_state')
    );

    assert.equal(f.amount(), 300000);
  } finally {
    f.sqlite.close();
  }
});

test('preparation database cannot expose mutable underlying connection', () => {
  const f = readOnlyFixture();

  try {
    assert.ok(Object.isFrozen(f.db));

    const statement = f.db.prepare(
      'SELECT amount FROM financial_state'
    );

    assert.ok(Object.isFrozen(statement));
    assert.equal(statement.db, undefined);
    assert.equal(f.db.db, undefined);

    assert.throws(() => {
      f.db.exec = () => {};
    });

    assert.equal(f.amount(), 300000);
  } finally {
    f.sqlite.close();
  }
});
