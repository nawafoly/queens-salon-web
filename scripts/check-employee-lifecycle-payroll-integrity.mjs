import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const root = process.cwd();
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const failures = [];
const requireText = (file, text, message) => {
  if (!read(file).includes(text)) failures.push(message);
};
const rejectText = (file, text, message) => {
  if (read(file).includes(text)) failures.push(message);
};

requireText(
  "workers/core/d1.js",
  "export function canonicalIdCandidates",
  "Core must expose one canonical alias-candidate primitive."
);

for (const guard of [
  "const employeeId = normalizeId(query.employeeId || query.employee_id);",
  "const canonicalEmployeeId = normalizeId(row.employee_id);",
  "assertCanonicalSalaryAdvanceCap(row);",
  "employerLoanDeductionCapHalalas(capBaseHalalas)",
]) {
  requireText("workers/core/repositories/payroll.js", guard, `Payroll canonical guard missing: ${guard}`);
}
requireText(
  "workers/core/repositories/payroll.js",
  "Salary-advance installments own their own immutable rescheduling ledger.",
  "Generic payroll deferrals must explicitly exclude salary-advance ledger ownership."
);
rejectText(
  "workers/core/repositories/payroll.js",
  "canonicalDeferrableManualDeductionsHalalas +\n    canonicalAdvanceHalalas;",
  "Generic partial payroll deferral must not silently defer salary advances."
);

for (const guard of [
  "canonicalIdCandidates(employeeId)",
  "aliasEmployeeIds = employeeIds.filter",
  "placeholders(aliasEmployeeIds.length)",
  "sa.employee_id = ?${employeeAliasClause}",
  "employeeId: normalizeId(row.employee_id)",
]) {
  requireText("workers/core/repositories/salary-advance-deferrals.js", guard, `Salary-advance scoped alias guard missing: ${guard}`);
}

for (const guard of [
  "async function assertSalaryAdvanceSchedulePossible",
  "employerLoanDeductionCapHalalas(fixedActualWageHalalas)",
  "core_employee_request:salary_advance_installment_cap_exceeded",
  "minimumInstallmentCount",
]) {
  requireText("workers/core/repositories/employee-requests.js", guard, `Salary-advance creation guard missing: ${guard}`);
}

for (const guard of [

  "normalizeId(row.employee_id) === normalizeId(actor.employeeId)",
]) {
  requireText("workers/core/repositories/employee-requests-legacy.js", guard, `Employee request canonical identity guard missing: ${guard}`);
}

for (const guard of [
  "employeeId: normalizeEmployeeIdentityId(query.employeeId)",
]) {
  requireText("src/services/CoreHrService.ts", guard, `CoreHrService payroll identity guard missing: ${guard}`);
}

requireText(
  "src/services/coreErrorMessages.ts",
  '"core_payroll:employer_loan_deduction_cap_exceeded"',
  "Payroll employer-loan cap must have a specific user-facing reason."
);
requireText(
  "src/services/coreErrorMessages.ts",
  '"core_employee_request:salary_advance_installment_cap_exceeded"',
  "Salary-advance schedule cap must have a specific user-facing reason."
);

requireText("workers/core/repositories/employee-request-ownership.js", "const requestedEmployeeId = identityValue(data, EMPLOYEE_ID_FIELDS);", "Canonical authority guard missing: const requestedEmployeeId = identityValue(data, EMPLOYEE_ID_FIELDS);");
requireText("workers/core/repositories/employee-request-ownership.js", "const requestedEmployeeUid = identityValue(data, EMPLOYEE_UID_FIELDS);", "Canonical authority guard missing: const requestedEmployeeUid = identityValue(data, EMPLOYEE_UID_FIELDS);");
requireText("workers/core/repositories/employee-request-ownership.js", "if (new Set(values).size > 1) identityMismatch();", "Canonical authority guard missing: if (new Set(values).size > 1) identityMismatch();");
requireText("workers/core/repositories/employee-request-ownership.js", "WHERE salon_id = ?", "Canonical authority guard missing: WHERE salon_id = ?");
requireText("workers/core/repositories/employee-request-ownership.js", "AND id = ?", "Canonical authority guard missing: AND id = ?");
requireText("workers/core/repositories/employee-request-ownership.js", "AND firebase_uid = ?", "Canonical authority guard missing: AND firebase_uid = ?");
requireText("workers/core/repositories/employee-request-ownership.js", "if (linkedRows.length !== 1)", "Canonical authority guard missing: if (linkedRows.length !== 1)");
requireText("workers/core/repositories/employee-request-ownership.js", "if (!requestedProfile || requestedProfile.id !== linkedProfile.id)", "Canonical authority guard missing: if (!requestedProfile || requestedProfile.id !== linkedProfile.id)");
requireText("workers/core/repositories/employee-request-ownership.js", "return identityFromProfile(linkedProfile);", "Canonical authority guard missing: return identityFromProfile(linkedProfile);");
requireText("workers/core/repositories/employee-request-ownership.js", "await options.authorizeCrossEmployee();", "Canonical authority guard missing: await options.authorizeCrossEmployee();");
requireText("workers/core/repositories/employee-request-ownership.js", "core_employee_request:cross_employee_forbidden", "Canonical authority guard missing: core_employee_request:cross_employee_forbidden");
requireText("workers/core/repositories/employee-requests-legacy.js", "const identity = await resolveEmployeeRequestIdentity(", "Canonical authority guard missing: const identity = await resolveEmployeeRequestIdentity(");
requireText("workers/core/repositories/salary-certificate-requests.js", "const identity = await resolveEmployeeRequestIdentity(", "Canonical authority guard missing: const identity = await resolveEmployeeRequestIdentity(");
requireText("src/services/coreApiClient.ts", "localizedCoreApiMessage(response.status, code, \"\")", "Canonical authority guard missing: localizedCoreApiMessage(response.status, code, \"\")");

if (failures.length) {
  console.error("Employee lifecycle payroll integrity guard failed:\n");
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exit(1);
}

console.log("Employee lifecycle payroll integrity guard passed.");
