import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import {
  buildTargetSummaryEvidenceGuard as build,
} from './core/repositories/employee-targets.js';

const salonId = 'salon-test';

const row = {
  id: 'summary-test',
  salon_id: salonId,
  employee_id: 'employee-test',
  payroll_period_id: 'period-test',
  payroll_month: '2026-09',
  period_start: '2026-09-01',
  period_end: '2026-09-30',
  plan_id: 'plan-test',
  plan_snapshot_json: '{}',
  total_eligible_services: 150000,
  total_refunds: 10000,
  net_target_amount: 140000,
  achieved_tier_id: null,
  achieved_tier_snapshot_json: null,
  earned_bonus_amount: 15000,
  status: 'open',
  approved_at: null,
  approved_by_uid: null,
  payroll_entry_id: 'payroll-test',
  created_at: '2026-09-01T00:00:00Z',
  updated_at: '2026-09-30T00:00:00Z',
};

const columns = Object.keys(row);

function prepared(existing = row) {
  return {
    row: { ...row },
    existing: existing === null ? null : { ...existing },
    identity: {
      employeeId: row.employee_id,
      periodId: row.payroll_period_id,
      payrollMonth: row.payroll_month,
      periodStart: row.period_start,
      periodEnd: row.period_end,
    },
  };
}

function fixture(initial = [row]) {
  const db = new DatabaseSync(':memory:');

  db.exec(`
    CREATE TABLE employee_target_period_summaries (
      ${columns.map(column =>
        column === 'id'
          ? 'id TEXT PRIMARY KEY'
          : column
      ).join(', ')}
    );

    CREATE TABLE financial_guard (
      matches INTEGER NOT NULL CHECK(matches = 1)
    );

    CREATE TABLE financial_state (
      amount INTEGER NOT NULL
    );

    INSERT INTO financial_state VALUES (100);
  `);

  const insert = db.prepare(`
    INSERT INTO employee_target_period_summaries
      (${columns.join(', ')})
    VALUES (${columns.map(() => '?').join(', ')})
  `);

  for (const record of initial) {
    insert.run(...columns.map(column => record[column]));
  }

  return {
    db,

    insert(record) {
      insert.run(...columns.map(column => record[column]));
    },

    matches(guard) {
      return db.prepare(
        `SELECT CASE WHEN (${guard.sql})
          THEN 1 ELSE 0 END AS matched`
      ).get(...guard.params).matched;
    },
  };
}

function reject(fn) {
  assert.throws(fn, {
    code: 'core_payroll:target_evidence_incomplete',
  });
}

test('unchanged summary permits transaction', () => {
  const f = fixture();
  try {
    assert.equal(f.matches(build(prepared(), salonId)), 1);
  } finally {
    f.db.close();
  }
});

test('new summary permits insertion only when absent', () => {
  const f = fixture([]);
  try {
    assert.equal(f.matches(build(prepared(null), salonId)), 1);
  } finally {
    f.db.close();
  }
});

test('concurrent summary creation invalidates preparation', () => {
  const f = fixture([]);
  try {
    const guard = build(prepared(null), salonId);
    f.insert(row);
    assert.equal(f.matches(guard), 0);
  } finally {
    f.db.close();
  }
});

test('concurrent creation with another ID is detected', () => {
  const f = fixture([{ ...row, id: 'another-id' }]);
  try {
    assert.equal(f.matches(build(prepared(null), salonId)), 0);
  } finally {
    f.db.close();
  }
});

test('legacy null-period summary conflicts with new creation', () => {
  const f = fixture([{
    ...row,
    id: 'legacy-summary',
    payroll_period_id: null,
  }]);

  try {
    assert.equal(f.matches(build(prepared(null), salonId)), 0);
  } finally {
    f.db.close();
  }
});

test('deleted summary cannot be silently recreated', () => {
  const f = fixture([]);
  try {
    assert.equal(f.matches(build(prepared(), salonId)), 0);
  } finally {
    f.db.close();
  }
});

for (const [column, value] of [
  ['earned_bonus_amount', 25000],
  ['total_eligible_services', 200000],
  ['total_refunds', 30000],
  ['net_target_amount', 120000],
  ['plan_snapshot_json', '{"changed":true}'],
  ['achieved_tier_id', 'new-tier'],
  ['updated_at', '2026-10-01T00:00:00Z'],
  ['payroll_entry_id', 'another-payroll'],
  ['status', 'posted_to_payroll'],
  ['approved_by_uid', 'another-actor'],
  ['approved_at', '2026-10-01T00:00:00Z'],
  ['created_at', '2026-08-01T00:00:00Z'],
  ['employee_id', 'another-employee'],
  ['salon_id', 'another-salon'],
  ['payroll_month', '2026-10'],
]) {
  test(`concurrent mutation rejected: ${column}`, () => {
    const f = fixture();

    try {
      const guard = build(prepared(), salonId);

      f.db.prepare(
        `UPDATE employee_target_period_summaries
            SET ${column} = ?
          WHERE id = ?`
      ).run(value, row.id);

      assert.equal(f.matches(guard), 0);
    } finally {
      f.db.close();
    }
  });
}

test('ambiguous existing summary invalidates preparation', () => {
  const f = fixture([
    row,
    { ...row, id: 'duplicate-summary' },
  ]);

  try {
    assert.equal(f.matches(build(prepared(), salonId)), 0);
  } finally {
    f.db.close();
  }
});

test('another tenant does not interfere', () => {
  const f = fixture([
    row,
    {
      ...row,
      id: 'other-summary',
      salon_id: 'another-salon',
    },
  ]);

  try {
    assert.equal(f.matches(build(prepared(), salonId)), 1);
  } finally {
    f.db.close();
  }
});

test('another period does not interfere', () => {
  const f = fixture([
    row,
    {
      ...row,
      id: 'other-period-summary',
      payroll_period_id: 'other-period',
      payroll_month: '2026-10',
      period_start: '2026-10-01',
      period_end: '2026-10-31',
    },
  ]);

  try {
    assert.equal(f.matches(build(prepared(), salonId)), 1);
  } finally {
    f.db.close();
  }
});

test('existing posted summary cannot prepare a new mutation', () => {
  reject(() => build(
    prepared({ ...row, status: 'posted_to_payroll' }),
    salonId
  ));
});

test('existing approved summary cannot prepare a new mutation', () => {
  reject(() => build(
    prepared({ ...row, status: 'approved' }),
    salonId
  ));
});

test('under-review summary remains eligible for guarded mutation', () => {
  const existing = { ...row, status: 'under_review' };
  const f = fixture([existing]);

  try {
    assert.equal(
      f.matches(build(prepared(existing), salonId)),
      1
    );
  } finally {
    f.db.close();
  }
});

test('incomplete evidence fails closed', () => {
  const input = prepared();
  delete input.existing.updated_at;

  reject(() => build(input, salonId));
});

test('foreign tenant evidence fails closed', () => {
  reject(() => build(prepared(), 'another-salon'));
});

test('guard parameters are immutable and isolated', () => {
  const input = prepared();
  const guard = build(input, salonId);

  assert.ok(Object.isFrozen(guard));
  assert.ok(Object.isFrozen(guard.params));

  input.existing.earned_bonus_amount = 99999;

  const f = fixture();

  try {
    assert.equal(f.matches(guard), 1);
  } finally {
    f.db.close();
  }
});

test('stale evidence rolls back preceding financial writes', () => {
  const f = fixture();
  const guard = build(prepared(), salonId);

  try {
    f.db.exec(`
      UPDATE employee_target_period_summaries
         SET earned_bonus_amount = 99999
    `);

    f.db.exec('BEGIN');

    try {
      f.db.exec('UPDATE financial_state SET amount = 500');

      assert.throws(() => {
        f.db.prepare(`
          INSERT INTO financial_guard
          VALUES (
            CASE WHEN (${guard.sql})
              THEN 1 ELSE 0 END
          )
        `).run(...guard.params);
      });
    } finally {
      f.db.exec('ROLLBACK');
    }

    assert.equal(
      f.db.prepare('SELECT amount FROM financial_state').get().amount,
      100
    );

    assert.equal(
      f.db.prepare('SELECT COUNT(*) AS n FROM financial_guard').get().n,
      0
    );
  } finally {
    f.db.close();
  }
});

test('valid evidence allows atomic financial commit', () => {
  const f = fixture();
  const guard = build(prepared(), salonId);

  try {
    f.db.exec('BEGIN');

    f.db.prepare(`
      INSERT INTO financial_guard
      VALUES (
        CASE WHEN (${guard.sql})
          THEN 1 ELSE 0 END
      )
    `).run(...guard.params);

    f.db.exec('UPDATE financial_state SET amount = 500');
    f.db.exec('COMMIT');

    assert.equal(
      f.db.prepare('SELECT amount FROM financial_state').get().amount,
      500
    );
  } finally {
    f.db.close();
  }
});
