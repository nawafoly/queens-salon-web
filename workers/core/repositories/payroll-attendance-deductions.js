// Shared arithmetic only. Eligibility and historical rounding remain caller-owned.
export function calculatePayrollAttendanceDeductions(summary, {
  dailyRateHalalas, hourlyRateHalalas, absenceEligible, hourlyEligible, roundMoney,
}) {
  const statutorySickPayReductionHalalas = absenceEligible
    ? roundMoney(Number(summary.statutorySickUnpaidEquivalentDays || 0) * dailyRateHalalas)
    : 0;
  const absenceDeductionHalalas = absenceEligible
    ? roundMoney(Number(summary.approvedAbsenceDays || 0) * dailyRateHalalas) + statutorySickPayReductionHalalas
    : 0;
  const rawMissingHoursDeductionHalalas = hourlyEligible
    ? roundMoney(Math.max(0, summary.totalMissingMinutes - summary.absenceDeductionOverlapMinutes) * hourlyRateHalalas / 60)
    : 0;
  return { statutorySickPayReductionHalalas, absenceDeductionHalalas, rawMissingHoursDeductionHalalas };
}
