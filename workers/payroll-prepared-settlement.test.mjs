import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildPreparedPayrollObligationSettlement,
} from './core/repositories/payroll-obligations.js';

const SALON = 'salon-a';
const EMPLOYEE = 'employee-a';
const MONTH = '2026-12';

function fixture() {
  const identity = {
    salonId: SALON,
    employeeId: EMPLOYEE,
    payrollMonth: MONTH,
  };

  const parent = {
    id: 'parent-a',
    salon_id: SALON,
    employee_id: EMPLOYEE,
    remaining_amount_halalas: 25000,
    status: 'scheduled',
    recurring_deduction_id: null,
    original_payroll_month: MONTH,
  };

  const installment = {
    id: 'installment-a',
    salon_id: SALON,
    obligation_id: parent.id,
    target_payroll_month: MONTH,
    amount_halalas: 12500,
    status: 'scheduled',
  };

  const evidence = {
    ...identity,
    obligations: [parent],
    installments: [installment],
  };

  const recurring = {
    ...identity,
    recurringRows: [],
  };

  const items = [{
    installmentId: installment.id,
    amountHalalas: installment.amount_halalas,
  }];

  return {
    evidence,
    recurring,
    items,
    parent,
    installment,
    prepare() {
      return buildPreparedPayrollObligationSettlement(
        evidence,
        recurring,
        items
      );
    },
  };
}

test('prepared settlement preserves existing installment and parent balance', () => {
  const f = fixture();
  const result = f.prepare();

  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].id, 'installment-a');
  assert.equal(result.rows[0].amount_halalas, 12500);
  assert.equal(result.rows[0].parent_remaining, 25000);
  assert.equal(result.rows[0].parent_status, 'scheduled');
  assert.equal(result.rows[0].employee_id, EMPLOYEE);
});

test('prepared settlement is immutable and does not mutate evidence', () => {
  const f = fixture();
  const before = structuredClone(f.evidence);
  const result = f.prepare();

  assert.deepEqual(f.evidence, before);
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.rows));
  assert.ok(Object.isFrozen(result.rows[0]));

  assert.throws(() => {
    result.rows[0].amount_halalas = 1;
  }, TypeError);
});

test('prepared settlement supports empty financial evidence', () => {
  const f = fixture();

  f.evidence.obligations = [];
  f.evidence.installments = [];
  f.items.length = 0;

  assert.deepEqual(f.prepare().rows, []);
});

const rejected = [
  ['foreign salon', f => {
    f.parent.salon_id = 'salon-b';
  }],
  ['foreign employee', f => {
    f.parent.employee_id = 'employee-b';
  }],
  ['foreign installment salon', f => {
    f.installment.salon_id = 'salon-b';
  }],
  ['wrong payroll month', f => {
    f.installment.target_payroll_month = '2027-01';
  }],
  ['missing parent', f => {
    f.evidence.obligations = [];
  }],
  ['duplicate parent', f => {
    f.evidence.obligations.push({ ...f.parent });
  }],
  ['duplicate installment', f => {
    f.evidence.installments.push({ ...f.installment });
  }],
  ['duplicate deduction', f => {
    f.items.push({ ...f.items[0] });
  }],
  ['changed deduction amount', f => {
    f.items[0].amountHalalas = 25000;
  }],
  ['changed deduction identity', f => {
    f.items[0].installmentId = 'unknown';
  }],
  ['cancelled installment', f => {
    f.installment.status = 'cancelled';
  }],
  ['settled parent', f => {
    f.parent.status = 'settled';
  }],
  ['insufficient parent balance', f => {
    f.parent.remaining_amount_halalas = 100;
  }],
  ['unsafe amount', f => {
    f.installment.amount_halalas = Number.MAX_SAFE_INTEGER + 1;
  }],
  ['negative amount', f => {
    f.installment.amount_halalas = -12500;
  }],
  ['missing canonical deduction', f => {
    f.items.length = 0;
  }],
  ['foreign recurring scope', f => {
    f.recurring.employeeId = 'employee-b';
  }],
  ['aggregate exceeds parent balance', f => {
    f.evidence.installments.push({
      ...f.installment,
      id: 'installment-b',
      amount_halalas: 15000,
    });

    f.items.push({
      installmentId: 'installment-b',
      amountHalalas: 15000,
    });
  }],
];

for (const [name, mutate] of rejected) {
  test(`prepared settlement rejects ${name}`, () => {
    const f = fixture();
    mutate(f);
    assert.throws(() => f.prepare());
  });
}

test('prepared settlement accepts multiple installments within parent balance', () => {
  const f = fixture();

  f.evidence.installments.push({
    ...f.installment,
    id: 'installment-b',
    amount_halalas: 10000,
  });

  f.items.push({
    installmentId: 'installment-b',
    amountHalalas: 10000,
  });

  const result = f.prepare();

  assert.equal(result.rows.length, 2);

  assert.equal(
    result.rows.reduce((sum, row) => sum + row.amount_halalas, 0),
    22500
  );
});

test('prepared settlement excludes cancelled installments not present in deductions', () => {
  const f = fixture();

  f.installment.status = 'cancelled';
  f.items.length = 0;

  assert.deepEqual(f.prepare().rows, []);
});


// R32.2 payroll month validation regression

for (const month of [
  '2026-01',
  '2026-09',
  '2026-12',
  '2027-01',
  '2027-12',
]) {
  test(`R32.2 accepts valid payroll month ${month}`, () => {
    const f = fixture();

    f.evidence.payrollMonth = month;
    f.recurring.payrollMonth = month;
    f.parent.original_payroll_month = month;
    f.installment.target_payroll_month = month;

    const result = f.prepare();

    assert.equal(result.payrollMonth, month);
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0].amount_halalas, 12500);
    assert.equal(result.rows[0].parent_remaining, 25000);
  });
}

for (const month of [
  '2026-00',
  '2026-13',
  '2026-1',
  '26-12',
  '2026/12',
  '2026-12-01',
  ' 2026-12',
  '2026-12 ',
  '',
  null,
  undefined,
  202612,
]) {
  test(`R32.2 rejects invalid payroll month ${String(month)}`, () => {
    const f = fixture();

    f.evidence.payrollMonth = month;
    f.recurring.payrollMonth = month;
    f.parent.original_payroll_month = month;
    f.installment.target_payroll_month = month;

    assert.throws(
      () => f.prepare(),
      /core_payroll:obligation_snapshot_stale/
    );
  });
}

test('R32.2 rejects mismatched recurring payroll month', () => {
  const f = fixture();

  f.recurring.payrollMonth = '2027-01';

  assert.throws(
    () => f.prepare(),
    /core_payroll:obligation_snapshot_stale/
  );
});

test('R32.2 rejects mismatched installment payroll month', () => {
  const f = fixture();

  f.installment.target_payroll_month = '2027-01';

  assert.throws(
    () => f.prepare(),
    /core_payroll:obligation_snapshot_stale/
  );
});
