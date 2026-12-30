import test from "node:test";
import assert from "node:assert/strict";
import { calculatePayrollAttendanceDeductions as calc } from "./core/repositories/payroll-attendance-deductions.js";
const historicalRound = value => Number.isFinite(Number(value || 0)) && Number(value || 0) > 0 ? Math.round(Number(value || 0)) : 0;
for (const roundMoney of [Math.round, historicalRound]) {
  for (const absenceEligible of [true,false]) for (const hourlyEligible of [true,false]) {
    test(`R120.4 parity ${roundMoney.name} ${absenceEligible} ${hourlyEligible}`, () => {
      for (const days of [0,.5,1,9]) for (const sick of [0,.25,1]) for (const minutes of [0,60,4532]) for (const overlap of [0,60,4320,5000]) {
        const summary = {approvedAbsenceDays:days,statutorySickUnpaidEquivalentDays:sick,totalMissingMinutes:minutes,absenceDeductionOverlapMinutes:overlap};
        const dailyRateHalalas=6667, hourlyRateHalalas=833;
        const reduction=absenceEligible?roundMoney(sick*dailyRateHalalas):0;
        assert.deepEqual(calc(summary,{dailyRateHalalas,hourlyRateHalalas,absenceEligible,hourlyEligible,roundMoney}),{statutorySickPayReductionHalalas:reduction,absenceDeductionHalalas:absenceEligible?roundMoney(days*dailyRateHalalas)+reduction:0,rawMissingHoursDeductionHalalas:hourlyEligible?roundMoney(Math.max(0,minutes-overlap)*hourlyRateHalalas/60):0});
      }
    });
  }
}
