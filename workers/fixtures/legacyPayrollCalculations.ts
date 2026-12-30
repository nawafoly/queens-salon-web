// Historical regression fixture only. Never import from production.

import type { GosiSnapshot } from "../../src/helpers/hr/gosiPolicy.js";
import {
  SA_LABOR_POLICY_VERSION,
  calculateFixedActualWageHalalas,
  calculateMonthlyDailyWageHalalas,
  calculateStatutoryHourlyRates,
  calculateStatutoryOvertimeHalalas,
} from "../../src/helpers/hr/saLaborPolicy.js";

export function payrollMonthBounds(year: number, month: number) {
  const normalizedMonth = Math.max(1, Math.min(12, Math.trunc(Number(month) || 1)));
  const payYear = Math.trunc(Number(year) || new Date().getFullYear());

  const currentMonth = String(normalizedMonth).padStart(2, "0");
  const lastDay = new Date(Date.UTC(payYear, normalizedMonth, 0)).getUTCDate();
  const periodStart = `${payYear}-${currentMonth}-01`;
  const periodEnd = `${payYear}-${currentMonth}-${String(lastDay).padStart(2, "0")}`;
  const payrollMonth = `${payYear}-${currentMonth}`;
  const payDate = `${payYear}-${currentMonth}-${String(Math.min(28, lastDay)).padStart(2, "0")}`;

  return {
    payrollMonth,
    monthStart: periodStart,
    monthEnd: periodEnd,
    periodStart,
    periodEnd,
    payDate,
    payoutDate: payDate,
  };
}
export type PayrollStatus = "draft" | "reviewed" | "approved" | "paid";

export type PayrollManualItemKind =
  | "bonus"
  | "allowance"
  | "commission"
  | "manual_addition"
  | "advance"
  | "penalty"
  | "manual_deduction"
  | "other_deduction";

export type PayrollManualItem = {
  id: string;
  direction: "addition" | "deduction";
  kind: PayrollManualItemKind;
  amountHalalas: number;
  reason: string;
  note?: string;
  addedBy?: string;
  addedAt: string;
  sourceType?: "payroll_carryover" | string;
  sourceId?: string | null;
  sourcePayrollMonth?: string | null;
  sourceDate?: string | null;
  /** Structured metadata preserved for system-generated payroll items. */
  type?: string | null;
  label?: string | null;
  requestId?: string | null;
  requestNumber?: string | null;
  requestedDays?: number | null;
  financialReference?: string | null;
};

export type PayrollAttendanceSummarySnapshot = {
  hasServiceInMonth?: boolean;
  servicePeriodStart?: string | null;
  servicePeriodEnd?: string | null;

  totalScheduledHours: number;
  totalActualWorkedHours: number;
  totalLateHours: number;
  totalEarlyLeaveHours?: number;
  totalCompensatedLateHours: number;
  totalRawMissingHours?: number;
  totalPermissionRequestedHours?: number;
  totalPermissionCoveredHours?: number;
  totalMissingHours: number;
  totalExtraHours: number;
  attendanceDays: number;
  absentDays: number;
  incompleteDays: number;
  approvedLeaveDays?: number;
  approvedAbsenceDays?: number;
  absenceDeductionOverlapHours?: number;
  attendanceRecordCount?: number;
  attendanceLinkStatus?: "confirmed" | "unlinked" | "not_ready" | "exempt";
  attendancePayrollMode?: "required" | "exempt";
  attendancePayrollExemptionReason?: string | null;
  attendanceDeductionEligible?: boolean;
  attendanceDeductionNote?: string | null;
  attendanceNotes?: string[];
};

export type PayrollSetupMissingKey =
  | "employeeId"
  | "baseSalary"
  | "workDays"
  | "monthlyHours"
  | "overtimeMultiplier"
  | "gosiConfiguration"
  | "previewUnavailable";

export type PayrollMonthlyHoursSource =
  | "configured_monthly_hours"
  | "configured_daily_hours"
  | "saved_snapshot"
  | "not_required_attendance_exempt"
  | "missing";

export type PayrollSetupSnapshot = {
  complete: boolean;
  missing: PayrollSetupMissingKey[];
  monthlyHoursSource: PayrollMonthlyHoursSource;
};

export type PayrollCalculationInput = {
  employeeId: string;
  employeeName: string;
  jobTitle?: string | null;
  payrollMonth: string;
  baseSalaryHalalas: number;
  allowancesHalalas?: number;
  workDays: number;
  monthlyHours?: number | null;
  dailyScheduledHours?: number | null;
  attendanceSummary: PayrollAttendanceSummarySnapshot;
  additions?: PayrollManualItem[];
  deductions?: PayrollManualItem[];
  advancesHalalas?: number;
  overtimeEnabled?: boolean;
  overtimeMultiplier?: number;
  monthlyHoursSource?: PayrollMonthlyHoursSource | null;
  gosiSnapshot?: GosiSnapshot | null;
  status?: PayrollStatus;
  notes?: string | null;
};

export type PayrollSnapshot = {
  employeeId: string;
  employeeName: string;
  jobTitle?: string | null;
  payrollMonth: string;
  baseSalaryHalalas: number;
  allowancesHalalas: number;
  laborPolicyVersion: string;
  fixedActualWageHalalas: number;
  overtimeActualHourlyHalalas: number;
  overtimeBasicHourlyHalalas: number;
  workDays: number;
  monthlyHours: number;
  dailyScheduledHours: number;
  dailyRateHalalas: number;
  hourlyRateHalalas: number;
  attendanceSummary: PayrollAttendanceSummarySnapshot;
  detectedExtraHours: number;
  overtimeEnabled: boolean;
  financialOvertimeHours: number;
  overtimeMultiplier: number;
  overtimeValueHalalas: number;
  additions: PayrollManualItem[];
  deductions: PayrollManualItem[];
  manualAdditionsHalalas: number;
  manualDeductionsHalalas: number;
  advancesHalalas: number;
  insuranceDeductionHalalas: number;
  employerGosiContributionHalalas: number;
  gosiSnapshot: GosiSnapshot | null;
  absenceDeductionHalalas: number;
  missingHoursDeductionHalalas: number;
  grossSalaryHalalas: number;
  totalAdditionsHalalas: number;
  totalDeductionsHalalas: number;
  netSalaryHalalas: number;
  finalSalaryHalalas: number;
  payrollSetupComplete: boolean;
  payrollSetupMissing: PayrollSetupMissingKey[];
  monthlyHoursSource: PayrollMonthlyHoursSource;
  status: PayrollStatus;
  notes?: string | null;
};

export const ATTENDANCE_DEDUCTION_NOT_APPLIED_NOTE =
  "لم يتم تطبيق خصم الحضور لأن ربط البصمات غير مكتمل أو غير مؤكد.";

export const ATTENDANCE_UNCONFIRMED_REPORT_NOTE =
  "الحضور غير مربوط/غير مؤكد، لم يتم تطبيق خصم حضور تلقائي.";

function money(value: unknown) {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.round(number);
}

function hours(value: unknown) {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.round(number * 100) / 100;
}

function days(value: unknown) {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.round(number * 100) / 100;
}

function positive(value: unknown, fallback = 0) {
  const number = Number(value ?? fallback);
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return number;
}

function roundHalalas(value: number) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value));
}

function clampHours(value: number, max: number) {
  if (!Number.isFinite(max) || max <= 0) return value;
  return Math.min(value, Math.round(max * 100) / 100);
}

export function isPayrollSnapshotLocked(status?: string | null) {
  return status === "approved" || status === "paid";
}

export function assertManualPayrollItem(item: Pick<PayrollManualItem, "amountHalalas" | "reason">) {
  if (money(item.amountHalalas) <= 0) {
    throw new Error("manual_payroll_item_amount_required");
  }
  if (!String(item.reason || "").trim()) {
    throw new Error("manual_payroll_item_reason_required");
  }
}

export function evaluatePayrollSetup(input: {
  employeeId?: string | null;
  baseSalaryHalalas?: unknown;
  workDays?: unknown;
  monthlyHours?: unknown;
  dailyScheduledHours?: unknown;
  overtimeMultiplier?: unknown;
  monthlyHoursSource?: PayrollMonthlyHoursSource | null;
  attendancePayrollMode?: "required" | "exempt" | null;
}): PayrollSetupSnapshot {
  const missing: PayrollSetupMissingKey[] = [];
  const employeeId = String(input.employeeId || "").trim();
  const baseSalaryHalalas = money(input.baseSalaryHalalas);
  const workDays = hours(input.workDays);
  const monthlyHours = hours(input.monthlyHours);
  const dailyScheduledHours = hours(input.dailyScheduledHours);
  const attendancePayrollMode =
    input.attendancePayrollMode === "exempt" ? "exempt" : "required";

  if (!employeeId) missing.push("employeeId");
  if (baseSalaryHalalas <= 0) missing.push("baseSalary");
  if (workDays <= 0) missing.push("workDays");
  if (
    attendancePayrollMode === "required" &&
    monthlyHours <= 0 &&
    dailyScheduledHours <= 0
  ) {
    missing.push("monthlyHours");
  }

  const configuredSource =
    input.monthlyHoursSource &&
    input.monthlyHoursSource !== "missing" &&
    input.monthlyHoursSource !== "not_required_attendance_exempt"
      ? input.monthlyHoursSource
      : null;
  const monthlyHoursSource: PayrollMonthlyHoursSource =
    attendancePayrollMode === "exempt"
      ? "not_required_attendance_exempt"
      : monthlyHours > 0
        ? configuredSource || "configured_monthly_hours"
        : dailyScheduledHours > 0
          ? "configured_daily_hours"
          : "missing";

  return {
    complete: missing.length === 0,
    missing,
    monthlyHoursSource,
  };
}

export function calculatePayrollSnapshot(input: PayrollCalculationInput): PayrollSnapshot {
  const baseSalaryHalalas = money(input.baseSalaryHalalas);
  const allowancesHalalas = money(input.allowancesHalalas);
  const workDays = hours(input.workDays);
  const attendancePayrollMode =
    input.attendanceSummary.attendancePayrollMode === "exempt"
      ? "exempt"
      : "required";
  const attendanceExempt = attendancePayrollMode === "exempt";
  const configuredMonthlyHours = attendanceExempt ? 0 : hours(input.monthlyHours);
  const explicitDailyScheduledHours = attendanceExempt
    ? 0
    : hours(input.dailyScheduledHours);
  const dailyScheduledHours =
    explicitDailyScheduledHours > 0
      ? explicitDailyScheduledHours
      : configuredMonthlyHours > 0 && workDays > 0
        ? Math.round((configuredMonthlyHours / workDays) * 100) / 100
        : 0;
  const monthlyHours =
    configuredMonthlyHours > 0
      ? configuredMonthlyHours
      : workDays > 0 && dailyScheduledHours > 0
        ? Math.round(workDays * dailyScheduledHours * 100) / 100
        : 0;
  const payrollSetup = evaluatePayrollSetup({
    employeeId: input.employeeId,
    baseSalaryHalalas,
    workDays,
    monthlyHours: configuredMonthlyHours,
    dailyScheduledHours: explicitDailyScheduledHours,
    overtimeMultiplier: input.overtimeMultiplier,
    monthlyHoursSource: input.monthlyHoursSource,
    attendancePayrollMode,
  });
  const fixedActualWageHalalas = calculateFixedActualWageHalalas({
    baseSalaryHalalas,
    allowancesHalalas,
  });

  const dailyRateHalalas = calculateMonthlyDailyWageHalalas({
    baseSalaryHalalas,
    allowancesHalalas,
  });

  const statutoryHourlyRates = attendanceExempt
    ? {
        reviewRequired: false,
        actualHourlyHalalas: 0,
        basicHourlyHalalas: 0,
      }
    : calculateStatutoryHourlyRates({
        baseSalaryHalalas,
        allowancesHalalas,
        dailyNormalHours: dailyScheduledHours,
      });

  const hourlyRateHalalas =
    statutoryHourlyRates.reviewRequired
      ? 0
      : statutoryHourlyRates.actualHourlyHalalas;

  const rawAttendanceMissingHours = attendanceExempt
    ? 0
    : hours(input.attendanceSummary.totalMissingHours);
  const maxDeductiblePeriodHours =
    monthlyHours > 0
      ? monthlyHours
      : hours(input.attendanceSummary.totalScheduledHours);
  const attendanceDeductionEligible =
    !attendanceExempt &&
    input.attendanceSummary.attendanceDeductionEligible !== false;
  const attendanceDeductionNote =
    input.attendanceSummary.attendanceDeductionNote ||
    (attendanceExempt
      ? "معفى من البصمة للراتب؛ لا يطبق خصم حضور تلقائي."
      : attendanceDeductionEligible
        ? null
        : ATTENDANCE_DEDUCTION_NOT_APPLIED_NOTE);

  const attendanceSummary: PayrollAttendanceSummarySnapshot = {
    totalScheduledHours: attendanceExempt
      ? 0
      : hours(input.attendanceSummary.totalScheduledHours),
    totalActualWorkedHours: attendanceExempt
      ? 0
      : hours(input.attendanceSummary.totalActualWorkedHours),
    totalLateHours: attendanceExempt ? 0 : hours(input.attendanceSummary.totalLateHours),
    totalEarlyLeaveHours: attendanceExempt
      ? 0
      : hours(input.attendanceSummary.totalEarlyLeaveHours),
    totalCompensatedLateHours: attendanceExempt
      ? 0
      : hours(input.attendanceSummary.totalCompensatedLateHours),
    totalMissingHours: attendanceExempt
      ? 0
      : clampHours(rawAttendanceMissingHours, maxDeductiblePeriodHours),
    totalExtraHours: attendanceExempt ? 0 : hours(input.attendanceSummary.totalExtraHours),
    attendanceDays: attendanceExempt
      ? 0
      : Math.max(0, Math.round(Number(input.attendanceSummary.attendanceDays || 0))),
    absentDays: attendanceExempt ? 0 : days(input.attendanceSummary.absentDays),
    incompleteDays: attendanceExempt
      ? 0
      : Math.max(0, Math.round(Number(input.attendanceSummary.incompleteDays || 0))),
    approvedLeaveDays: days(input.attendanceSummary.approvedLeaveDays),
    approvedAbsenceDays: days(input.attendanceSummary.approvedAbsenceDays),
    absenceDeductionOverlapHours: attendanceExempt
      ? 0
      : hours(input.attendanceSummary.absenceDeductionOverlapHours),
    attendanceRecordCount: Math.max(0, Math.round(Number(input.attendanceSummary.attendanceRecordCount || 0))),
    attendanceLinkStatus:
      attendanceExempt
        ? "exempt"
        : input.attendanceSummary.attendanceLinkStatus ||
          (attendanceDeductionEligible ? "confirmed" : "unlinked"),
    attendancePayrollMode,
    attendancePayrollExemptionReason:
      attendanceExempt
        ? String(
            input.attendanceSummary.attendancePayrollExemptionReason || ""
          ).trim() || null
        : null,
    attendanceDeductionEligible,
    attendanceDeductionNote,
    attendanceNotes: Array.isArray(input.attendanceSummary.attendanceNotes)
      ? input.attendanceSummary.attendanceNotes.map((item) => String(item || "").trim()).filter(Boolean)
      : [],
  };

  const additions = (input.additions || []).map((item) => ({
    ...item,
    amountHalalas: money(item.amountHalalas),
    reason: String(item.reason || "").trim(),
  }));
  const deductions = (input.deductions || [])
    .filter((item) => item.kind !== "advance")
    .map((item) => ({
      ...item,
      amountHalalas: money(item.amountHalalas),
      reason: String(item.reason || "").trim(),
    }));

  const manualAdditionsHalalas = additions.reduce(
    (total, item) => total + money(item.amountHalalas),
    0
  );
  const manualDeductionsHalalas = deductions.reduce(
    (total, item) => total + money(item.amountHalalas),
    0
  );
  const advancesHalalas = money(input.advancesHalalas);

  const explicitAbsenceOverlapHours = input.attendanceSummary.absenceDeductionOverlapHours;
  const inferredAbsenceOverlapHours = hours(
    (attendanceSummary.approvedAbsenceDays || 0) * dailyScheduledHours
  );
  const absenceCoveredMissingHours = Math.min(
    attendanceSummary.totalMissingHours,
    explicitAbsenceOverlapHours === null || explicitAbsenceOverlapHours === undefined
      ? inferredAbsenceOverlapHours
      : attendanceSummary.absenceDeductionOverlapHours || 0
  );
  const attendanceMissingHoursForDeduction = hours(
    Math.max(0, attendanceSummary.totalMissingHours - absenceCoveredMissingHours)
  );
  const missingHoursDeductionHalalas =
    attendanceDeductionEligible
      ? roundHalalas(attendanceMissingHoursForDeduction * hourlyRateHalalas)
      : 0;
  const absenceDeductionHalalas =
    payrollSetup.complete && dailyRateHalalas > 0
      ? roundHalalas((attendanceSummary.approvedAbsenceDays || 0) * dailyRateHalalas)
      : 0;
  const detectedExtraHours = attendanceSummary.totalExtraHours;
  const overtimeEnabled =
    !attendanceExempt &&
    input.overtimeEnabled === true &&
    payrollSetup.complete &&
    detectedExtraHours > 0 &&
    hourlyRateHalalas > 0;
  const financialOvertimeHours = overtimeEnabled ? detectedExtraHours : 0;
  const overtimeMultiplier = positive(input.overtimeMultiplier, 1.5);
  const overtimeCalculation = overtimeEnabled
    ? calculateStatutoryOvertimeHalalas({
        baseSalaryHalalas,
        allowancesHalalas,
        dailyNormalHours: dailyScheduledHours,
        overtimeMinutes: financialOvertimeHours * 60,
        basicPremiumBps: Math.max(
          5000,
          Math.round((overtimeMultiplier - 1) * 10000)
        ),
      })
    : {
        actualHourlyHalalas:
          statutoryHourlyRates.actualHourlyHalalas || 0,
        basicHourlyHalalas:
          statutoryHourlyRates.basicHourlyHalalas || 0,
        amountHalalas: 0,
      };

  const overtimeValueHalalas = roundHalalas(
    overtimeCalculation.amountHalalas
  );

  const totalAdditionsHalalas =
    allowancesHalalas + manualAdditionsHalalas + overtimeValueHalalas;
  const grossSalaryHalalas = baseSalaryHalalas + totalAdditionsHalalas;
  const gosiSnapshot = input.gosiSnapshot || null;
  const insuranceDeductionHalalas = money(
    gosiSnapshot?.employee?.deductionHalalas
  );
  const employerGosiContributionHalalas = money(
    gosiSnapshot?.employer?.contributionHalalas
  );
  const totalDeductionsHalalas =
    absenceDeductionHalalas +
    missingHoursDeductionHalalas +
    manualDeductionsHalalas +
    advancesHalalas +
    insuranceDeductionHalalas;
  const netSalaryHalalas = Math.max(0, grossSalaryHalalas - totalDeductionsHalalas);

  return {
    employeeId: input.employeeId,
    employeeName: input.employeeName,
    jobTitle: input.jobTitle || null,
    payrollMonth: input.payrollMonth,
    baseSalaryHalalas,
    allowancesHalalas,
    laborPolicyVersion: SA_LABOR_POLICY_VERSION,
    fixedActualWageHalalas,
    overtimeActualHourlyHalalas:
      overtimeCalculation.actualHourlyHalalas || 0,
    overtimeBasicHourlyHalalas:
      overtimeCalculation.basicHourlyHalalas || 0,
    workDays,
    monthlyHours,
    dailyScheduledHours,
    dailyRateHalalas,
    hourlyRateHalalas,
    attendanceSummary,
    detectedExtraHours,
    overtimeEnabled,
    financialOvertimeHours,
    overtimeMultiplier,
    overtimeValueHalalas,
    additions,
    deductions,
    manualAdditionsHalalas,
    manualDeductionsHalalas,
    advancesHalalas,
    insuranceDeductionHalalas,
    employerGosiContributionHalalas,
    gosiSnapshot,
    absenceDeductionHalalas,
    missingHoursDeductionHalalas,
    grossSalaryHalalas,
    totalAdditionsHalalas,
    totalDeductionsHalalas,
    netSalaryHalalas,
    finalSalaryHalalas: netSalaryHalalas,
    payrollSetupComplete: payrollSetup.complete,
    payrollSetupMissing: payrollSetup.missing,
    monthlyHoursSource: payrollSetup.monthlyHoursSource,
    status: input.status || "draft",
    notes: input.notes || null,
  };
}

export function preserveLockedPayrollSnapshot<T extends { status?: string | null }>(
  existing: T | null | undefined,
  nextSnapshot: T
) {
  return existing && isPayrollSnapshotLocked(existing.status) ? existing : nextSnapshot;
}

export function halalasToRiyals(value: unknown) {
  return money(value) / 100;
}

export function riyalsToHalalas(value: unknown) {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.round(number * 100);
}

export function formatPayrollMoney(value: unknown) {
  return new Intl.NumberFormat("ar-SA-u-nu-latn", {
    style: "currency",
    currency: "SAR",
    maximumFractionDigits: 2,
  }).format(halalasToRiyals(value));
}
