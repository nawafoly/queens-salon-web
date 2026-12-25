import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCanonicalAggregateDeductionCap as evaluate } from '../src/helpers/hr/saPayrollDeductionPolicy.js';
const base = { grossSalaryHalalas: 200001, absenceDeductionHalalas: 10000, missingHoursDeductionHalalas: 10000, insuranceDeductionHalalas: 10000, manualDeductionsHalalas: 70000, advancesHalalas: 10000 };
test('aggregate cap uses wage due, includes GOSI and advances once, floors fractional halalas', () => {
  const result = evaluate(base);
  assert.equal(result.capBaseHalalas, 180001);
  assert.equal(result.totalProtectedHalalas, 90000);
  assert.equal(result.totalCapHalalas, 90000);
  assert.equal(result.ready, true);
  assert.equal(evaluate({...base, advancesHalalas: 10001}).excessHalalas, 1);
});
test('canonical court override raises cap; zero wage permits zero deductions only', () => {
  assert.equal(evaluate({...base, activeCourtOverrideBps: 6000, manualDeductionsHalalas: 88000}).ready, true);
  assert.equal(evaluate({...base, grossSalaryHalalas: 0}).ready, false);
  assert.equal(evaluate({...base, grossSalaryHalalas: 0, insuranceDeductionHalalas: 0, manualDeductionsHalalas: 0, advancesHalalas: 0}).ready, true);
});
