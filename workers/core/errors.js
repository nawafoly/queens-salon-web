// CORE D1 ONLY — do not add Firestore fallback.

export class AppError extends Error {
  constructor(status, code, message = code, details) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const CONFLICT_INVARIANT_CODES = [
  "core_booking:employee_not_active",
  "core_hr:offboarding_future_bookings_require_reassignment",
  "core_hr:offboarding_post_end_date_activity_conflict",
  "core_hr:employee_rehire_requires_lifecycle_operation",
];

const PAYROLL_CONSTRAINT_CODES = new Set([
  "payroll_historical_audit_immutable",
  "payroll_historical_employee_missing",
  "payroll_historical_identity_immutable",
  "payroll_historical_revision_invalid",
  "payroll_historical_settings_delete_forbidden",
  "payroll_historical_settings_locked",
  "payroll_historical_settings_invalid",
  "payroll_reconciled_overtime_snapshot_stale",
  "payroll_reconciled_overtime_hours_mismatch",
  "payroll_reconciled_overtime_value_mismatch",
  "payroll_reconciled_overtime_value_formula_mismatch",
  "payroll_deduction_legal_class_required",
  "payroll_written_consent_reference_required",
  "payroll_deduction_evidence_reference_required",
  "payroll_obligation_deduction_class_required",
  "payroll_obligation_deduction_evidence_required",
  "payroll_judicial_deduction_cap_exceeded",
  "payroll_employer_loan_deduction_cap_exceeded",
  "payroll_aggregate_deduction_cap_exceeded",
  "payroll_settlement_operation_evidence_mismatch",
  "payroll_settlement_operation_immutable",
  "payroll_approval_snapshot_immutable",
  "payroll_approval_snapshot_duplicate",
  "payroll_carryover_authority_mismatch",
  "payroll_attendance_policy_locked_evidence",
  "payroll_attendance_policy_revision_mismatch",
  "payroll_attendance_policy_revision_required",
  "payroll_attendance_policy_snapshot_invalid",
  "payroll_attendance_policy_snapshot_required",
]);

export function classifyPayrollConstraintError(error) {
  const message = typeof error === "string" ? error : error instanceof Error ? error.message : "";
  if (typeof message !== "string") return null;
  const payload = message.trim()
    .replace(/^D1_ERROR:\s*/, "")
    .replace(/^SQLITE_CONSTRAINT(?:_CHECK|_TRIGGER)?:\s*/, "")
    .replace(/:\s*SQLITE_CONSTRAINT(?:_CHECK|_TRIGGER)?(?: \(extended: SQLITE_CONSTRAINT_(?:CHECK|TRIGGER)\))?$/, "");
  if (/^CHECK constraint failed:\s*(?:transition_matches\s*=\s*1|payroll_approval_transaction_guards\.transition_matches)$/.test(payload)) {
    return "core_payroll:transaction_guard_conflict";
  }
  if (PAYROLL_CONSTRAINT_CODES.has(payload)) {
    return `core_payroll:${payload.slice(8)}`;
  }
  return null;
}

export function normalizeError(error) {
  if (error instanceof AppError) return error;
  if (Number.isInteger(error?.status) && typeof error?.code === "string") {
    return new AppError(error.status, error.code, error.message || error.code, error.details);
  }
  if (typeof error?.code === "string" && error.code.startsWith("core_")) {
    const status = error.code.includes("conflict") || CONFLICT_INVARIANT_CODES.includes(error.code) ? 409 : 400;
    return new AppError(status, error.code, error.message || error.code);
  }
  const message = error instanceof Error ? error.message : String(error || "");
  const embeddedInvariantCode = CONFLICT_INVARIANT_CODES.find((code) => message.includes(code));
  if (embeddedInvariantCode) {
    return new AppError(409, embeddedInvariantCode, embeddedInvariantCode);
  }

  if (/\b(?:employee_leave_overlap|admin_direct_leave_overlap)\b/i.test(message)) {
    return new AppError(
      409,
      "core_employee_request:leave_overlap",
      "core_employee_request:leave_overlap"
    );
  }

  // A closed accounting day is a write-boundary conflict, not an outage.
  // SQLite/Cloudflare may wrap RAISE(ABORT) differently across runtimes.
  if (/\bfinancial_invalid_accounting_date\b/i.test(message)) {
    return new AppError(422, "core_finance:invalid_accounting_date", "Invalid financial accounting date");
  }
  if (/\bfinancial_day_closed\b/i.test(message)) {
    return new AppError(409, "core_finance:financial_day_closed", "Financial day is closed");
  }
  if (/\bfinancial_day_closing_immutable\b/i.test(message)) {
    return new AppError(409, "core_day_audit:closing_immutable", "Closed financial day cannot be modified");
  }

  const payrollConstraintCode = classifyPayrollConstraintError(error);
  if (payrollConstraintCode) {
    return new AppError(409, payrollConstraintCode, payrollConstraintCode);
  }

  console.error("core-worker unhandled error", { message });
  return new AppError(500, "core_api:internal", "Internal core worker error");
}
