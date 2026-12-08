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

  // D1 approval guards use RAISE(ABORT, 'payroll_*'). Cloudflare wraps those
  // in D1/SQLite constraint errors. They are domain conflicts, not service
  // outages, so preserve the payroll code instead of returning HTTP 500.
  if (
    /D1_ERROR|SQLITE_CONSTRAINT|constraint failed/i.test(message)
  ) {
    const payrollTrigger =
      message.match(/\b(payroll_[a-z0-9_]+)\b/i)?.[1];

    if (payrollTrigger) {
      return new AppError(
        409,
        `core_payroll:${payrollTrigger.replace(
          /^payroll_/i,
          ""
        )}`,
        payrollTrigger
      );
    }
  }

  console.error("core-worker unhandled error", { message });
  return new AppError(500, "core_api:internal", "Internal core worker error");
}
