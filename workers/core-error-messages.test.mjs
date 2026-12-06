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
