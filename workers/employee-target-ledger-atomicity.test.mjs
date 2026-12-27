import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const source = readFileSync(
  new URL('./core/repositories/employee-targets.js', import.meta.url),
  'utf8'
);

function createDatabase() {
  const db = new DatabaseSync(':memory:');

  db.exec(`
    CREATE TABLE employee_target_ledger (
      id TEXT PRIMARY KEY,
      salon_id TEXT NOT NULL,
      transaction_type TEXT NOT NULL,
      performed_at TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK(amount >= 0)
    );

    INSERT INTO employee_target_ledger VALUES
      ('original', 'main', 'service_completed', '2026-08-10', 5000),
      ('other-salon', 'other', 'service_completed', '2026-08-10', 7000),
      ('other-month', 'main', 'service_completed', '2026-09-10', 9000),
      ('manual', 'main', 'manual_adjustment', '2026-08-10', 3000);
  `);

  return db;
}

function snapshot(db) {
  return db.prepare(`
    SELECT *
    FROM employee_target_ledger
    ORDER BY id
  `).all();
}

const removal = `
  DELETE FROM employee_target_ledger
  WHERE salon_id = ?
    AND transaction_type IN (
      'service_completed',
      'service_refund',
      'package_session',
      'reversal'
    )
    AND SUBSTR(performed_at, 1, 10) >= ?
    AND SUBSTR(performed_at, 1, 10) <= ?
`;

function removePeriod(db) {
  return db.prepare(removal).run(
    'main',
    '2026-08-01',
    '2026-08-31'
  );
}

function insertRow(db, id, amount) {
  return db.prepare(`
    INSERT INTO employee_target_ledger
    VALUES (?, 'main', 'service_completed', '2026-08-15', ?)
  `).run(id, amount);
}

function atomic(db, callback) {
  db.exec('BEGIN');

  try {
    callback();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

test('ledger preparation precedes persisted rebuild', () => {
  assert.match(
    source,
    /async function prepareEmployeeTargetLedgerForPeriod\s*\(/
  );

  assert.match(
    source,
    /const prepared = await prepareEmployeeTargetLedgerForPeriod\s*\(/
  );

  assert.match(
    source,
    /insertLedgerRows\s*\(\s*db,\s*prepared\.rows,\s*\[prepared\.removal\]\s*\)/
  );
});

test('failed insertion restores the entire original ledger', () => {
  const db = createDatabase();

  try {
    const before = snapshot(db);

    assert.throws(() => {
      atomic(db, () => {
        removePeriod(db);
        insertRow(db, 'replacement', 10000);
        insertRow(db, 'invalid', -1);
      });
    });

    assert.deepEqual(snapshot(db), before);
  } finally {
    db.close();
  }
});

test('empty rebuild removes only the selected generated rows', () => {
  const db = createDatabase();

  try {
    atomic(db, () => removePeriod(db));

    assert.deepEqual(
      snapshot(db).map(row => row.id),
      ['manual', 'other-month', 'other-salon']
    );
  } finally {
    db.close();
  }
});

test('successful rebuild preserves other tenants and periods', () => {
  const db = createDatabase();

  try {
    atomic(db, () => {
      removePeriod(db);
      insertRow(db, 'replacement', 12000);
    });

    const rows = snapshot(db);

    assert.equal(rows.length, 4);

    assert.equal(
      rows.find(row => row.id === 'replacement').amount,
      12000
    );

    assert.equal(
      rows.find(row => row.id === 'other-salon').amount,
      7000
    );

    assert.equal(
      rows.find(row => row.id === 'other-month').amount,
      9000
    );

    assert.equal(
      rows.find(row => row.id === 'manual').amount,
      3000
    );

    assert.equal(
      rows.some(row => row.id === 'original'),
      false
    );
  } finally {
    db.close();
  }
});

test('duplicate identity failure restores all original rows', () => {
  const db = createDatabase();

  try {
    const before = snapshot(db);

    assert.throws(() => {
      atomic(db, () => {
        removePeriod(db);
        insertRow(db, 'other-salon', 15000);
      });
    });

    assert.deepEqual(snapshot(db), before);
  } finally {
    db.close();
  }
});

test('repeated replacement does not duplicate generated sales', () => {
  const db = createDatabase();

  try {
    for (let i = 0; i < 3; i++) {
      atomic(db, () => {
        removePeriod(db);
        insertRow(db, 'replacement', 12000);
      });
    }

    const rows = snapshot(db);

    assert.equal(rows.length, 4);

    assert.equal(
      rows.filter(row => row.id === 'replacement').length,
      1
    );
  } finally {
    db.close();
  }
});
