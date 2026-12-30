
import type { GosiSnapshot } from "./gosiPolicy.js";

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

