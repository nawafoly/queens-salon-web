import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  prepareEmployeeTargetLedgerTransaction,
} from './core/repositories/employee-targets.js';

const source = readFileSync(
  new URL(
    './core/repositories/employee-targets.js',
    import.meta.url
  ),
  'utf8'
);

test('target transaction preparation is exported', () => {
  assert.equal(
    typeof prepareEmployeeTargetLedgerTransaction,
    'function'
  );
});

test('target transaction preparation does not execute mutations', () => {
  const start = source.indexOf(
    'export async function prepareEmployeeTargetLedgerTransaction('
  );

  const end = source.indexOf(
    'export async function rebuildEmployeeTargetLedgerForPeriod',
    start
  );

  assert.ok(start >= 0);
  assert.ok(end > start);

  const body = source.slice(start, end);

  assert.match(body, /await prepareEmployeeTargetLedgerForPeriod/);
  assert.match(body, /prepareEmployeeTargetLedgerMutation/);

  assert.doesNotMatch(
    body,
    /\b(?:dbRun|dbBatch|insertLedgerRows)\s*\(/
  );

  assert.doesNotMatch(body, /\.run\s*\(/);
  assert.doesNotMatch(body, /\.batch\s*\(/);
});

test('target transaction preparation preserves scoped removal', () => {
  const start = source.indexOf(
    'export async function prepareEmployeeTargetLedgerTransaction('
  );

  const end = source.indexOf(
    'export async function rebuildEmployeeTargetLedgerForPeriod',
    start
  );

  const body = source.slice(start, end);

  assert.match(
    body,
    /prepareEmployeeTargetLedgerMutation\s*\(\s*prepared\.rows,\s*\[prepared\.removal\]/
  );
});

test('prepared target transaction exposes immutable evidence', () => {
  const start = source.indexOf(
    'export async function prepareEmployeeTargetLedgerTransaction('
  );

  const end = source.indexOf(
    'export async function rebuildEmployeeTargetLedgerForPeriod',
    start
  );

  const body = source.slice(start, end);

  assert.match(body, /return Object\.freeze/);
  assert.match(body, /period:\s*Object\.freeze/);
  assert.match(body, /rows:\s*Object\.freeze/);
  assert.match(body, /row\s*=>\s*Object\.freeze/);
});
