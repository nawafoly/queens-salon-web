import type { PayrollAccrualInput, PayrollAccrualView } from "./payrollAccrualAuthority";

export type CoreAccrualInput = PayrollAccrualInput & { accrualShadow?: unknown };

// Only consume the server projection; never calculate earned wages on the client.
export function readCorePayrollAccrual(entry: CoreAccrualInput): PayrollAccrualView {
  const raw = entry.accrualShadow as Partial<PayrollAccrualView> | null | undefined;
  const locked = entry.status === "approved" || entry.status === "paid";
  const valid = raw && raw.payrollMonth === entry.payrollMonth &&
    raw.expectedNetHalalas === entry.netSalaryHalalas &&
    typeof raw.accrualAvailable === "boolean" && typeof raw.isPartial === "boolean" &&
    typeof raw.progressRatio === "number" && raw.progressRatio >= 0 && raw.progressRatio <= 1 &&
    (raw.completedThroughDate === null || (typeof raw.completedThroughDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.completedThroughDate))) &&
    [raw.accruedGrossHalalas, raw.earnedToDateHalalas, raw.expectedNetHalalas].every(v => typeof v === "number" && Number.isSafeInteger(v)) &&
    (locked ? raw.serviceEvidence === "locked_snapshot" && raw.accrualAvailable && !raw.isPartial && raw.earnedToDateHalalas === entry.netSalaryHalalas :
      raw.serviceEvidence !== "locked_snapshot" && (!raw.accrualAvailable || (entry.payrollSetupComplete === true && ["verified", "no_service"].includes(String(raw.serviceEvidence))))) &&
    ["locked_snapshot", "verified", "no_service", "unavailable", "invalid"].includes(String(raw.serviceEvidence));
  if (valid) return raw as PayrollAccrualView;
  return { payrollMonth: entry.payrollMonth, serviceEvidence: "unavailable", accrualAvailable: false,
    completedThroughDate: null, isPartial: !locked, progressRatio: 0, accruedGrossHalalas: 0,
    earnedToDateHalalas: 0, expectedNetHalalas: entry.netSalaryHalalas ?? 0 };
}
export function corePayrollEarnedAmountOrNull(entry: CoreAccrualInput, view = readCorePayrollAccrual(entry)): number | null {
  return view.accrualAvailable ? view.earnedToDateHalalas : null;
}
export function corePayrollAccrualUnavailableReason(entry: CoreAccrualInput, view = readCorePayrollAccrual(entry)): string | null {
  if (view.accrualAvailable) return null;
  if (view.serviceEvidence === "invalid") return "بيانات الخدمة تحتاج مراجعة";
  if (!entry.payrollSetupComplete && entry.status !== "approved" && entry.status !== "paid") return "إعداد الراتب غير مكتمل";
  return "نتيجة الاستحقاق من الخادم غير متاحة";
}
