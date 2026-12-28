import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  prepareRecurringPayrollObligations,
  materializeRecurringPayrollObligations,
} from './core/repositories/payroll-obligations.js';

const source = readFileSync(
  new URL(
    './core/repositories/payroll-obligations.js',
    import.meta.url
  ),
  'utf8'
);

const start = source.indexOf(
  'export async function prepareRecurringPayrollObligations('
);

const end = source.indexOf(
  'export async function materializeRecurringPayrollObligations(',
  start
);

const prepared = source.slice(start, end);

const persisted = source.slice(
  end,
  source.indexOf(
    '// Evaluate item-level compliance',
    end
  )
);

test('recurring preparation is exported', () => {
  assert.equal(
    typeof prepareRecurringPayrollObligations,
    'function'
  );
});

test('legacy materialization remains exported', () => {
  assert.equal(
    typeof materializeRecurringPayrollObligations,
    'function'
  );
});

test('preparation does not execute database mutations', () => {
  for (const forbidden of [
    'await dbBatch(',
    'await dbRun(',
    '.run(',
    '.batch(',
  ]) {
    assert.equal(
      prepared.includes(forbidden),
      false,
      forbidden
    );
  }
});

test('preparation retains locked month validation', () => {
  assert.ok(
    prepared.includes(
      'await assertTargetMonthMutable('
    )
  );
});

test('preparation retains canonical active recurring query', () => {
  assert.ok(
    prepared.includes(
      'await activeRecurringForMonth('
    )
  );
});

test('preparation retains deterministic obligation identities', () => {
  assert.ok(
    prepared.includes('recurringObligationId(')
  );

  assert.ok(
    prepared.includes('recurringInstallmentId(')
  );
});

test('preparation retains idempotent insert statements', () => {
  assert.ok(
    prepared.includes(
      'INSERT OR IGNORE INTO employee_payroll_obligations'
    )
  );

  assert.ok(
    prepared.includes(
      'INSERT OR IGNORE INTO employee_payroll_obligation_installments'
    )
  );
});

test('preparation preserves legal classification evidence', () => {
  for (const field of [
    'labor_deduction_class',
    'written_consent_reference',
    'court_order_reference',
    'judicial_monthly_cap_bps',
    'evidence_reference',
    'compliance_classification_reason',
    'compliance_classified_by_uid',
    'compliance_classified_by_email',
    'compliance_classified_at',
  ]) {
    assert.ok(prepared.includes(field), field);
  }
});

test('prepared mutation statements are frozen', () => {
  assert.ok(
    prepared.includes(
      'statements: Object.freeze('
    )
  );

  assert.ok(
    prepared.includes(
      'params: Object.freeze([...statement.params])'
    )
  );
});

test('prepared recurring rows are frozen copies', () => {
  assert.ok(
    prepared.includes(
      'recurringRows.map(row => Object.freeze({ ...row }))'
    )
  );
});

test('legacy materialization delegates to preparation authority', () => {
  assert.ok(
    persisted.includes(
      'await prepareRecurringPayrollObligations('
    )
  );
});

test('materialization executes evidence guard and mutations atomically', () => {
  assert.ok(
    persisted.includes(
      'buildRecurringPayrollEvidenceGuard(prepared)'
    )
  );

  assert.match(
    persisted,
    /await dbBatch\(db,\s*\[\s*\.\.\.evidenceGuard,\s*\.\.\.prepared\.statements,?\s*\]\)/
  );
});

test('legacy materialization retains DTO response contract', () => {
  assert.ok(
    persisted.includes(
      'return prepared.recurringRows.map(recurringDto)'
    )
  );
});

test('invalid payroll month is rejected before database access', async () => {
  let accesses = 0;

  const db = {
    prepare() {
      accesses++;
      throw new Error('UNEXPECTED DATABASE ACCESS');
    },
  };

  await assert.rejects(
    () => prepareRecurringPayrollObligations(
      db,
      'test-salon',
      'test-employee',
      'invalid-month'
    ),
    error => {
      assert.notEqual(
        error.message,
        'UNEXPECTED DATABASE ACCESS'
      );
      return true;
    }
  );

  assert.equal(accesses, 0);
});
