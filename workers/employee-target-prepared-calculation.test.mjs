import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  calculatePreparedTargetSummaries,
  calculateTargetSummaries,
} from './core/repositories/employee-targets.js';

const source = readFileSync(
  new URL(
    './core/repositories/employee-targets.js',
    import.meta.url
  ),
  'utf8'
);

const start = source.indexOf(
  'export async function calculatePreparedTargetSummaries('
);

const end = source.indexOf(
  'export async function calculateTargetSummaries(',
  start
);

assert.ok(start >= 0);
assert.ok(end > start);

const body = source.slice(start, end);

test('prepared and existing calculation paths are available', () => {
  assert.equal(
    typeof calculatePreparedTargetSummaries,
    'function'
  );

  assert.equal(
    typeof calculateTargetSummaries,
    'function'
  );
});

test('generated evidence is prepared only once', () => {
  const calls = body.match(
    /await prepareEmployeeTargetLedgerForPeriod\s*\(/g
  );

  assert.equal(calls?.length, 1);
});

test('prepared calculation reads persisted ledger', () => {
  assert.match(
    body,
    /await ledgerForPeriod\s*\(/
  );
});

test('prepared calculation merges generated and persisted evidence', () => {
  assert.match(
    body,
    /mergePreparedTargetLedger\s*\(\s*persistedRows,\s*prepared\.rows/
  );
});

test('prepared calculation uses the canonical summary engine', () => {
  assert.match(
    body,
    /await calculateTargetSummariesFromLedger\s*\(/
  );

  assert.match(
    body,
    /prepared\.identityIndex,\s*mergedRows/
  );
});

test('mutation uses the same generated evidence', () => {
  assert.match(
    body,
    /prepareEmployeeTargetLedgerMutation\s*\(\s*prepared\.rows,\s*\[prepared\.removal\]/
  );
});

test('prepared calculation does not directly execute writes', () => {
  assert.doesNotMatch(
    body,
    /\b(?:dbRun|dbBatch|insertLedgerRows|rebuildEmployeeTargetLedgerForPeriod)\s*\(/
  );

  assert.doesNotMatch(
    body,
    /\.(?:run|batch|exec)\s*\(/
  );
});

test('calculation and mutation are returned together', () => {
  assert.match(
    body,
    /return Object\.freeze\s*\(\s*\{\s*calculation,\s*mutation,/
  );
});

test('prepared calculation propagates database read failure without attempting writes', async () => {
  const failure = new Error('ISOLATED_TARGET_READ_FAILURE');

  let reads = 0;
  let writes = 0;

  const rejectRead = async () => {
    reads++;
    throw failure;
  };

  const rejectWrite = async () => {
    writes++;
    throw new Error('UNEXPECTED_FINANCIAL_WRITE');
  };

  const statement = {
    bind() {
      return this;
    },
    first: rejectRead,
    all: rejectRead,
    raw: rejectRead,
    run: rejectWrite,
  };

  const db = {
    prepare(sql) {
      assert.match(sql.trim(), /^SELECT\b/i);
      return statement;
    },
    batch: rejectWrite,
    exec: rejectWrite,
  };

  await assert.rejects(
    calculatePreparedTargetSummaries(
      db,
      'isolated-test-salon',
      {
        payrollMonth: '2026-08',
        payroll_month: '2026-08',
        periodId: 'isolated-test-period',
        period_id: 'isolated-test-period',
      }
    ),
    error => error === failure
  );

  assert.ok(reads > 0);
  assert.equal(writes, 0);
});
