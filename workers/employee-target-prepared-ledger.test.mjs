import test from 'node:test';
import assert from 'node:assert/strict';

import {
  mergePreparedTargetLedger,
} from './core/repositories/employee-targets.js';

const start = '2026-09-01';
const end = '2026-09-30';

function row(
  id,
  type = 'service_completed',
  date = '2026-09-15',
  salon = 'main'
) {
  return {
    id,
    salon_id: salon,
    transaction_type: type,
    performed_at: `${date}T12:00:00Z`,
    amount_halalas: 10000,
  };
}

function merge(existing, generated) {
  return mergePreparedTargetLedger(
    existing,
    generated,
    'main',
    start,
    end
  );
}

function ids(rows) {
  return rows.map(r => r.id);
}

function reject(fn) {
  assert.throws(fn, {
    code: 'employee_targets:invalid_calculation_ledger',
  });
}

test('valid dates accepted', () => {
  assert.deepEqual(merge([], []), []);
});

test('old generated sales replaced', () => {
  assert.deepEqual(
    ids(merge([row('old')], [row('new')])),
    ['new']
  );
});

test('manual adjustments preserved', () => {
  assert.deepEqual(
    ids(merge(
      [row('old'), row('manual', 'manual_adjustment')],
      [row('new')]
    )),
    ['manual', 'new']
  );
});

test('other months preserved', () => {
  assert.deepEqual(
    ids(merge([
      row('august', 'service_completed', '2026-08-31'),
      row('old'),
      row('october', 'service_completed', '2026-10-01'),
    ], [row('new')])),
    ['august', 'october', 'new']
  );
});

test('other tenants preserved', () => {
  assert.deepEqual(
    ids(merge([
      row('old'),
      row('other', 'service_completed', start, 'other'),
    ], [row('new')])),
    ['other', 'new']
  );
});

test('empty generated ledger removes stale sales', () => {
  assert.deepEqual(merge([row('old')], []), []);
});

test('all generated transaction types replaced', () => {
  const types = [
    'service_completed',
    'service_refund',
    'package_session',
    'reversal',
  ];

  assert.deepEqual(
    merge(types.map((type, i) => row(`old-${i}`, type)), []),
    []
  );
});

test('both period boundaries included', () => {
  assert.deepEqual(
    merge([
      row('first', 'service_completed', start),
      row('last', 'service_completed', end),
    ], []),
    []
  );
});

test('foreign generated tenant rejected', () => {
  reject(() => merge([], [
    row('invalid', 'service_completed', start, 'other'),
  ]));
});

test('generated row outside period rejected', () => {
  reject(() => merge([], [
    row('invalid', 'service_completed', '2026-10-01'),
  ]));
});

test('unexpected generated type rejected', () => {
  reject(() => merge([], [
    row('invalid', 'manual_adjustment'),
  ]));
});

test('duplicate generated identity rejected', () => {
  reject(() => merge([], [
    row('duplicate'),
    row('duplicate'),
  ]));
});

test('preserved identity cannot be overwritten', () => {
  reject(() => merge(
    [row('same', 'manual_adjustment')],
    [row('same')]
  ));
});

test('duplicate preserved identity rejected', () => {
  reject(() => merge([
    row('same', 'manual_adjustment'),
    row('same', 'manual_adjustment'),
  ], []));
});

test('input records remain immutable', () => {
  const existing = Object.freeze([
    Object.freeze(row('manual', 'manual_adjustment')),
  ]);

  const generated = Object.freeze([
    Object.freeze(row('new')),
  ]);

  const result = merge(existing, generated);

  result[0].amount_halalas = 1;
  result[1].amount_halalas = 2;

  assert.equal(existing[0].amount_halalas, 10000);
  assert.equal(generated[0].amount_halalas, 10000);
});

test('repeated preparation does not duplicate sales', () => {
  const generated = [row('new')];
  const first = merge([row('old')], generated);
  const second = merge(first, generated);

  assert.deepEqual(first, second);
});

test('invalid arrays rejected', () => {
  reject(() => merge(null, []));
  reject(() => merge([], null));
});

test('null persisted and generated rows rejected', () => {
  reject(() => merge([null], []));
  reject(() => merge([], [null]));
});

test('invalid calendar dates rejected', () => {
  for (const date of [
    '2026-02-30',
    '2026-13-01',
    '2026-00-01',
    '2026-09-31',
    '0000-09-01',
    'invalid',
  ]) {
    reject(() => mergePreparedTargetLedger(
      [], [], 'main', date, end
    ));
  }
});

test('reversed period rejected', () => {
  reject(() => mergePreparedTargetLedger(
    [], [], 'main', end, start
  ));
});

test('valid leap day accepted', () => {
  assert.deepEqual(
    mergePreparedTargetLedger(
      [], [], 'main', '2028-02-29', '2028-02-29'
    ),
    []
  );
});

test('invalid row dates rejected', () => {
  reject(() => merge([
    row('invalid', 'manual_adjustment', '2026-09-31'),
  ], []));

  reject(() => merge([], [
    row('invalid', 'service_completed', '2026-09-00'),
  ]));
});

test('generated identity can replace its previous version', () => {
  const previous = row('same');
  const updated = { ...previous, amount_halalas: 20000 };

  assert.deepEqual(
    merge([previous], [updated]),
    [updated]
  );
});
