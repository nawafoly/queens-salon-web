import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  prepareTargetBonusToPayrollData,
  applyTargetBonusToPayrollData,
} from './core/repositories/employee-targets.js';

const source = readFileSync(
  new URL(
    './core/repositories/employee-targets.js',
    import.meta.url
  ),
  'utf8'
);

const start = source.indexOf(
  'export async function prepareTargetBonusToPayrollData('
);

const end = source.indexOf(
  'export async function applyTargetBonusToPayrollData(',
  start
);

const prepared = source.slice(start, end);

test('prepared target bonus is exported', () => {
  assert.equal(
    typeof prepareTargetBonusToPayrollData,
    'function'
  );
});

test('existing persisted target bonus remains exported', () => {
  assert.equal(
    typeof applyTargetBonusToPayrollData,
    'function'
  );
});

test('prepared path uses canonical prepared ledger', () => {
  assert.ok(
    prepared.includes('await calculatePreparedTargetSummaries(')
  );
});

test('prepared path prepares target snapshot', () => {
  assert.ok(
    prepared.includes('await prepareTargetSummarySnapshot(')
  );
});

test('prepared path creates concurrency evidence guard', () => {
  assert.ok(
    prepared.includes('buildTargetSummaryEvidenceGuard(')
  );
});

test('prepared path does not execute direct mutations', () => {
  for (const forbidden of [
    'await dbRun(',
    'await dbBatch(',
    'await rebuildEmployeeTargetLedgerForPeriod(',
    'await upsertTargetSummarySnapshot(',
  ]) {
    assert.equal(
      prepared.includes(forbidden),
      false,
      forbidden
    );
  }
});

test('prepared path returns financial mutation evidence', () => {
  assert.ok(
    prepared.includes('ledgerMutation: prepared.mutation')
  );
  assert.ok(prepared.includes('targetSnapshot,'));
  assert.ok(prepared.includes('evidenceGuard,'));
});

test('both paths use one target bonus calculation authority', () => {
  const persisted = source.slice(end);

  assert.ok(
    prepared.includes('buildTargetBonusPayrollData(')
  );

  assert.ok(
    persisted.includes('return buildTargetBonusPayrollData(')
  );
});

test('prepared path rejects missing employee identity', async () => {
  await assert.rejects(
    () => prepareTargetBonusToPayrollData(
      Object.freeze({}),
      'test-salon',
      {}
    )
  );
});

test('prepared path forwards payroll entry identity', () => {
  assert.match(
    prepared,
    /prepareTargetSummarySnapshot\([\s\S]*?payrollEntryId\s*\)/
  );
});
