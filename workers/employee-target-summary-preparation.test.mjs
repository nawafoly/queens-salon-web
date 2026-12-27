import test from 'node:test';
import assert from 'node:assert/strict';

import {
  prepareTargetSummarySnapshot,
  upsertTargetSummarySnapshot,
} from './core/repositories/employee-targets.js';

const salonId = 'test-salon';

const summary = {
  employee_id: 'employee-test',
  payroll_period_id: 'period-test',
  payroll_month: '2026-09',
  period_start: '2026-09-01',
  period_end: '2026-09-30',
  total_eligible_services: 150000,
  total_refunds: 10000,
  net_target_amount: 140000,
  earned_bonus_amount: 15000,
};

function readOnlyDb(rows = []) {
  const calls = [];

  return {
    calls,

    prepare(sql) {
      assert.match(sql.trim(), /^SELECT\b/i);

      const statement = {
        bind(...params) {
          calls.push({ sql, params });
          return statement;
        },

        async all() {
          return {
            success: true,
            results: rows,
          };
        },

        async first() {
          return rows[0] ?? null;
        },

        async run() {
          assert.fail('Unexpected financial write');
        },
      };

      return statement;
    },

    async batch() {
      assert.fail('Unexpected batch execution');
    },

    async exec() {
      assert.fail('Unexpected direct execution');
    },
  };
}

test('preparation and persisted execution are exported', () => {
  assert.equal(
    typeof prepareTargetSummarySnapshot,
    'function'
  );

  assert.equal(
    typeof upsertTargetSummarySnapshot,
    'function'
  );
});

test('new summary can be prepared without writes', async () => {
  const db = readOnlyDb();

  const result = await prepareTargetSummarySnapshot(
    db,
    salonId,
    summary
  );

  assert.equal(result.existing, null);
  assert.equal(result.row.salon_id, salonId);
  assert.equal(result.row.employee_id, summary.employee_id);
  assert.equal(result.row.payroll_month, '2026-09');
  assert.equal(result.row.earned_bonus_amount, 15000);
  assert.equal(result.row.status, 'open');
  assert.equal(result.mutation.params.length, 21);
  assert.equal(db.calls.length, 1);
});

test('prepared summary identity is deterministic', async () => {
  const first = await prepareTargetSummarySnapshot(
    readOnlyDb(),
    salonId,
    summary
  );

  const second = await prepareTargetSummarySnapshot(
    readOnlyDb(),
    salonId,
    summary
  );

  assert.equal(first.row.id, second.row.id);
  assert.match(first.row.id, /^target_summary_v2_/);
});

test('different tenants produce different summary identities', async () => {
  const first = await prepareTargetSummarySnapshot(
    readOnlyDb(),
    salonId,
    summary
  );

  const second = await prepareTargetSummarySnapshot(
    readOnlyDb(),
    'other-salon',
    summary
  );

  assert.notEqual(first.row.id, second.row.id);
});

test('existing summary identity and creation time are preserved', async () => {
  const existing = {
    id: 'existing-summary',
    salon_id: salonId,
    employee_id: summary.employee_id,
    created_at: '2026-09-01T00:00:00.000Z',
  };

  const result = await prepareTargetSummarySnapshot(
    readOnlyDb([existing]),
    salonId,
    summary
  );

  assert.equal(result.row.id, existing.id);
  assert.equal(result.row.created_at, existing.created_at);
});

test('existing metadata follows canonical SQL coalesce behavior', async () => {
  const existing = {
    id: 'existing-summary',
    salon_id: salonId,
    employee_id: summary.employee_id,
    created_at: '2026-09-01T00:00:00.000Z',
    approved_at: '2026-10-01T00:00:00.000Z',
    approved_by_uid: 'previous-actor',
    payroll_entry_id: 'existing-payroll',
  };

  const result = await prepareTargetSummarySnapshot(
    readOnlyDb([existing]),
    salonId,
    summary
  );

  assert.equal(
    result.row.approved_at,
    existing.approved_at
  );

  assert.equal(
    result.row.approved_by_uid,
    existing.approved_by_uid
  );

  assert.equal(
    result.row.payroll_entry_id,
    existing.payroll_entry_id
  );
});

test('explicit payroll link takes precedence', async () => {
  const result = await prepareTargetSummarySnapshot(
    readOnlyDb(),
    salonId,
    summary,
    'open',
    {},
    'payroll-test'
  );

  assert.equal(
    result.row.payroll_entry_id,
    'payroll-test'
  );
});

test('approval metadata is prepared without writes', async () => {
  const result = await prepareTargetSummarySnapshot(
    readOnlyDb(),
    salonId,
    summary,
    'approved',
    { uid: 'actor-test' }
  );

  assert.equal(result.row.status, 'approved');
  assert.equal(result.row.approved_by_uid, 'actor-test');
  assert.ok(result.row.approved_at);
});

test('ambiguous summary identity is rejected', async () => {
  await assert.rejects(
    prepareTargetSummarySnapshot(
      readOnlyDb([
        { id: 'summary-a' },
        { id: 'summary-b' },
      ]),
      salonId,
      summary
    ),
    {
      code: 'employee_targets:ambiguous_summary_identity',
    }
  );
});

test('mismatched explicit summary identity is rejected', async () => {
  await assert.rejects(
    prepareTargetSummarySnapshot(
      readOnlyDb([{ id: 'existing-summary' }]),
      salonId,
      { ...summary, id: 'different-summary' }
    ),
    {
      code: 'employee_targets:summary_identity_mismatch',
    }
  );
});

test('reversed period is rejected', async () => {
  await assert.rejects(
    prepareTargetSummarySnapshot(
      readOnlyDb(),
      salonId,
      {
        ...summary,
        period_start: '2026-09-30',
        period_end: '2026-09-01',
      }
    ),
    {
      code: 'employee_targets:invalid_period_range',
    }
  );
});

test('prepared evidence is immutable', async () => {
  const result = await prepareTargetSummarySnapshot(
    readOnlyDb(),
    salonId,
    summary
  );

  for (const value of [
    result,
    result.row,
    result.identity,
    result.mutation,
    result.mutation.params,
  ]) {
    assert.ok(Object.isFrozen(value));
  }
});

test('preparation does not mutate caller data', async () => {
  const input = { ...summary };
  const original = structuredClone(input);

  await prepareTargetSummarySnapshot(
    readOnlyDb(),
    salonId,
    input
  );

  assert.deepEqual(input, original);
});

test('database read failures propagate without financial writes', async () => {
  const failure = new Error('ISOLATED_READ_FAILURE');

  const db = {
    prepare() {
      throw failure;
    },

    batch() {
      assert.fail('Unexpected batch');
    },
  };

  await assert.rejects(
    prepareTargetSummarySnapshot(
      db,
      salonId,
      summary
    ),
    error => error === failure
  );
});
