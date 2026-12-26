import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateHistoricalPayment, matchesHistoricalPayment } from './core/payroll-payment-evidence.js';

const entry = { payroll_month: '2026-09', net_salary_halalas: 121980 };
const evidence = { paymentDate: '2026-10-01', paidNetHalalas: 121980, reason: 'Receipt 123' };
const today = '2026-12-26';
const validate = (input) => validateHistoricalPayment(input, entry, today);

test('allows verified historical payments, including transfers in the following month', () => {
  assert.deepEqual(validate(evidence), evidence);
});
test('rejects impossible, future and pre-period payment dates', () => {
  for (const paymentDate of ['2026-11-31','2026-13-01','2026-12-27','2026-08-31','']) {
    assert.throws(() => validate({ ...evidence, paymentDate }), { code: 'core_payroll:historical_payment_date_invalid' });
  }
});
test('requires exact integer halalas, including no implicit default or coercion', () => {
  for (const paidNetHalalas of [undefined, null, '121980', 121979, 121981, 121980.5, -1]) {
    assert.throws(() => validate({ ...evidence, paidNetHalalas }), { code: 'core_payroll:historical_payment_amount_mismatch' });
  }
});
test('requires a nonempty audit explanation', () => {
  assert.throws(() => validate({ ...evidence, reason: '   ' }), { code: 'core_payroll:historical_payment_evidence_required' });
});
test('historical retries match only the most recent actual payment evidence', () => {
  const paid = { action: 'paid', actualPaymentDate: evidence.paymentDate, actualPaymentHalalas: evidence.paidNetHalalas, paymentEvidence: evidence.reason };
  assert.equal(matchesHistoricalPayment([paid], evidence), true);
  assert.equal(matchesHistoricalPayment([paid], { ...evidence, paymentDate: '2026-10-02' }), false);
  assert.equal(matchesHistoricalPayment([paid, { action: 'payment_reversed' }], evidence), false);
  assert.equal(matchesHistoricalPayment([paid, { action: 'paid' }], evidence), false);
});
