import test from "node:test";
import assert from "node:assert/strict";

import { normalizeError } from "./core/errors.js";

import {
  validateHistoricalPayrollMonth,
  validateHistoricalPayrollAmounts,
  validateHistoricalPayrollReason,
  validateHistoricalPayrollRevision,
  readHistoricalPayrollSettings,
  resolveHistoricalPayrollEmployment,
} from "./core/repositories/payroll-historical-settings.js";

const identity = {
  salonId: "salon-a",
  employeeId: "emp-1",
  payrollMonth: "2026-08",
};

const master = Object.freeze({
  salon_id: "salon-a",
  employee_id: "emp-1",
  base_salary_halalas: 500000,
  housing_allowance_halalas: 50000,
  transportation_allowance_halalas: 20000,
  other_allowances_halalas: 0,
  attendance_payroll_mode: "required",
  payroll_eligible: 1,
  employment_status: "active",
  social_insurance_category: "non_saudi",
  updated_at: "master-version-1",
});

const historical = Object.freeze({
  salon_id: "salon-a",
  employee_id: "emp-1",
  payroll_month: "2026-08",
  base_salary_halalas: 300000,
  housing_allowance_halalas: 25000,
  transportation_allowance_halalas: 10000,
  other_allowances_halalas: 0,
  revision: 1,
  correction_reason: "Documented historical salary",
});

function mockDb(row) {
  return {
    prepare(sql) {
      assert.match(sql, /salon_id\s*=\s*\?/);
      assert.match(sql, /employee_id\s*=\s*\?/);
      assert.match(sql, /payroll_month\s*=\s*\?/);

      return {
        bind(...args) {
          assert.deepEqual(args, [
            "salon-a", "emp-1", "2026-08",
          ]);

          return {
            async first() {
              return row;
            },
          };
        },
      };
    },
  };
}

test("valid month accepted", () => {
  assert.equal(validateHistoricalPayrollMonth("2026-08"), "2026-08");
});

test("invalid months rejected", () => {
  for (const value of [
    "2026-00", "2026-13", "2026-8",
    "0000-01", null, 202608, "2026-08-01",
  ]) {
    assert.throws(() => validateHistoricalPayrollMonth(value));
  }
});

test("invalid month is normalized as a client error", () => {
  assert.throws(
    () => validateHistoricalPayrollMonth("invalid"),
    (error) => {
      const result = normalizeError(error);
      assert.equal(result.status, 400);
      assert.equal(result.code, "core_payroll:historical_month_invalid");
      return true;
    }
  );
});

test("salary requires positive integer halalas", () => {
  for (const value of [0, -1, 1.5, "300000", NaN, Infinity]) {
    assert.throws(() => validateHistoricalPayrollAmounts({
      ...historical,
      base_salary_halalas: value,
    }));
  }
});

test("invalid allowances rejected", () => {
  for (const value of [-1, undefined, null, 0.5]) {
    assert.throws(() => validateHistoricalPayrollAmounts({
      ...historical,
      housing_allowance_halalas: value,
    }));
  }
});

test("aggregate overflow rejected", () => {
  assert.throws(() => validateHistoricalPayrollAmounts({
    ...historical,
    base_salary_halalas: Number.MAX_SAFE_INTEGER,
  }));
});

test("correction reason validated", () => {
  for (const value of ["", "   ", "abc", null, "x".repeat(1001)]) {
    assert.throws(() => validateHistoricalPayrollReason(value));
  }

  assert.equal(
    validateHistoricalPayrollReason("  Documented salary  "),
    "Documented salary"
  );
});

test("revision validated", () => {
  assert.equal(validateHistoricalPayrollRevision(0), 0);
  assert.equal(validateHistoricalPayrollRevision(1), 1);

  for (const value of [-1, 1.5, "1", null, Infinity]) {
    assert.throws(() => validateHistoricalPayrollRevision(value));
  }
});

test("master fallback remains unchanged", () => {
  const result = resolveHistoricalPayrollEmployment(
    master, null, identity
  );

  assert.equal(result.source, "employee_employment");
  assert.equal(result.revision, 0);
  assert.deepEqual(result.employment, master);
  assert.notEqual(result.employment, master);
});

test("historical salary overrides only money fields", () => {
  const result = resolveHistoricalPayrollEmployment(
    master, historical, identity
  );

  assert.equal(result.source, "payroll_historical_settings");
  assert.equal(result.revision, 1);
  assert.equal(result.employment.base_salary_halalas, 300000);
  assert.equal(result.employment.housing_allowance_halalas, 25000);
  assert.equal(result.employment.transportation_allowance_halalas, 10000);
  assert.equal(result.employment.other_allowances_halalas, 0);
  assert.equal(master.base_salary_halalas, 500000);
});

test("missing master salary can be resolved", () => {
  const result = resolveHistoricalPayrollEmployment(
    { ...master, base_salary_halalas: 0 },
    historical,
    identity
  );

  assert.equal(result.employment.base_salary_halalas, 300000);
});

test("attendance eligibility and GOSI cannot be overridden", () => {
  const result = resolveHistoricalPayrollEmployment(
    master,
    {
      ...historical,
      attendance_payroll_mode: "exempt",
      payroll_eligible: 0,
      employment_status: "inactive",
      social_insurance_category: "saudi_new",
    },
    identity
  );

  assert.equal(result.employment.attendance_payroll_mode, "required");
  assert.equal(result.employment.payroll_eligible, 1);
  assert.equal(result.employment.employment_status, "active");
  assert.equal(result.employment.social_insurance_category, "non_saudi");
});

test("cross-month settings rejected", () => {
  assert.throws(() => resolveHistoricalPayrollEmployment(
    master,
    historical,
    { ...identity, payrollMonth: "2026-09" }
  ));
});

test("cross-tenant and cross-employee settings rejected", () => {
  for (const row of [
    { ...historical, salon_id: "salon-b" },
    { ...historical, employee_id: "emp-2" },
  ]) {
    assert.throws(() => resolveHistoricalPayrollEmployment(
      master, row, identity
    ));
  }
});

test("mismatched master identity rejected", () => {
  assert.throws(() => resolveHistoricalPayrollEmployment(
    { ...master, salon_id: "salon-b" },
    historical,
    identity
  ));
});

test("missing employment rejected", () => {
  assert.throws(() => resolveHistoricalPayrollEmployment(
    null, historical, identity
  ));
});

test("stored zero revision rejected", () => {
  assert.throws(() => resolveHistoricalPayrollEmployment(
    master,
    { ...historical, revision: 0 },
    identity
  ));
});

test("repository binds tenant employee and month", async () => {
  assert.equal(
    await readHistoricalPayrollSettings(
      mockDb(historical),
      "salon-a", "emp-1", "2026-08"
    ),
    historical
  );
});

test("missing settings return null", async () => {
  assert.equal(
    await readHistoricalPayrollSettings(
      mockDb(null),
      "salon-a", "emp-1", "2026-08"
    ),
    null
  );
});

test("repository rejects mismatched database row", async () => {
  await assert.rejects(() => readHistoricalPayrollSettings(
    mockDb({ ...historical, salon_id: "salon-b" }),
    "salon-a", "emp-1", "2026-08"
  ));
});

test("database failure never becomes missing settings", async () => {
  const db = {
    prepare() {
      throw new Error("DATABASE UNAVAILABLE");
    },
  };

  await assert.rejects(
    () => readHistoricalPayrollSettings(
      db, "salon-a", "emp-1", "2026-08"
    ),
    /DATABASE UNAVAILABLE/
  );
});
