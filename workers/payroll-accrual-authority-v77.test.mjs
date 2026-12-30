import test from 'node:test';
import assert from 'node:assert/strict';
import { calculatePayrollAccrualView } from '../src/helpers/hr/payrollAccrualAuthority.ts';
const entry = { payrollMonth:'2026-12', status:'draft', payrollSetupComplete:true, attendanceSummary:{hasServiceInMonth:true,servicePeriodStart:'2026-12-01',servicePeriodEnd:'2026-12-31'},baseSalaryHalalas:200000,allowancesHalalas:0,grossSalaryHalalas:200000,netSalaryHalalas:87054,totalDeductionsHalalas:112946 };
test('explicit Riyadh cutoff and canonical net',()=>{
 const a=calculatePayrollAccrualView(entry,new Date('2026-12-30T12:00:00Z'));
 assert.equal(a.completedThroughDate,'2026-12-29'); assert.equal(a.earnedToDateHalalas,74151); assert.equal(a.expectedNetHalalas,87054);
});
test('Riyadh midnight boundary',()=>{
 assert.equal(calculatePayrollAccrualView(entry,new Date('2026-12-29T20:59:59Z')).completedThroughDate,'2026-12-28');
 assert.equal(calculatePayrollAccrualView(entry,new Date('2026-12-29T21:00:00Z')).completedThroughDate,'2026-12-29');
});
test('locked snapshot and missing service evidence',()=>{
 assert.equal(calculatePayrollAccrualView({...entry,status:'paid',attendanceSummary:null}).earnedToDateHalalas,87054);
 assert.equal(calculatePayrollAccrualView({...entry,attendanceSummary:null}).accrualAvailable,false);
});
