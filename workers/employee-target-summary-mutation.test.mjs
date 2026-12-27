import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  buildTargetSummaryMutationStatement as build,
} from './core/repositories/employee-targets.js';

const source = readFileSync(
  new URL(
    './core/repositories/employee-targets.js',
    import.meta.url
  ),
  'utf8'
);

const start = source.indexOf(
  'const summaryMutation = buildTargetSummaryMutationStatement('
);

assert.ok(start >= 0);

const sqlStart = source.indexOf('`', start);
const sqlEnd = source.indexOf('`', sqlStart + 1);

assert.ok(sqlStart > start);
assert.ok(sqlEnd > sqlStart);

const sql = source.slice(sqlStart + 1, sqlEnd);

function params() {
  return Array.from(
    { length: 21 },
    (_, index) => index
  );
}

function reject(fn) {
  assert.throws(fn, {
    code: 'employee_targets:invalid_summary_mutation',
  });
}

test('canonical summary SQL is preserved', () => {
  const values = params();
  const result = build(sql, values);

  assert.equal(result.sql, sql);
  assert.deepEqual(result.params, values);
});

test('canonical summary has exactly 21 placeholders', () => {
  assert.equal(sql.split('?').length - 1, 21);
});

test('summary mutation is immutable', () => {
  const result = build(sql, params());

  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.params));
});

test('summary parameters are isolated from caller mutations', () => {
  const values = params();
  const result = build(sql, values);

  values[0] = 'changed';

  assert.equal(result.params[0], 0);
});

test('incorrect parameter count rejected', () => {
  reject(() => build(sql, []));
  reject(() => build(sql, params().slice(1)));
  reject(() => build(sql, [...params(), 22]));
});

test('invalid parameter containers rejected', () => {
  reject(() => build(sql, null));
  reject(() => build(sql, {}));
  reject(() => build(sql, 'invalid'));
});

test('incorrect summary table rejected', () => {
  reject(() => build(
    sql.replace(
      'employee_target_period_summaries',
      'employee_target_summaries'
    ),
    params()
  ));
});

test('similarly named table rejected', () => {
  reject(() => build(
    sql.replace(
      'employee_target_period_summaries',
      'employee_target_period_summaries_other'
    ),
    params()
  ));
});

test('other SQL mutation types rejected', () => {
  reject(() => build(
    'DELETE FROM employee_target_period_summaries',
    params()
  ));

  reject(() => build(
    'UPDATE employee_target_period_summaries SET id = ?',
    params()
  ));
});

test('multiple SQL statements rejected', () => {
  reject(() => build(
    sql + '; DELETE FROM payroll_entries',
    params()
  ));
});

test('SQL comments rejected', () => {
  reject(() => build(sql + ' -- comment', params()));
  reject(() => build(sql + ' /* comment */', params()));
});

test('unsupported bound parameter types rejected', () => {
  for (const value of [
    undefined,
    {},
    [],
    NaN,
    Infinity,
    true,
  ]) {
    const values = params();
    values[0] = value;

    reject(() => build(sql, values));
  }
});

test('null text and finite numeric parameters accepted', () => {
  const values = params();

  values[0] = null;
  values[1] = 'employee-test';
  values[2] = 12500;

  assert.deepEqual(
    build(sql, values).params,
    values
  );
});

test('existing summary execution uses prepared statement', () => {
  assert.match(
    source,
    /await dbRun\(\s*db,\s*prepared\.mutation\.sql,\s*prepared\.mutation\.params\s*\)/
  );
});

test('existing summary read-back remains available', () => {
  const body = source.slice(start);

  assert.match(
    body,
    /const saved = await dbFirst\(/
  );

  assert.match(body, /return saved;/);
});
