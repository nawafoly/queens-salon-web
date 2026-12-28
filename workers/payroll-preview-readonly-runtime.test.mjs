import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import {
  createPayrollPreparationReadOnlyDb,
} from './core/repositories/payroll.js';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');

  sqlite.exec(`
    CREATE TABLE payroll_entries (
      id TEXT PRIMARY KEY,
      salon_id TEXT NOT NULL,
      status TEXT NOT NULL,
      net_salary_halalas INTEGER NOT NULL
    );

    INSERT INTO payroll_entries VALUES
      ('payroll-a', 'salon-a', 'draft', 350000),
      ('payroll-b', 'salon-b', 'paid', 420000);
  `);

  const counters = {
    prepare: 0,
    reads: 0,
    writes: 0,
    batches: 0,
    exec: 0,
    dump: 0,
  };

  function prepare(sql, params = []) {
    return {
      bind(...values) {
        return prepare(sql, values);
      },

      async first(column) {
        counters.reads++;
        const row = sqlite.prepare(sql).get(...params) ?? null;
        return column === undefined ? row : row?.[column] ?? null;
      },

      async all() {
        counters.reads++;
        return {
          success: true,
          results: sqlite.prepare(sql).all(...params),
        };
      },

      async run() {
        counters.writes++;
        return sqlite.prepare(sql).run(...params);
      },
    };
  }

  const db = {
    prepare(sql) {
      counters.prepare++;
      return prepare(sql);
    },

    async batch(statements) {
      counters.batches++;
      const results = [];

      for (const statement of statements) {
        results.push(await statement.run());
      }

      return results;
    },

    async exec(sql) {
      counters.exec++;
      sqlite.exec(sql);
    },

    async dump() {
      counters.dump++;
      return new ArrayBuffer(0);
    },
  };

  function snapshot() {
    return sqlite.prepare(
      'SELECT * FROM payroll_entries ORDER BY id'
    ).all();
  }

  function assertNoMutation(before) {
    assert.deepEqual(snapshot(), before);
    assert.equal(counters.writes, 0);
    assert.equal(counters.batches, 0);
    assert.equal(counters.exec, 0);
    assert.equal(counters.dump, 0);
  }

  return {
    sqlite,
    db,
    counters,
    snapshot,
    assertNoMutation,
    readonly: createPayrollPreparationReadOnlyDb(db),
  };
}

test('R41 actual SQLite first read preserves payroll state', async () => {
  const f = fixture();

  try {
    const before = f.snapshot();

    const row = await f.readonly.prepare(
      'SELECT * FROM payroll_entries WHERE id = ?'
    ).bind('payroll-a').first();

    assert.equal(row.status, 'draft');
    assert.equal(row.net_salary_halalas, 350000);
    assert.equal(f.counters.reads, 1);

    f.assertNoMutation(before);
  } finally {
    f.sqlite.close();
  }
});

test('R41 actual SQLite all read preserves payroll state', async () => {
  const f = fixture();

  try {
    const before = f.snapshot();

    const result = await f.readonly.prepare(
      'SELECT * FROM payroll_entries ORDER BY id'
    ).all();

    assert.equal(result.results.length, 2);
    assert.deepEqual(result.results, before);

    f.assertNoMutation(before);
  } finally {
    f.sqlite.close();
  }
});

const prohibited = [
  [
    'INSERT',
    "INSERT INTO payroll_entries VALUES ('x','salon-a','draft',1)",
  ],
  [
    'UPDATE',
    "UPDATE payroll_entries SET net_salary_halalas = 1",
  ],
  [
    'DELETE',
    "DELETE FROM payroll_entries",
  ],
  [
    'REPLACE',
    "REPLACE INTO payroll_entries VALUES ('payroll-a','salon-a','paid',1)",
  ],
  [
    'DROP',
    "DROP TABLE payroll_entries",
  ],
  [
    'ALTER',
    "ALTER TABLE payroll_entries ADD COLUMN injected TEXT",
  ],
  [
    'CREATE',
    "CREATE TABLE injected (id TEXT)",
  ],
  [
    'PRAGMA',
    "PRAGMA user_version = 99",
  ],
  [
    'multiple statements',
    "SELECT * FROM payroll_entries; DELETE FROM payroll_entries",
  ],
  [
    'comment prefix',
    "/* bypass */ UPDATE payroll_entries SET status = 'paid'",
  ],
  [
    'CTE mutation',
    "WITH x AS (SELECT 1) DELETE FROM payroll_entries",
  ],
];

for (const [name, sql] of prohibited) {
  test(`R41 rejects ${name} before underlying database access`, async () => {
    const f = fixture();

    try {
      const before = f.snapshot();

      await assert.rejects(async () => {
        await f.readonly.prepare(sql).run();
      });

      assert.equal(f.counters.prepare, 0);

      f.assertNoMutation(before);
    } finally {
      f.sqlite.close();
    }
  });
}

test('R41 rejects run on a permitted SELECT statement', async () => {
  const f = fixture();

  try {
    const before = f.snapshot();

    await assert.rejects(async () => {
      await f.readonly.prepare(
        'SELECT * FROM payroll_entries'
      ).run();
    });

    f.assertNoMutation(before);
  } finally {
    f.sqlite.close();
  }
});

test('R41 rejects bound statement run', async () => {
  const f = fixture();

  try {
    const before = f.snapshot();

    await assert.rejects(async () => {
      await f.readonly.prepare(
        'SELECT * FROM payroll_entries WHERE id = ?'
      ).bind('payroll-a').run();
    });

    f.assertNoMutation(before);
  } finally {
    f.sqlite.close();
  }
});

test('R41 rejects database batch mutation', async () => {
  const f = fixture();

  try {
    const before = f.snapshot();

    const mutation = f.db.prepare(
      "UPDATE payroll_entries SET status = 'paid'"
    );

    await assert.rejects(async () => {
      await f.readonly.batch([mutation]);
    });

    f.assertNoMutation(before);
  } finally {
    f.sqlite.close();
  }
});

test('R41 rejects database exec mutation', async () => {
  const f = fixture();

  try {
    const before = f.snapshot();

    await assert.rejects(async () => {
      await f.readonly.exec(
        'DELETE FROM payroll_entries'
      );
    });

    f.assertNoMutation(before);
  } finally {
    f.sqlite.close();
  }
});

test('R41 rejects database dump access', async () => {
  const f = fixture();

  try {
    const before = f.snapshot();

    await assert.rejects(async () => {
      await f.readonly.dump();
    });

    f.assertNoMutation(before);
  } finally {
    f.sqlite.close();
  }
});

test('R41 nested read-only boundary preserves legitimate reads', async () => {
  const f = fixture();

  try {
    const before = f.snapshot();

    const nested = createPayrollPreparationReadOnlyDb(
      f.readonly
    );

    const row = await nested.prepare(
      'SELECT * FROM payroll_entries WHERE id = ?'
    ).bind('payroll-b').first();

    assert.equal(row.status, 'paid');
    assert.equal(row.net_salary_halalas, 420000);

    f.assertNoMutation(before);
  } finally {
    f.sqlite.close();
  }
});

test('R41 nested read-only boundary cannot restore mutation access', async () => {
  const f = fixture();

  try {
    const before = f.snapshot();

    const nested = createPayrollPreparationReadOnlyDb(
      f.readonly
    );

    await assert.rejects(async () => {
      await nested.prepare(
        "UPDATE payroll_entries SET status = 'paid'"
      ).run();
    });

    f.assertNoMutation(before);
  } finally {
    f.sqlite.close();
  }
});
