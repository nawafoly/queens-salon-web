import type { PayrollEntryView } from "../../services/CorePayrollService";

type Event = Record<string, unknown>;
type ReviewEntry = Pick<PayrollEntryView, "status" | "auditLog" | "paidAt" | "approvedAt" | "payrollMonth">;
const riyadhDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Riyadh", calendar: "gregory", numberingSystem: "latn",
  day: "2-digit", month: "2-digit", year: "numeric",
});

// Calendar dates are already effective dates. Only timestamps have a time zone.
export function payrollDateKey(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value)) return "";
  const day = value.slice(0, 10);
  const parsed = new Date(day + "T00:00:00Z");
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) return "";
  if (value.length === 10) return day;
  if (!/(?:Z|[+-]\d\d:\d\d)$/.test(value)) return "";
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime())) return "";
  const parts = riyadhDay.formatToParts(instant);
  return ["year", "month", "day"].map(key => parts.find(p => p.type === key)?.value).join("-");
}

export function evidenceHalalas(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function currentApproval(log: Event[] | undefined) {
  return [...(Array.isArray(log) ? log : [])].reverse()
    .find(e => ["approved", "late_approval_recorded", "reopened"].includes(String(e?.action)));
}

export function payrollPaymentReview(entry: ReviewEntry) {
  const locked = entry.status === "paid" || entry.status === "approved";
  const log = Array.isArray(entry.auditLog) ? entry.auditLog : [];
  const approval = locked ? currentApproval(log) : undefined;
  const late = approval?.action === "late_approval_recorded" ? approval : undefined;
  // Do not resurrect a payment from before a reversal or a new approval.
  const last = entry.status === "paid" ? [...log].reverse().find(e =>
    ["paid","unpaid","payment_reversed","reopened","approved","late_approval_recorded"].includes(String(e?.action))
  ) : undefined;
  const paid = last?.action === "paid" ? last : undefined;
  const actual = payrollDateKey(paid?.actualPaymentDate);
  const registered = entry.status === "paid" ? payrollDateKey(entry.paidAt) || payrollDateKey(paid?.at) : "";
  return {
    approvalDate: locked ? payrollDateKey(late?.effectiveApprovalDate) || payrollDateKey(entry.approvedAt) : "",
    approvalRegistered: locked && approval?.action !== "reopened" ? payrollDateKey(approval?.at) : "",
    actualDate: actual >= entry.payrollMonth + "-01" && (!registered || actual <= registered) ? actual : "",
    registered,
    actualHalalas: evidenceHalalas(paid?.actualPaymentHalalas),
    late,
  };
}

export type ActiveDeferral = { targetPayrollMonth: string; amountHalalas: number };

export function activeDeferrals(value: unknown, month: string): ActiveDeferral[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: ActiveDeferral[] = [];
  for (const row of value) {
    const target = row?.targetPayrollMonth;
    const amount = evidenceHalalas(row?.amountHalalas);
    if (typeof target !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(target) || target <= month || !amount) return undefined;
    result.push({targetPayrollMonth:target,amountHalalas:amount});
  }
  return result;
}

// A difference alone cannot prove a deferral. The persisted total already
// excludes active deferrals. This is a presentation check, never a new deduction.
export function deductionReview(entry: Pick<PayrollEntryView, "activeDeferrals" | "payrollMonth">,
  components: number, recorded: number) {
  const rows = activeDeferrals(entry.activeDeferrals, entry.payrollMonth);
  const deferred = rows?.reduce((sum,row) => sum + row.amountHalalas, 0) ?? 0;
  return {
    known: rows !== undefined,
    deferred,
    targets: rows?.map(row => row.targetPayrollMonth + " (" + (row.amountHalalas / 100).toFixed(2) + " ر.س)").join("، ") || "",
    difference: components - deferred - recorded,
  };
}

// Preview timestamps describe the calculation, never the persisted draft.
// A new review and save is required if the displayed financial inputs changed.
export function previewPaymentRevision(saved: PayrollEntryView | undefined, preview: PayrollEntryView) {
  if (!saved?.saved || !saved.id || !saved.paymentRevision || !preview.payrollSetupComplete ||
      !["draft", "reviewed"].includes(saved.status)) return undefined;
  const fields = [
    "employeeId","payrollMonth","status","grossSalaryHalalas","totalDeductionsHalalas",
    "netSalaryHalalas","baseSalaryHalalas","allowancesHalalas","manualAdditionsHalalas",
    "manualDeductionsHalalas","advancesHalalas","absenceDeductionHalalas",
    "missingHoursDeductionHalalas","insuranceDeductionHalalas","overtimeValueHalalas",
  ] as const;
  return fields.every(key => saved[key] === preview[key]) ? saved.paymentRevision : undefined;
}
