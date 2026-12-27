import test from 'node:test';
import assert from 'node:assert/strict';

import {
  prepareEmployeeTargetLedgerMutation,
} from './core/repositories/employee-targets.js';

test('empty target preparation produces no statements', () => {
  const result = prepareEmployeeTargetLedgerMutation([]);

  assert.equal(result.rowCount, 0);
  assert.equal(result.statementCount, 0);
  assert.deepEqual(result.statements, []);
});

test('target preparation preserves removal statements', () => {
  const result = prepareEmployeeTargetLedgerMutation([], [
    {
      sql: 'DELETE FROM target_ledger WHERE salon_id = ?',
      params: ['main'],
    },
  ]);

  assert.equal(result.statementCount, 1);
  assert.equal(result.statements[0].params[0], 'main');
});

test('target preparation is immutable', () => {
  const result = prepareEmployeeTargetLedgerMutation([], [
    { sql: 'DELETE FROM target_ledger WHERE id = ?', params: ['a'] },
  ]);

  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.statements));
  assert.ok(Object.isFrozen(result.statements[0]));
  assert.ok(Object.isFrozen(result.statements[0].params));

  assert.throws(() => {
    result.statements[0].params[0] = 'b';
  }, TypeError);
});

test('target preparation does not retain mutable input parameters', () => {
  const params = ['original'];

  const result = prepareEmployeeTargetLedgerMutation([], [
    { sql: 'DELETE FROM target_ledger WHERE id = ?', params },
  ]);

  params[0] = 'changed';

  assert.equal(result.statements[0].params[0], 'original');
});

test('invalid target mutation inputs fail closed', () => {
  assert.throws(() => prepareEmployeeTargetLedgerMutation(null));
  assert.throws(() => prepareEmployeeTargetLedgerMutation([], null));
  assert.throws(() => prepareEmployeeTargetLedgerMutation([], [
    { sql: '', params: [] },
  ]));
  assert.throws(() => prepareEmployeeTargetLedgerMutation([], [
    { sql: 'DELETE FROM target_ledger', params: null },
  ]));
});
