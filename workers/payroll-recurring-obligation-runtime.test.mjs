import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import {
  prepareRecurringPayrollObligations,
  materializeRecurringPayrollObligations,
} from './core/repositories/payroll-obligations.js';

const SALON = 'salon-a';
const EMPLOYEE = 'employee-a';
const MONTH = '2026-09';

function createFixture(status = null) {
  const sqlite = new DatabaseSync(':memory:');

  const reads = [];
  const writes = [];

  sqlite.exec(`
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
      created_at TEXT NOT NULL
    );
  `);

  if (status !== null) {
    sqlite.prepare(`
      INSERT INTO payroll_entries
      VALUES (?, ?, ?, ?, ?)
    `).run(
      'payroll-a',
      SALON,
      EMPLOYEE,
      MONTH,
      status
    );
  }

  function wrap(sql, params = []) {
    return {
      bind(...values) {
        return wrap(sql, values);
      },

      async all() {
        if (!/^\s*SELECT\b/i.test(sql)) {
          throw new Error('NON_READ_SQL_REJECTED');
        }

        reads.push({
          sql,
          params: [...params],
        });

        return {
          success: true,
          results: sqlite.prepare(sql).all(...params),
        };
      },

      async first(column) {
        const result = await this.all();
        const row = result.results[0] ?? null;

        return column && row
          ? row[column] ?? null
          : row;
      },

      async run() {
        writes.push({
          sql,
          params: [...params],
        });

        throw new Error('UNEXPECTED_WRITE');
      },
    };
  }

  const db = {
    prepare(sql) {
      return wrap(sql);
    },

    async batch(statements) {
      writes.push(...statements);
      throw new Error('UNEXPECTED_BATCH');
    },
  };

  function addRecurring({
    id = 'recurring-a',
    salonId = SALON,
    employeeId = EMPLOYEE,
    status = 'active',
    start = '2026-01',
    end = null,
  } = {}) {
    sqlite.prepare(`
      INSERT INTO employee_recurring_deductions
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      salonId,
      employeeId,
      status,
      start,
      end,
      '2026-01-01T00:00:00.000Z'
    );
  }

  function snapshot() {
    return {
      payroll: sqlite.prepare(`
        SELECT *
        FROM payroll_entries
        ORDER BY id
      `).all(),

      recurring: sqlite.prepare(`
        SELECT *
        FROM employee_recurring_deductions
        ORDER BY id
      `).all(),
    };
  }

  return {
    sqlite,
    db,
    reads,
    writes,
    addRecurring,
    snapshot,
  };
}

const prepare = db =>
  prepareRecurringPayrollObligations(
    db,
    SALON,
    EMPLOYEE,
    MONTH
  );

async function assertEmpty(fixture) {
  const before = fixture.snapshot();

  const result = await prepare(fixture.db);

  assert.equal(result.salonId, SALON);
  assert.equal(result.employeeId, EMPLOYEE);
  assert.equal(result.payrollMonth, MONTH);

  assert.deepEqual(result.recurringRows, []);
  assert.deepEqual(result.statements, []);

  assert.equal(fixture.writes.length, 0);
  assert.deepEqual(fixture.snapshot(), before);

  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.recurringRows));
  assert.ok(Object.isFrozen(result.statements));

  assert.ok(
    fixture.reads.some(
      item => /\bFROM\s+payroll_entries\b/i.test(item.sql)
    )
  );

  assert.ok(
    fixture.reads.some(
      item => /\bFROM\s+employee_recurring_deductions\b/i.test(item.sql)
    )
  );

  return result;
}

test('invalid month rejects before database access', async () => {
  let accesses = 0;

  const db = {
    prepare() {
      accesses++;
      throw new Error('UNEXPECTED_ACCESS');
    },
  };

  await assert.rejects(
    () => prepareRecurringPayrollObligations(
      db,
      SALON,
      EMPLOYEE,
      'invalid'
    )
  );

  assert.equal(accesses, 0);
});

for (const status of [null, 'draft', 'reviewed']) {
  test(`empty preparation: ${status}`, async () => {
    const fixture = createFixture(status);

    try {
      await assertEmpty(fixture);
    } finally {
      fixture.sqlite.close();
    }
  });
}

for (const status of ['approved', 'paid']) {
  test(`locked payroll rejects preparation: ${status}`, async () => {
    const fixture = createFixture(status);

    try {
      const before = fixture.snapshot();

      await assert.rejects(
        () => prepare(fixture.db),
        error => {
          assert.equal(error.status, 409);
          return true;
        }
      );

      assert.equal(fixture.writes.length, 0);
      assert.deepEqual(fixture.snapshot(), before);
    } finally {
      fixture.sqlite.close();
    }
  });
}

const excludedCases = [
  {
    name: 'different salon',
    row: { salonId: 'salon-b' },
  },
  {
    name: 'different employee',
    row: { employeeId: 'employee-b' },
  },
  {
    name: 'inactive recurring deduction',
    row: { status: 'inactive' },
  },
  {
    name: 'cancelled recurring deduction',
    row: { status: 'cancelled' },
  },
  {
    name: 'future recurring deduction',
    row: { start: '2026-10' },
  },
  {
    name: 'expired recurring deduction',
    row: { end: '2026-08' },
  },
];

for (const scenario of excludedCases) {
  test(`canonical SQL excludes ${scenario.name}`, async () => {
    const fixture = createFixture('draft');

    try {
      fixture.addRecurring(scenario.row);

      await assertEmpty(fixture);
    } finally {
      fixture.sqlite.close();
    }
  });
}

test('multiple unrelated deductions cannot leak into payroll', async () => {
  const fixture = createFixture('draft');

  try {
    excludedCases.forEach((scenario, index) => {
      fixture.addRecurring({
        ...scenario.row,
        id: `excluded-${index}`,
      });
    });

    await assertEmpty(fixture);
  } finally {
    fixture.sqlite.close();
  }
});

test('immutable preparation cannot be modified', async () => {
  const fixture = createFixture();

  try {
    const result = await assertEmpty(fixture);

    assert.throws(
      () => result.statements.push({}),
      TypeError
    );

    assert.throws(
      () => result.recurringRows.push({}),
      TypeError
    );

    assert.throws(
      () => { result.payrollMonth = '2026-10'; },
      TypeError
    );
  } finally {
    fixture.sqlite.close();
  }
});

test('legacy materialization preserves empty database state', async () => {
  const fixture = createFixture('draft');

  try {
    const before = fixture.snapshot();

    const result = await materializeRecurringPayrollObligations(
      fixture.db,
      SALON,
      EMPLOYEE,
      MONTH
    );

    assert.deepEqual(result, []);
    assert.equal(fixture.writes.length, 0);
    assert.deepEqual(fixture.snapshot(), before);
  } finally {
    fixture.sqlite.close();
  }
});

test('database failure produces no writes', async () => {
  let writes = 0;

  const db = {
    prepare() {
      throw new Error('ISOLATED_READ_FAILURE');
    },

    async batch() {
      writes++;
    },
  };

  await assert.rejects(
    () => prepare(db),
    /ISOLATED_READ_FAILURE/
  );

  assert.equal(writes, 0);
});
