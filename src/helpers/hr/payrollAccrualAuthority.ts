export type PayrollAccrualInput = {
  payrollMonth: string;
  status?: string | null;
  payrollSetupComplete?: boolean;
  attendanceSummary?: { hasServiceInMonth?: boolean; servicePeriodStart?: string | null; servicePeriodEnd?: string | null } | null;
  baseSalaryHalalas?: number;
  allowancesHalalas?: number;
  grossSalaryHalalas?: number;
  manualAdditionsHalalas?: number;
  overtimeValueHalalas?: number;
  totalDeductionsHalalas?: number;
  netSalaryHalalas?: number;
};
const DAY_MS = 86400000;
function isPayrollSnapshotLocked(status?: string | null) { return status === "approved" || status === "paid"; }
export type PayrollAccrualView = {
  serviceEvidence: PayrollAccrualServiceEvidence;
  accrualAvailable: boolean;

  payrollMonth: string;
  completedThroughDate: string | null;
  isPartial: boolean;
  progressRatio: number;
  accruedGrossHalalas: number;
  earnedToDateHalalas: number;
  expectedNetHalalas: number;
};

function pad(value: number) {
  return String(value).padStart(2, "0");
}

export function payrollMonthKey(year: number, month: number) {
  return `${year}-${pad(month)}`;
}

const PAYROLL_CYCLE_START_DAY = 1;
const PAYROLL_PAY_DAY = 28;

function dateKeyFromUtcDate(date: Date) {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function todayRiyadhDateKey(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const read = (type: string) => parts.find((part) => part.type === type)?.value || "";
  return `${read("year")}-${read("month")}-${read("day")}`;
}

function completedPayrollThroughDate(bounds: { monthStart: string; monthEnd: string }, now: Date) {
  const today = todayRiyadhDateKey(now);
  if (bounds.monthEnd < today) return bounds.monthEnd;
  return dateKeyFromUtcDate(addUtcDays(jsDateFromKey(today), -1));
}
function daysInUtcMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function addUtcDays(date: Date, days: number) {
  return new Date(date.getTime() + days * DAY_MS);
}

export function payrollMonthBounds(year: number, month: number) {
  const cycleStartDate = new Date(Date.UTC(year, month - 1, PAYROLL_CYCLE_START_DAY));
  const cycleEndDate = new Date(Date.UTC(year, month, 0));
  const safePayDay = Math.min(PAYROLL_PAY_DAY, daysInUtcMonth(year, month));
  const payDate = new Date(Date.UTC(year, month - 1, safePayDay));
  return {
    payrollMonth: payrollMonthKey(year, month),
    monthStart: dateKeyFromUtcDate(cycleStartDate),
    monthEnd: dateKeyFromUtcDate(cycleEndDate),
    payDate: dateKeyFromUtcDate(payDate),
  };
}

function dateKeysInRange(startDateKey: string, endDateKey: string) {
  const dates: string[] = [];
  let cursor = jsDateFromKey(startDateKey);
  const end = jsDateFromKey(endDateKey);
  while (cursor.getTime() <= end.getTime()) {
    dates.push(dateKeyFromUtcDate(cursor));
    cursor = addUtcDays(cursor, 1);
  }
  return dates;
}

function jsDateFromKey(dateKey: string) {
  const [year, month, day] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function numberValue(value: unknown, fallback = 0) {
  const number = Number(value ?? fallback);
  return Number.isFinite(number) ? number : fallback;
}

export function payrollAccrualPeriodStatus(payrollMonth: string, now = new Date()) {
  if (!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(payrollMonth)) {
    return { completedThroughDate: null, isPartial: true };
  }

  const [year, month] = payrollMonth.split("-").map(Number);

  if (year < 100) {
    return { completedThroughDate: null, isPartial: true };
  }

  const bounds = payrollMonthBounds(year, month);
  const rawCompletedThrough = completedPayrollThroughDate(bounds, now);

  const completedThroughDate =
    rawCompletedThrough >= bounds.monthStart
      ? rawCompletedThrough
      : null;

  return {
    completedThroughDate,
    isPartial:
      completedThroughDate === null ||
      completedThroughDate < bounds.monthEnd,
  };
}

function payrollCalendarProgressRatio(
  payrollMonth: string,
  completedThroughDate: string | null,
  service?: {
    hasServiceInMonth?: boolean;
    servicePeriodStart?: string | null;
    servicePeriodEnd?: string | null;
  }
) {
  if (!completedThroughDate || service?.hasServiceInMonth === false) {
    return 0;
  }

  if (!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(payrollMonth)) {
    return 0;
  }

  const [year, month] = payrollMonth.split("-").map(Number);

  if (year < 100) return 0;

  const bounds = payrollMonthBounds(year, month);

  const validDate = (value: unknown): value is string => {
    if (
      typeof value !== "string" ||
      !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)
    ) {
      return false;
    }

    const date = jsDateFromKey(value);

    return (
      Number.isFinite(date.getTime()) &&
      dateKeyFromUtcDate(date) === value
    );
  };

  if (!validDate(completedThroughDate)) return 0;

  const serviceStart = service?.servicePeriodStart;
  const serviceEnd = service?.servicePeriodEnd;

  if (serviceStart != null && !validDate(serviceStart)) return 0;
  if (serviceEnd != null && !validDate(serviceEnd)) return 0;

  const effectiveStart =
    serviceStart && serviceStart > bounds.monthStart
      ? serviceStart
      : bounds.monthStart;

  let effectiveEnd =
    completedThroughDate < bounds.monthEnd
      ? completedThroughDate
      : bounds.monthEnd;

  if (serviceEnd && serviceEnd < effectiveEnd) {
    effectiveEnd = serviceEnd;
  }

  if (effectiveEnd < effectiveStart) return 0;

  const totalDays =
    dateKeysInRange(bounds.monthStart, bounds.monthEnd).length;

  const completedServiceDays =
    dateKeysInRange(effectiveStart, effectiveEnd).length;

  return totalDays > 0
    ? Math.min(1, Math.max(0, completedServiceDays / totalDays))
    : 0;
}


export type PayrollAccrualServiceEvidence =
  | "verified"
  | "no_service"
  | "unavailable"
  | "invalid"
  | "locked_snapshot";

export function resolvePayrollAccrualServiceEvidence(
  entry: PayrollAccrualInput
): PayrollAccrualServiceEvidence {
  if (isPayrollSnapshotLocked(entry.status)) {
    return "locked_snapshot";
  }

  if (!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(entry.payrollMonth)) {
    return "invalid";
  }

  const [year, month] = entry.payrollMonth.split("-").map(Number);

  if (year < 100) return "invalid";

  const summary = entry.attendanceSummary;

  if (!summary) return "unavailable";

  const hasService = summary.hasServiceInMonth;
  const start = summary.servicePeriodStart;
  const end = summary.servicePeriodEnd;

  if (
    hasService !== undefined &&
    typeof hasService !== "boolean"
  ) {
    return "invalid";
  }

  const validDate = (value: unknown): value is string => {
    if (
      typeof value !== "string" ||
      !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)
    ) {
      return false;
    }

    const date = jsDateFromKey(value);

    return (
      Number.isFinite(date.getTime()) &&
      dateKeyFromUtcDate(date) === value
    );
  };

  if (start != null && !validDate(start)) return "invalid";
  if (end != null && !validDate(end)) return "invalid";

  const bounds = payrollMonthBounds(year, month);

  if (hasService === false) {
    if (start && end && start <= end &&
        start <= bounds.monthEnd &&
        end >= bounds.monthStart) {
      return "invalid";
    }

    return "no_service";
  }

  if (start && end && start > end) return "invalid";

  if (hasService !== true || !start || !end) {
    return "unavailable";
  }

  if (
    start > bounds.monthEnd ||
    end < bounds.monthStart
  ) {
    return "invalid";
  }

  return "verified";
}


export function payrollAccrualUnavailableReason(
  entry: PayrollAccrualInput,
  accrual: PayrollAccrualView = calculatePayrollAccrualView(entry)
): string | null {
  if (accrual.accrualAvailable) return null;

  if (accrual.serviceEvidence === "invalid") {
    return "بيانات الخدمة تحتاج مراجعة";
  }

  if (!entry.payrollSetupComplete) {
    return "إعداد الراتب غير مكتمل";
  }

  return "بيانات الخدمة غير متاحة";
}

export function payrollEarnedAmountOrNull(
  entry: PayrollAccrualInput,
  accrual: PayrollAccrualView = calculatePayrollAccrualView(entry)
): number | null {
  return accrual.accrualAvailable
    ? accrual.earnedToDateHalalas
    : null;
}

export function calculatePayrollAccrualView(
  entry: PayrollAccrualInput,
  now = new Date()
): PayrollAccrualView {
  const period = payrollAccrualPeriodStatus(entry.payrollMonth, now);

  const locked = isPayrollSnapshotLocked(entry.status);

  const service = entry.attendanceSummary;

  const serviceEvidence =
    resolvePayrollAccrualServiceEvidence(entry);

  const accrualAvailable =
    serviceEvidence === "locked_snapshot" ||
    (
      entry.payrollSetupComplete === true &&
      (
        serviceEvidence === "verified" ||
        serviceEvidence === "no_service"
      )
    );

  const progressRatio = locked
    ? 1
    : !accrualAvailable
      ? 0
      : payrollCalendarProgressRatio(
        entry.payrollMonth,
        period.completedThroughDate,
        service ?? undefined
      );

  const isPartial =
    !locked && (period.isPartial || progressRatio < 1);

  const baseAndAllowancesHalalas =
    numberValue(entry.baseSalaryHalalas) +
    numberValue(entry.allowancesHalalas);

  const accruedGrossHalalas = isPartial
    ? Math.round(baseAndAllowancesHalalas * progressRatio)
    : numberValue(entry.grossSalaryHalalas);

  const variableAdditionsHalalas =
    numberValue(entry.manualAdditionsHalalas) +
    numberValue(entry.overtimeValueHalalas);

  const earnedToDateHalalas = !accrualAvailable
    ? 0
    : !isPartial
      ? numberValue(entry.netSalaryHalalas)
      : progressRatio === 0
        ? 0
        : Math.max(
            0,
            Math.round(
              accruedGrossHalalas +
              variableAdditionsHalalas -
              numberValue(entry.totalDeductionsHalalas)
            )
          );

  return {
    payrollMonth: entry.payrollMonth,
    serviceEvidence,
    accrualAvailable,
    completedThroughDate: period.completedThroughDate,
    isPartial,
    progressRatio: Math.round(progressRatio * 10000) / 10000,
    accruedGrossHalalas,
    earnedToDateHalalas,
    expectedNetHalalas: numberValue(entry.netSalaryHalalas),
  };
}
