import { dbFirst } from "../d1.js";
import { AppError } from "../errors.js";

const MONEY_FIELDS = Object.freeze([
  "base_salary_halalas",
  "housing_allowance_halalas",
  "transportation_allowance_halalas",
  "other_allowances_halalas",
]);

function historicalError(code, status = 400) {
  return new AppError(status, `core_payroll:${code}`);
}

export function validateHistoricalPayrollMonth(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(value) ||
    value.startsWith("0000-")
  ) {
    throw historicalError("historical_month_invalid");
  }

  return value;
}

function validateIdentity(value) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value !== value.trim()
  ) {
    throw historicalError("historical_identity_invalid");
  }

  return value;
}

export function validateHistoricalPayrollAmounts(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw historicalError("historical_settings_invalid");
  }

  const result = {};

  for (const field of MONEY_FIELDS) {
    const value = input[field];

    if (
      !Number.isSafeInteger(value) ||
      value < 0 ||
      (field === "base_salary_halalas" && value === 0)
    ) {
      throw historicalError("historical_salary_invalid");
    }

    result[field] = value;
  }

  const total = MONEY_FIELDS.reduce(
    (sum, field) => sum + result[field],
    0
  );

  if (!Number.isSafeInteger(total)) {
    throw historicalError("historical_salary_invalid");
  }

  return result;
}

export function validateHistoricalPayrollReason(value) {
  if (typeof value !== "string") {
    throw historicalError("historical_reason_required");
  }

  const reason = value.trim();

  if (reason.length < 5 || reason.length > 1000) {
    throw historicalError("historical_reason_required");
  }

  return reason;
}

export function validateHistoricalPayrollRevision(value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw historicalError("historical_revision_invalid", 409);
  }

  return value;
}

function validateStoredSettings(row, salonId, employeeId, month) {
  if (
    row.salon_id !== salonId ||
    row.employee_id !== employeeId ||
    row.payroll_month !== month
  ) {
    throw historicalError("historical_identity_mismatch", 409);
  }

  validateHistoricalPayrollAmounts(row);

  if (validateHistoricalPayrollRevision(row.revision) < 1) {
    throw historicalError("historical_revision_invalid", 409);
  }

  validateHistoricalPayrollReason(row.correction_reason);

  return row;
}

export async function readHistoricalPayrollSettings(
  db,
  salonId,
  employeeId,
  payrollMonth
) {
  const salon = validateIdentity(salonId);
  const employee = validateIdentity(employeeId);
  const month = validateHistoricalPayrollMonth(payrollMonth);

  const row = await dbFirst(
    db,
    `SELECT *
     FROM payroll_historical_settings
     WHERE salon_id = ?
       AND employee_id = ?
       AND payroll_month = ?
     LIMIT 1`,
    [salon, employee, month]
  );

  if (!row) return null;

  return validateStoredSettings(row, salon, employee, month);
}

export function resolveHistoricalPayrollEmployment(
  employment,
  settings,
  identity
) {
  if (!employment || typeof employment !== "object") {
    throw historicalError("historical_employee_missing", 409);
  }

  const salonId = validateIdentity(identity?.salonId);
  const employeeId = validateIdentity(identity?.employeeId);
  const month = validateHistoricalPayrollMonth(
    identity?.payrollMonth
  );

  if (
    employment.salon_id !== salonId ||
    employment.employee_id !== employeeId
  ) {
    throw historicalError("historical_identity_mismatch", 409);
  }

  if (!settings) {
    return {
      employment: { ...employment },
      source: "employee_employment",
      revision: 0,
    };
  }

  validateStoredSettings(settings, salonId, employeeId, month);

  return {
    employment: {
      ...employment,
      ...validateHistoricalPayrollAmounts(settings),
    },
    source: "payroll_historical_settings",
    revision: settings.revision,
  };
}


export async function saveHistoricalPayrollSettings(db, input) {
  if (!input || typeof input !== "object") {
    throw historicalError("historical_settings_invalid");
  }

  const salonId = validateIdentity(input.salonId);
  const employeeId = validateIdentity(input.employeeId);
  const payrollMonth = validateHistoricalPayrollMonth(
    input.payrollMonth
  );

  const actorUid = validateIdentity(input.actorUid);

  const expectedRevision =
    validateHistoricalPayrollRevision(input.expectedRevision);

  const amounts = validateHistoricalPayrollAmounts(input.amounts);

  const reason = validateHistoricalPayrollReason(
    input.correctionReason
  );

  if (expectedRevision >= Number.MAX_SAFE_INTEGER) {
    throw historicalError("historical_revision_invalid", 409);
  }

  const now = new Date().toISOString();

  const values = MONEY_FIELDS.map(
    (field) => amounts[field]
  );

  let statement;

  if (expectedRevision === 0) {
    statement = db.prepare(`
      INSERT INTO payroll_historical_settings (
        salon_id,
        employee_id,
        payroll_month,
        base_salary_halalas,
        housing_allowance_halalas,
        transportation_allowance_halalas,
        other_allowances_halalas,
        correction_reason,
        revision,
        created_by_uid,
        updated_by_uid,
        created_at,
        updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
      ON CONFLICT (
        salon_id,
        employee_id,
        payroll_month
      ) DO NOTHING
      RETURNING *
    `).bind(
      salonId,
      employeeId,
      payrollMonth,
      ...values,
      reason,
      actorUid,
      actorUid,
      now,
      now
    );
  } else {
    statement = db.prepare(`
      UPDATE payroll_historical_settings
      SET
        base_salary_halalas = ?,
        housing_allowance_halalas = ?,
        transportation_allowance_halalas = ?,
        other_allowances_halalas = ?,
        correction_reason = ?,
        revision = revision + 1,
        updated_by_uid = ?,
        updated_at = ?
      WHERE salon_id = ?
        AND employee_id = ?
        AND payroll_month = ?
        AND revision = ?
      RETURNING *
    `).bind(
      ...values,
      reason,
      actorUid,
      now,
      salonId,
      employeeId,
      payrollMonth,
      expectedRevision
    );
  }

  const row = await statement.first();

  if (!row) {
    throw historicalError("historical_revision_invalid", 409);
  }

  try {
    return validateStoredSettings(row, salonId, employeeId, payrollMonth);
  } catch {
    // The write may already have committed. Never report a pre-write rejection.
    throw historicalError("historical_save_unverified", 500);
  }
}

/**
 * Canonical wage authority version.
 *
 * Legacy employment versions remain unchanged.
 * Historical versions bind the payroll month, historical
 * revision and current employment policy version together.
 */
export function buildPayrollWageSourceVersion(employment) {
  if (!employment || typeof employment !== "object") {
    throw historicalError("historical_settings_invalid");
  }

  const masterVersion =
    typeof employment.updated_at === "string"
      ? employment.updated_at.trim() || null
      : null;

  const source = employment.payroll_wage_source;

  if (source === undefined || source === "employee_employment") {
    if (
      employment.payroll_wage_source_revision !== undefined &&
      employment.payroll_wage_source_revision !== 0
    ) {
      throw historicalError("historical_revision_invalid", 409);
    }

    return masterVersion;
  }

  if (source !== "payroll_historical_settings") {
    throw historicalError("historical_settings_invalid", 409);
  }

  const month = validateHistoricalPayrollMonth(
    employment.payroll_wage_source_month
  );

  const revision = validateHistoricalPayrollRevision(
    employment.payroll_wage_source_revision
  );

  if (revision < 1 || !masterVersion) {
    throw historicalError("historical_revision_invalid", 409);
  }

  return JSON.stringify([
    "historical-wage-v1",
    month,
    revision,
    masterVersion
  ]);
}
