import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveEmployeeAccountStatus,
  attachEmployeeAccountStatus,
} from './core/repositories/employee-account-status.js';

test('ARC-111: account authority preserves all account states', () => {
  for (const status of [
    'active',
    'disabled',
    'pending',
    'deleted',
  ]) {
    assert.equal(
      resolveEmployeeAccountStatus([{
        link_status: 'active',
        account_status: status,
      }]),
      status
    );
  }

  assert.equal(
    resolveEmployeeAccountStatus([]),
    'unlinked'
  );

  assert.equal(
    resolveEmployeeAccountStatus([{
      link_status: 'pending',
      account_status: 'active',
    }]),
    'pending'
  );
});

test('ARC-111: ambiguous or missing linked accounts remain unknown', () => {
  assert.equal(
    resolveEmployeeAccountStatus([{
      link_status: 'active',
      account_status: null,
    }]),
    'unknown'
  );

  assert.equal(
    resolveEmployeeAccountStatus([
      {
        link_status: 'active',
        account_status: 'active',
      },
      {
        link_status: 'active',
        account_status: 'disabled',
      },
    ]),
    'unknown'
  );
});

test('ARC-111: account read failures are not unlinked', async () => {
  const db = {
    prepare() {
      throw new Error('Simulated database failure');
    },
  };

  const employees = [{
    id: 'employee-1',
    status: 'active',
  }];

  const result = await attachEmployeeAccountStatus(
    db, 'main', employees, true
  );

  assert.equal(result[0].account_status, 'unknown');
  assert.equal(result[0].status, 'active');
});

test('ARC-111: account projection respects existing permissions', async () => {
  let reads = 0;

  const db = {
    prepare() {
      reads++;
      throw new Error('Unexpected account query');
    },
  };

  const result = await attachEmployeeAccountStatus(
    db,
    'main',
    [{ id: 'employee-1', status: 'active' }],
    false
  );

  assert.equal(reads, 0);
  assert.equal(result[0].account_status, 'unknown');
  assert.equal(result[0].status, 'active');
});

test('ARC-111: account projection is tenant scoped', async () => {
  const data = {
    app_users: [
      {
        id: 'local-user',
        salon_id: 'main',
        status: 'disabled',
      },
      {
        id: 'foreign-user',
        salon_id: 'foreign',
        status: 'active',
      },
    ],
    user_employee_links: [
      {
        employee_id: 'employee-1',
        user_id: 'local-user',
        salon_id: 'main',
        link_status: 'active',
      },
      {
        employee_id: 'employee-1',
        user_id: 'foreign-user',
        salon_id: 'foreign',
        link_status: 'active',
      },
    ],
  };

  const db = {
    __fakeD1: true,
    rows: name => data[name],
  };

  const result = await attachEmployeeAccountStatus(
    db,
    'main',
    [
      { id: 'employee-1', status: 'active' },
      { id: 'employee-2', status: 'active' },
    ],
    true
  );

  assert.equal(result[0].account_status, 'disabled');
  assert.equal(result[1].account_status, 'unlinked');

  assert.ok(
    result.every(row => row.status === 'active')
  );
});
