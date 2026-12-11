import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  CORE_ERROR_MESSAGES,
  coreErrorMessageOrFallback,
  getCoreErrorMessage,
  localizedCoreApiMessage,
  safeUnknownErrorMessage,
} from "../src/services/coreErrorMessages.ts";

test("registry translates leave type, annual entitlement, sick and statutory errors", () => {
  assert.equal(getCoreErrorMessage("core_leave:leave_type_required"), "يرجى اختيار نوع الإجازة.");
  assert.match(getCoreErrorMessage("core_leave:invalid_leave_type"), /نوع الإجازة.*غير صالح/);
  assert.match(getCoreErrorMessage("core_leave:conflicting_leave_type"), /قيم متعارضة/);
  assert.match(getCoreErrorMessage("core_annual_leave:insufficient_available_entitlement"), /استحقاق الإجازة السنوية/);
  assert.match(getCoreErrorMessage("core_sick_leave:documentation_verification_required"), /المستندات الطبية/);
  assert.match(getCoreErrorMessage("core_special_leave:hajj_requires_10_to_15_days"), /10 و15 يومًا/);
  assert.match(getCoreErrorMessage("core_special_leave:maternity_specialized_runtime_required"), /مسار التحقق المخصص/);
});

test("employee identity ownership errors have localized registry entries", () => {
  assert.match(
    getCoreErrorMessage("core_employee_request:employee_identity_mismatch"),
    /هوية الموظفة الحالية/
  );
  assert.match(
    getCoreErrorMessage("core_employee_request:employee_not_found"),
    /مساحة المؤسسة الحالية/
  );
});

test("every literal sick and special leave server error has a user-facing translation", async () => {
  const [sickSource, specialSource, leaveSource] = await Promise.all([
    readFile(new URL("../workers/core/repositories/sick-leave.js", import.meta.url), "utf8"),
    readFile(new URL("../workers/core/repositories/special-statutory-leave.js", import.meta.url), "utf8"),
    readFile(new URL("../workers/core/repositories/leaves.js", import.meta.url), "utf8"),
  ]);
  const sourceCodes = [
    ...sickSource.matchAll(/core_sick_leave:[a-z0-9_]+/g),
    ...specialSource.matchAll(/core_special_leave:[a-z0-9_]+/g),
  ].map(([code]) => code);

  for (const code of new Set(sourceCodes)) {
    assert.ok(getCoreErrorMessage(code), `Missing translation for ${code}`);
  }
  for (const type of ["maternity", "child_medical_care", "widow_muslim", "widow_non_muslim"]) {
    assert.ok(getCoreErrorMessage(`core_special_leave:${type}_specialized_runtime_required`));
  }
  for (const code of [
    "core_leave:leave_type_required",
    "core_leave:invalid_leave_type",
    "core_leave:conflicting_leave_type",
  ]) {
    assert.ok(leaveSource.includes(code), `Expected server validation code ${code}`);
    assert.ok(getCoreErrorMessage(code), `Missing translation for ${code}`);
  }
});

test("unknown and malformed codes never resolve to technical text", () => {
  for (const code of [
    "core_leave:unknown_code",
    "core_leave:constructor",
    "toString",
    "constructor",
    "__proto__",
    "",
    " core_leave:leave_type_required",
    null,
    undefined,
    42,
    { code: "core_leave:leave_type_required" },
  ]) {
    assert.equal(getCoreErrorMessage(code), undefined);
  }
  assert.equal(
    coreErrorMessageOrFallback("core_leave:unknown_code", "تعذر تنفيذ الطلب."),
    "تعذر تنفيذ الطلب."
  );
  assert.equal(safeUnknownErrorMessage("unknown_error_code", "تعذر تنفيذ الطلب."), "تعذر تنفيذ الطلب.");
  assert.equal(safeUnknownErrorMessage("HTTP 409", "تعذر تنفيذ الطلب."), "تعذر تنفيذ الطلب.");
  assert.equal(safeUnknownErrorMessage("تعذر الاتصال بالخدمة.", "تعذر تنفيذ الطلب."), "تعذر تنفيذ الطلب.");
});

test("registry uses own properties and cannot resolve inherited names", () => {
  for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    assert.equal(Object.prototype.hasOwnProperty.call(CORE_ERROR_MESSAGES, name), false);
    assert.equal(getCoreErrorMessage(name), undefined);
  }
  assert.equal(Object.isFrozen(CORE_ERROR_MESSAGES), true);
});

test("historical error-code mappings remain available without annual wording for time entitlements", () => {
  assert.ok(getCoreErrorMessage("core_annual_leave:service_start_date_required"));
  assert.ok(getCoreErrorMessage("core_employee_request:insufficient_leave_balance"));
  assert.ok(getCoreErrorMessage("core_employee_request:annual_leave_three_day_notice"));
  assert.ok(getCoreErrorMessage("core_employee_request:version_conflict"));
  assert.doesNotMatch(
    getCoreErrorMessage("core_annual_leave:insufficient_available_entitlement"),
    /رصيد/
  );
});

test("all historical mapped identifiers from the baseline remain registered", () => {
  const historicalCodes = [
    "core_annual_leave:leave_not_found",
    "core_annual_leave:service_start_date_required",
    "core_api:idempotency_in_progress",
    "core_api:idempotency_key_reused",
    "core_api:invalid_idempotency_key",
    "core_api:network_unavailable",
    "core_api:offline",
    "core_api:write_outcome_unknown",
    "core_approval_authority:active_owner_required",
    "core_approval_authority:concurrent_change",
    "core_approval_authority:delegation_requires_incumbent",
    "core_approval_authority:final_approver_required",
    "core_approval_authority:not_configured",
    "core_approval_authority:self_approval_forbidden",
    "core_approval_authority:self_assignment_forbidden",
    "core_auth:tenant_context_required",
    "core_auth:tenant_mismatch",
    "core_cashback:disabled",
    "core_cashback:insufficient_balance",
    "core_client:identity_conflict",
    "core_client:invalid_phone",
    "core_client:phone_conflict",
    "core_client_connect:conversation_closed",
    "core_client_connect:conversation_forbidden",
    "core_client_connect:conversation_restricted",
    "core_client_connect:disabled_for_client",
    "core_employee_request:annual_leave_three_day_notice",
    "core_employee_request:attendance_record_not_found",
    "core_employee_request:attendance_target_required",
    "core_employee_request:cannot_cancel_executed",
    "core_employee_request:employee_link_required",
    "core_employee_request:employee_salary_required",
    "core_employee_request:execute_requires_approval",
    "core_employee_request:execution_not_ready",
    "core_employee_request:execution_reference_missing",
    "core_employee_request:financial_payment_acknowledgement_required",
    "core_employee_request:financial_payment_signature_required",
    "core_employee_request:insufficient_annual_leave_balance",
    "core_employee_request:insufficient_leave_balance",
    "core_employee_request:invalid_leave_range",
    "core_employee_request:invalid_requested_days",
    "core_employee_request:invalid_transition",
    "core_employee_request:leave_effect_missing",
    "core_employee_request:leave_overlap",
    "core_employee_request:not_found",
    "core_employee_request:overtime_overlap",
    "core_employee_request:payroll_entry_required",
    "core_employee_request:permission_overlap",
    "core_employee_request:salary_advance_installment_cap_exceeded",
    "core_employee_request:salary_advance_payroll_locked",
    "core_employee_request:salary_certificate_addressee_required",
    "core_employee_request:salary_certificate_reviewer_signature_required",
    "core_employee_request:version_conflict",
    "core_hr:employee_changed",
    "core_hr:employee_write_precondition_required",
    "core_leave:entitlement_consumption_runtime_required",
    "core_leave:hr_review_resolution_required",
    "core_leave:insufficient_balance",
    "core_leave:not_found",
    "core_leave:statutory_validation_required",
    "core_payroll:aggregate_deduction_cap_exceeded",
    "core_payroll:attendance_deduction_not_present",
    "core_payroll:attendance_deferral_idempotency_conflict",
    "core_payroll:attendance_deferral_period_locked",
    "core_payroll:attendance_deferral_snapshot_stale",
    "core_payroll:attendance_deferral_source_payroll_locked",
    "core_payroll:attendance_deferral_target_must_be_future",
    "core_payroll:attendance_deferral_target_payroll_locked",
    "core_payroll:attendance_obligation_requires_canonical_path",
    "core_payroll:deduction_amount_required",
    "core_payroll:deduction_evidence_reference_required",
    "core_payroll:deduction_legal_class_required",
    "core_payroll:deduction_reason_required",
    "core_payroll:employee_not_active",
    "core_payroll:employee_not_payroll_eligible",
    "core_payroll:employer_loan_deduction_cap_exceeded",
    "core_payroll:judicial_deduction_cap_exceeded",
    "core_payroll:obligation_snapshot_stale",
    "core_payroll:obligation_target_payroll_locked",
    "core_payroll:written_consent_reference_required",
    "core_permission:cross_midnight_requires_review",
    "core_permission:interval_conflict",
    "core_weekly_rest_work:approved_leave_conflict",
    "core_weekly_rest_work:assignment_not_found",
    "core_weekly_rest_work:not_weekly_rest_day",
  ];
  assert.equal(new Set(historicalCodes).size, 85);
  for (const code of historicalCodes) {
    assert.ok(getCoreErrorMessage(code), `Historical mapping removed: ${code}`);
  }
});

test("registry source contains no duplicate object keys", async () => {
  const source = await readFile(new URL("../src/services/coreErrorMessages.ts", import.meta.url), "utf8");
  const keys = [...source.matchAll(/^\s*"([^"]+)"\s*:/gm)].map(([, key]) => key);
  assert.equal(new Set(keys).size, keys.length);
});

test("critical financial and entitlement messages match established server codes", async () => {
  const [annualLeave, leaves, timeEntitlements, payroll, advance, employeeRequests] = await Promise.all([
    readFile(new URL("../workers/core/repositories/annual-leave.js", import.meta.url), "utf8"),
    readFile(new URL("../workers/core/repositories/leaves.js", import.meta.url), "utf8"),
    readFile(new URL("../workers/core/repositories/leave-time-entitlements.js", import.meta.url), "utf8"),
    readFile(new URL("../workers/core/repositories/payroll.js", import.meta.url), "utf8"),
    readFile(new URL("../workers/core/repositories/employee-requests-legacy.js", import.meta.url), "utf8"),
    readFile(new URL("../workers/core/repositories/employee-requests.js", import.meta.url), "utf8"),
  ]);
  const serverCodes = [
    [annualLeave, "core_annual_leave:insufficient_available_entitlement"],
    [timeEntitlements, "core_comp_time:insufficient_balance"],
    [leaves, "core_leave:weekly_rest_requires_24h_block"],
    [leaves, "core_leave:overtime_comp_minutes_required"],
    [payroll, "core_payroll:employer_loan_deduction_cap_exceeded"],
    [payroll, "core_payroll:attendance_deferral_source_payroll_locked"],
    [advance, "core_employee_request:salary_advance_payroll_locked"],
    [advance, "core_employee_request:financial_payment_balance_ledger_missing"],
    [employeeRequests, "core_employee_request:salary_advance_installment_cap_exceeded"],
    [advance, "core_employee_request:financial_payment_acknowledgement_required"],
  ];
  for (const [source, code] of serverCodes) {
    assert.ok(source.includes(code), `Expected server code ${code}`);
    assert.ok(getCoreErrorMessage(code), `Missing translation for ${code}`);
  }
  assert.match(getCoreErrorMessage("core_comp_time:insufficient_balance"), /الاستحقاق الزمني/);
  assert.match(getCoreErrorMessage("core_annual_leave:insufficient_available_entitlement"), /الإجازة السنوية/);
  assert.match(getCoreErrorMessage("core_payroll:employer_loan_deduction_cap_exceeded"), /10%/);
  assert.match(getCoreErrorMessage("core_employee_request:salary_advance_payroll_locked"), /معتمد أو مدفوع/);
  assert.match(getCoreErrorMessage("core_employee_request:financial_payment_balance_ledger_missing"), /التعويض المالي/);
});

test("shared resolver uses only registry and localized HTTP fallbacks", () => {
  assert.equal(
    localizedCoreApiMessage(401, "core_auth:unknown", "core_auth:unknown"),
    "انتهت جلسة الدخول. سجّل الدخول مرة أخرى."
  );
  assert.equal(
    localizedCoreApiMessage(403, "core_auth:unknown", "core_auth:unknown"),
    "ليست لديك صلاحية لتنفيذ هذه العملية."
  );
  assert.equal(
    localizedCoreApiMessage(409, "core_test:conflict", "core_test:conflict"),
    "تعذر تنفيذ الإجراء بسبب تعارض في البيانات. راجع حالة العنصر وحدّثه ثم أعد المحاولة."
  );
  assert.equal(
    localizedCoreApiMessage(400, "core_test:invalid", "هذا السبب مفهوم للمستخدم."),
    "تعذر تنفيذ الإجراء لأن بعض البيانات غير صحيحة أو ناقصة. راجع الحقول المطلوبة."
  );
  assert.equal(
    localizedCoreApiMessage(409, "unknown_namespace:unknown_code", "unknown_namespace:unknown_code"),
    "تعذر تنفيذ الإجراء بسبب تعارض في البيانات. راجع حالة العنصر وحدّثه ثم أعد المحاولة."
  );
  assert.equal(
    localizedCoreApiMessage(422, "core_test:invalid", "HTTP 422"),
    "تعذر تنفيذ الإجراء لأن بعض البيانات غير صحيحة أو ناقصة. راجع الحقول المطلوبة."
  );
  assert.equal(
    localizedCoreApiMessage(408, "core_api:timeout", ""),
    "انتهت مهلة الاتصال بالخدمة الأساسية."
  );
  assert.equal(
    localizedCoreApiMessage(503, "core_api:internal", ""),
    "الخدمة الأساسية غير متاحة مؤقتًا."
  );
});

test("client services no longer define separate code-to-message maps", async () => {
  const [coreClient, employeeRequests] = await Promise.all([
    readFile(new URL("../src/services/coreApiClient.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/services/employeeRequests.ts", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(coreClient, /CORE_API_CODE_MESSAGES/);
  assert.doesNotMatch(employeeRequests, /EMPLOYEE_REQUEST_ERROR_LABELS/);
});


test("B03-F06-B6-D2 financial error registry coverage", () => {
  const codes = [
    "core_payroll:carryover_concurrent_mutation",
    "core_payroll:carryover_authority_mismatch",
    "core_payroll:approval_concurrent_mutation",
    "core_payroll:late_approval_concurrent_mutation",
    "core_payroll:approval_evidence_incomplete",
    "core_payroll:payroll_financial_evidence_conflict",
    "core_payroll:approval_snapshot_missing",
    "core_payroll:reopen_concurrent_mutation",
    "core_payroll:transaction_guard_conflict",
  ];
  assert.equal(new Set(codes).size, 9);
  for (const code of codes) {
    const message = getCoreErrorMessage(code);
    assert.ok(message, `Missing financial translation: ${code}`);
    assert.match(message, /[\u0600-\u06FF]/);
    assert.notEqual(message, code);
    assert.equal(localizedCoreApiMessage(409, code, "SQLITE_ERROR"), message);
  }
});


test("B03-F06-B6-D3 atomic payroll error normalization", async (t) => {
  const { AppError, normalizeError } = await import("./core/errors.js");
  for (const raw of [
    "CHECK constraint failed: transition_matches = 1",
    "D1_ERROR: CHECK constraint failed: transition_matches = 1: SQLITE_CONSTRAINT",
    "SQLITE_CONSTRAINT_CHECK: CHECK constraint failed: payroll_approval_transaction_guards.transition_matches",
  ]) {
    const result = normalizeError(new Error(raw));
    assert.equal(result.status, 409);
    assert.equal(result.code, "core_payroll:transaction_guard_conflict");
    assert.equal(result.message, result.code);
    assert.ok(getCoreErrorMessage(result.code));
  }
  const carryover = normalizeError(new Error("D1_ERROR: payroll_carryover_authority_mismatch: SQLITE_CONSTRAINT"));
  assert.equal(carryover.status, 409);
  assert.equal(carryover.code, "core_payroll:carryover_authority_mismatch");
  assert.ok(getCoreErrorMessage(carryover.code));
  const explicit = new AppError(409, "core_payroll:carryover_concurrent_mutation");
  assert.equal(normalizeError(explicit), explicit);
  t.mock.method(console, "error", () => {});
  for (const raw of ["D1_ERROR: database unavailable", "CHECK constraint failed: unrelated_column", "Unexpected transition_matches runtime error"]) {
    const result = normalizeError(new Error(raw));
    assert.equal(result.status, 500);
    assert.equal(result.code, "core_api:internal");
    assert.equal(result.message, "Internal core worker error");
  }
});

test("D4-B5-R1 payroll resolver runtime safety", async () => {
  const { payrollActionErrorMessage: resolve, getCoreErrorMessage, localizedCoreApiMessage } = await import("../src/services/coreErrorMessages.ts");
  const fallback = "تعذر تنفيذ عملية الرواتب.";
  const secrets = ["SQLITE_CONSTRAINT: payroll_entries", "SELECT * FROM payroll_entries", "F:/internal/workers/payroll.js", "Bearer fake-secret-token", "password=fake-secret"];
  for (const code of ["payroll_setup_incomplete", "payroll_not_approved", "manual_payroll_item_amount_required", "manual_payroll_item_reason_required", "payroll_entry_not_saved", "core_payroll:carryover_concurrent_mutation", "core_payroll:transaction_guard_conflict", "core_payroll:approval_snapshot_immutable", "core_api:write_outcome_unknown", "core_api:offline"]) {
    const expected = getCoreErrorMessage(code);
    assert.ok(expected, `Missing translation: ${code}`);
    assert.equal(resolve(code, fallback), expected);
    assert.equal(resolve(new Error(code), fallback), expected);
    assert.equal(resolve({ code, message: secrets[0] }, fallback), expected);
  }
  for (const secret of secrets) {
    assert.equal(resolve(new Error(secret), fallback), fallback);
    assert.equal(resolve(secret, fallback), fallback);
    assert.equal(resolve({ message: secret }, fallback), fallback);
    assert.equal(resolve({ code: "unknown_code", message: secret }, fallback), fallback);
  }
  for (const status of [400, 401, 403, 404, 408, 409, 422, 429, 500, 503]) {
    assert.equal(resolve({ status, code: "core_unknown:synthetic", message: secrets[0] }, fallback), localizedCoreApiMessage(status, "core_unknown:synthetic", ""));
  }
  for (const error of [null, undefined, 42, {}, "constructor", "__proto__", Object.create({ code: "payroll_setup_incomplete" }), { get code() { throw new Error(secrets[0]); } }, { get message() { throw new Error(secrets[1]); } }, new Proxy({}, { getOwnPropertyDescriptor() { throw new Error(secrets[2]); } })]) {
    assert.equal(resolve(error, fallback), fallback);
  }
});

test("D4-C1 payroll constraint classification", async (t) => {
  const { normalizeError } = await import("./core/errors.js");
  t.mock.method(console, "error", () => {});
  const codes = [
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
    "payroll_approval_snapshot_immutable",
    "payroll_approval_snapshot_duplicate",
    "payroll_carryover_authority_mismatch",
    "payroll_attendance_policy_locked_evidence",
    "payroll_attendance_policy_revision_mismatch",
    "payroll_attendance_policy_revision_required",
    "payroll_attendance_policy_snapshot_invalid",
    "payroll_attendance_policy_snapshot_required",
  ];
  assert.equal(codes.length, 20);
  for (const code of codes) {
    const result = normalizeError(new Error(`D1_ERROR: ${code}: SQLITE_CONSTRAINT`));
    assert.equal(result.status, 409, code);
    assert.equal(result.code, `core_payroll:${code.slice(8)}`);
    assert.ok(getCoreErrorMessage(result.code));
  }
  for (const raw of [
    "D1_ERROR: no such table: payroll_entries",
    "D1_ERROR: no such column: payroll_period_id",
    "D1_ERROR: database unavailable: payroll_entries",
    "SQLITE_CONSTRAINT: UNIQUE constraint failed: payroll_entries.id",
    "D1_ERROR: payroll_unknown_future_error: SQLITE_CONSTRAINT",
    "D1_ERROR: payroll_approval_snapshot_immutable_extra: SQLITE_CONSTRAINT",
  ]) {
    const result = normalizeError(new Error(raw));
    assert.equal(result.status, 500, raw);
    assert.equal(result.code, "core_api:internal");
    assert.equal(result.message, "Internal core worker error");
  }
});

test("D4-C2-B2 strict payroll constraint boundaries", async (t) => {
  const { classifyPayrollConstraintError: classify, normalizeError } = await import("./core/errors.js");
  t.mock.method(console, "error", () => {});
  const known = "payroll_approval_snapshot_immutable";
  for (const raw of [known, `D1_ERROR: ${known}: SQLITE_CONSTRAINT`, `SQLITE_CONSTRAINT_TRIGGER: ${known}`, `D1_ERROR: ${known}: SQLITE_CONSTRAINT_TRIGGER`, `D1_ERROR: ${known}: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_TRIGGER)`, `D1_ERROR: ${known}: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_CHECK)`]) {
    assert.equal(classify(new Error(raw)), "core_payroll:approval_snapshot_immutable");
    assert.equal(normalizeError(new Error(raw)).status, 409);
  }
  for (const raw of ["CHECK constraint failed: transition_matches = 1", "D1_ERROR: CHECK constraint failed: transition_matches = 1: SQLITE_CONSTRAINT", "SQLITE_CONSTRAINT_CHECK: CHECK constraint failed: payroll_approval_transaction_guards.transition_matches"]) {
    assert.equal(classify(new Error(raw)), "core_payroll:transaction_guard_conflict");
    assert.equal(normalizeError(new Error(raw)).status, 409);
  }
  for (const raw of [`D1_ERROR: database unavailable: ${known}`, `D1_ERROR: no such table: ${known}`, `D1_ERROR: network timeout ${known}: SQLITE_CONSTRAINT`, `Unexpected ${known} runtime error`, `${known}_extra`, `${known} ${known}`, "CHECK constraint failed: transition_matches = 10", "CHECK constraint failed: transition_matches = 1 OR 1=1", "CHECK constraint failed: unrelated_table.transition_matches", "Unexpected transition_matches runtime error", "D1_ERROR: payroll_unknown_future_error: SQLITE_CONSTRAINT", "SQLITE_CONSTRAINT: UNIQUE constraint failed: payroll_entries.id"]) {
    assert.equal(classify(new Error(raw)), null, raw);
    const result = normalizeError(new Error(raw));
    assert.equal(result.status, 500, raw);
    assert.equal(result.code, "core_api:internal");
    assert.equal(result.message, "Internal core worker error");
  }
});

test("D4-C2-B3 real SQLite payroll constraints", async (t) => {
  const { DatabaseSync } = await import("node:sqlite");
  const { classifyPayrollConstraintError, normalizeError } = await import("./core/errors.js");
  const { sqliteD1 } = await import("./test-support/sqlite-d1.mjs");
  t.mock.method(console, "error", () => {});
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  const db = sqliteD1(database);
  database.exec("CREATE TABLE financial_probe (id INTEGER PRIMARY KEY); CREATE TABLE trigger_probe (code TEXT); CREATE TABLE guard_probe (transition_matches INTEGER NOT NULL CHECK (transition_matches = 1));");
  const codes = [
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
    "payroll_approval_snapshot_immutable",
    "payroll_approval_snapshot_duplicate",
    "payroll_carryover_authority_mismatch",
    "payroll_attendance_policy_locked_evidence",
    "payroll_attendance_policy_revision_mismatch",
    "payroll_attendance_policy_revision_required",
    "payroll_attendance_policy_snapshot_invalid",
    "payroll_attendance_policy_snapshot_required",
  ];
  for (const code of codes) {
    database.exec(`CREATE TRIGGER probe_abort BEFORE INSERT ON trigger_probe BEGIN SELECT RAISE(ABORT, '${code}'); END;`);
    await assert.rejects(db.batch([db.prepare("INSERT INTO financial_probe VALUES (1)"), db.prepare("INSERT INTO trigger_probe VALUES (?)").bind(code)]), (error) => {
      assert.equal(classifyPayrollConstraintError(error), `core_payroll:${code.slice(8)}`);
      const normalized = normalizeError(error);
      assert.equal(normalized.status, 409);
      assert.equal(normalized.code, `core_payroll:${code.slice(8)}`);
      assert.ok(getCoreErrorMessage(normalized.code));
      return true;
    });
    assert.equal(database.prepare("SELECT COUNT(*) AS n FROM financial_probe").get().n, 0);
    assert.equal(database.prepare("SELECT COUNT(*) AS n FROM trigger_probe").get().n, 0);
    database.exec("DROP TRIGGER probe_abort");
  }
  await assert.rejects(db.batch([db.prepare("INSERT INTO financial_probe VALUES (2)"), db.prepare("INSERT INTO guard_probe VALUES (0)")]), (error) => {
    assert.equal(classifyPayrollConstraintError(error), "core_payroll:transaction_guard_conflict");
    assert.equal(normalizeError(error).status, 409);
    return true;
  });
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM financial_probe").get().n, 0);
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM guard_probe").get().n, 0);
  await assert.rejects(db.batch([db.prepare("INSERT INTO financial_probe VALUES (3)"), db.prepare("INSERT INTO payroll_approval_snapshot_immutable VALUES (1)")]), (error) => {
    assert.equal(classifyPayrollConstraintError(error), null);
    const normalized = normalizeError(error);
    assert.equal(normalized.status, 500);
    assert.equal(normalized.code, "core_api:internal");
    return true;
  });
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM financial_probe").get().n, 0);
  await db.batch([db.prepare("INSERT INTO financial_probe VALUES (4)"), db.prepare("INSERT INTO guard_probe VALUES (1)")]);
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM financial_probe").get().n, 1);
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM guard_probe").get().n, 1);
  console.log("VERIFIED_REAL_SQLITE_PAYROLL_CONSTRAINTS: 20/20");
  console.log("VERIFIED_REAL_SQLITE_TRANSACTION_ROLLBACK");
  console.log("VERIFIED_REAL_SQLITE_UNKNOWN_ERROR_500");
  console.log("VERIFIED_REAL_SQLITE_VALID_TRANSACTION_COMMIT");
});

test("D4-C2-B4 all SQL payroll constraints remain classified", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const { classifyPayrollConstraintError, normalizeError } = await import("./core/errors.js");
  const directory = new URL("../migrations/core/", import.meta.url);
  const codes = new Set();
  for (const file of readdirSync(directory).filter((name) => name.endsWith(".sql"))) {
    const sql = readFileSync(new URL(file, directory), "utf8");
    for (const match of sql.matchAll(/RAISE\s*\(\s*(?:ABORT|FAIL|ROLLBACK)\s*,\s*'(payroll_[a-z0-9_]+)'/gi)) codes.add(match[1]);
  }
  assert.ok(codes.size >= 20);
  for (const code of codes) {
    const raw = new Error(`D1_ERROR: ${code}: SQLITE_CONSTRAINT`);
    const expected = `core_payroll:${code.slice(8)}`;
    assert.equal(classifyPayrollConstraintError(raw), expected, code);
    assert.equal(normalizeError(raw).status, 409, code);
    assert.ok(getCoreErrorMessage(expected), `Missing translation: ${expected}`);
  }
  console.log(`VERIFIED_SQL_PAYROLL_CONSTRAINT_COVERAGE: ${codes.size}/${codes.size}`);
});

test("D4-D1 payroll error code extraction safety", async () => {
  const { knownPayrollErrorCode: extract, payrollActionErrorMessage: resolve, getCoreErrorMessage } = await import("../src/services/coreErrorMessages.ts");
  const fallback = "تعذر تنفيذ عملية الرواتب.";
  const known = "core_payroll:carryover_concurrent_mutation";
  const unknownOutcome = "core_api:write_outcome_unknown";
  const secret = "D1_ERROR: SELECT * FROM payroll_entries WHERE password=fake-secret";
  for (const code of [known, unknownOutcome, "manual_payroll_item_amount_required", "core_payroll:attendance_policy_revision_mismatch", "core_payroll:attendance_policy_snapshot_required", "core_payroll:preview_unavailable"]) {
    assert.ok(getCoreErrorMessage(code));
    assert.equal(extract(code), code);
    assert.equal(extract(new Error(code)), code);
    assert.equal(extract({ code, message: secret }), code);
    assert.equal(resolve({ code, message: secret }, fallback), getCoreErrorMessage(code));
  }
  for (const value of [null, undefined, false, 123, {}, secret, new Error(secret), "constructor", "__proto__", { code: "unknown", message: known }, Object.create({ code: known }), Object.create({ message: known }), new Proxy({}, { getOwnPropertyDescriptor() { throw new Error(secret); } })]) {
    assert.equal(extract(value), "");
    assert.equal(resolve(value, fallback), fallback);
  }
  let getterCalls = 0;
  const accessor = { get code() { getterCalls++; throw new Error(secret); }, get message() { getterCalls++; throw new Error(secret); } };
  assert.equal(extract(accessor), "");
  assert.equal(resolve(accessor, fallback), fallback);
  assert.equal(getterCalls, 0);
  assert.equal(resolve({ status: 0, code: unknownOutcome, message: secret }, fallback), getCoreErrorMessage(unknownOutcome));
  assert.equal(extract({ status: 0, code: unknownOutcome, message: secret }), unknownOutcome);
  console.log("VERIFIED_PAYROLL_ERROR_CODE_EXTRACTION_SAFETY");
  console.log("VERIFIED_PAYROLL_UNKNOWN_WRITE_OUTCOME_PRESERVED");
});

test("D4-D2 payroll UI consumers do not expose raw errors", async () => {
  const { readFileSync } = await import("node:fs");
  const files = ["../src/pages/DashboardPayroll.tsx", "../src/pages/payroll/PayrollComplianceWorkspace.tsx", "../src/services/CorePayrollService.ts"];
  for (const file of files) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.match(source, /payrollActionErrorMessage/);
    assert.doesNotMatch(source, /(?:loadError|actionError|settlementError)\?\.message\s*\|\|/, file);
    assert.doesNotMatch(source, /function\s+payrollActionErrorMessage\s*\(/, file);
    assert.doesNotMatch(source, /function\s+lateApprovalCoreErrorCode\s*\(/, file);
  }
  const service = readFileSync(new URL(files[2], import.meta.url), "utf8");
  assert.doesNotMatch(service, /text\(\(error as any\)\?\.message\)\s*\|\|/);
  assert.match(service, /core_payroll:preview_unavailable/);
  console.log("VERIFIED_PAYROLL_UI_ERROR_CONSUMER_CONTRACTS");
});
