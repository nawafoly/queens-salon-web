import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  readHistoricalPayrollSettings,
  resolveHistoricalPayrollEmployment,
  validateHistoricalPayrollMonth,
} from "./core/repositories/payroll-historical-settings.js";

import { AppError } from "./core/errors.js";

const source = readFileSync(
  new URL("./core/repositories/payroll.js", import.meta.url),
  "utf8"
);

const start = source.indexOf(
  "async function canonicalEmployment("
);

const end = source.indexOf(
  "\nfunction canonicalGosiFromEmployment(",
  start
);

assert.ok(start >= 0 && end > start);

const functionSource = source.slice(start, end);

const canonicalEmployment = new Function(
  "dbFirst",
  "cleanText",
  "AppError",
  "readHistoricalPayrollSettings",
  "resolveHistoricalPayrollEmployment",
  "validateHistoricalPayrollMonth",
  `${functionSource}\nreturn canonicalEmployment;`
)(
  async (db) => db.master,
  (value) => String(value ?? "").trim(),
  AppError,
  readHistoricalPayrollSettings,
  resolveHistoricalPayrollEmployment,
  validateHistoricalPayrollMonth
);

const master = Object.freeze({
  salon_id: "salon-a",
  employee_id: "emp-1",
  profile_status: "active",
  employment_status: "active",
  payroll_eligible: 1,
  base_salary_halalas: 500000,
  housing_allowance_halalas: 50000,
  transportation_allowance_halalas: 20000,
  other_allowances_halalas: 0,
  attendance_payroll_mode: "required",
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

function fixture(employment = master, settings = historical) {
  const db = {
    master: employment,
    reads: 0,

    prepare(sql) {
      assert.match(sql, /payroll_historical_settings/);

      return {
        bind(salon, employee, month) {
          assert.equal(salon, "salon-a");
          assert.equal(employee, "emp-1");

          return {
            async first() {
              db.reads++;

              if (
                settings &&
                settings.payroll_month === month
              ) {
                return settings;
              }

              return null;
            },
          };
        },
      };
    },
  };

  return db;
}

const read = (db, options = {}) =>
  canonicalEmployment(
    db, "salon-a", "emp-1", options
  );

const historicalOptions = {
  historicalPayrollMonth: "2026-08",
};

test("existing callers retain master salary without historical query", async () => {
  const db = fixture();

  const result = await read(db);

  assert.equal(result.base_salary_halalas, 500000);
  assert.equal(db.reads, 0);
});

test("explicit historical month resolves historical salary", async () => {
  const db = fixture();

  const result = await read(db, historicalOptions);

  assert.equal(result.base_salary_halalas, 300000);
  assert.equal(result.housing_allowance_halalas, 25000);
  assert.equal(result.transportation_allowance_halalas, 10000);
  assert.equal(db.reads, 1);
  assert.equal(master.base_salary_halalas, 500000);
});

test("historical salary resolves zero master salary", async () => {
  const db = fixture({
    ...master,
    base_salary_halalas: 0,
  });

  const result = await read(db, historicalOptions);

  assert.equal(result.base_salary_halalas, 300000);
});

test("zero master salary without historical settings remains blocked", async () => {
  const db = fixture({
    ...master,
    base_salary_halalas: 0,
  }, null);

  await assert.rejects(
    () => read(db, historicalOptions)
  );
});

test("another month does not inherit historical salary", async () => {
  const db = fixture();

  const result = await read(db, {
    historicalPayrollMonth: "2026-09",
  });

  assert.equal(result.base_salary_halalas, 500000);
});

test("inactive employee remains blocked", async () => {
  const db = fixture({
    ...master,
    employment_status: "inactive",
  });

  await assert.rejects(
    () => read(db, historicalOptions)
  );

  assert.equal(db.reads, 0);
});

test("inactive profile remains blocked", async () => {
  const db = fixture({
    ...master,
    profile_status: "inactive",
  });

  await assert.rejects(
    () => read(db, historicalOptions)
  );

  assert.equal(db.reads, 0);
});

test("payroll ineligible employee remains blocked", async () => {
  const db = fixture({
    ...master,
    payroll_eligible: 0,
  });

  await assert.rejects(
    () => read(db, historicalOptions)
  );

  assert.equal(db.reads, 0);
});

test("attendance authority remains unchanged", async () => {
  const db = fixture(master, {
    ...historical,
    attendance_payroll_mode: "exempt",
  });

  const result = await read(db, historicalOptions);

  assert.equal(result.attendance_payroll_mode, "required");
});

test("invalid historical month is rejected", async () => {
  const db = fixture();

  await assert.rejects(() => read(db, {
    historicalPayrollMonth: "2026-13",
  }));

  assert.equal(db.reads, 0);
});

test("database failure cannot silently use master salary", async () => {
  const db = fixture();

  db.prepare = () => {
    throw new Error("D1 unavailable");
  };

  await assert.rejects(
    () => read(db, historicalOptions),
    /D1 unavailable/
  );
});

test("cross-tenant historical salary remains blocked", async () => {
  const db = fixture(master, {
    ...historical,
    salon_id: "salon-b",
  });

  await assert.rejects(
    () => read(db, historicalOptions)
  );
});


test("historical source revision is preserved", async () => {
  const db = fixture(master, {
    ...historical,
    revision: 7,
  });

  const result = await read(db, historicalOptions);

  assert.equal(
    result.payroll_wage_source,
    "payroll_historical_settings"
  );

  assert.equal(result.payroll_wage_source_revision, 7);
  assert.equal(result.payroll_wage_source_month, "2026-08");
  assert.equal(result.updated_at, "master-version-1");
});

test("master fallback has explicit revision zero", async () => {
  const db = fixture(master, null);

  const result = await read(db, historicalOptions);

  assert.equal(
    result.payroll_wage_source,
    "employee_employment"
  );

  assert.equal(result.payroll_wage_source_revision, 0);
  assert.equal(result.payroll_wage_source_month, "2026-08");
  assert.equal(result.base_salary_halalas, 500000);
});

test("historical revision changes are observable", async () => {
  const first = await read(
    fixture(master, { ...historical, revision: 1 }),
    historicalOptions
  );

  const second = await read(
    fixture(master, { ...historical, revision: 2 }),
    historicalOptions
  );

  assert.notEqual(
    first.payroll_wage_source_revision,
    second.payroll_wage_source_revision
  );

  assert.equal(first.updated_at, second.updated_at);
});

test("legacy callers receive no additional wage metadata", async () => {
  const result = await read(fixture());

  assert.equal(result.payroll_wage_source, undefined);
  assert.equal(result.payroll_wage_source_revision, undefined);
  assert.equal(result.payroll_wage_source_month, undefined);
});

test("historical source cannot spoof authoritative metadata", async () => {
  const result = await read(
    fixture(master, {
      ...historical,
      revision: 3,
      payroll_wage_source: "employee_employment",
      payroll_wage_source_revision: 999,
      payroll_wage_source_month: "2026-12",
      updated_at: "forged-version",
    }),
    historicalOptions
  );

  assert.equal(
    result.payroll_wage_source,
    "payroll_historical_settings"
  );

  assert.equal(result.payroll_wage_source_revision, 3);
  assert.equal(result.payroll_wage_source_month, "2026-08");
  assert.equal(result.updated_at, "master-version-1");
});
