import test from "node:test";
import assert from "node:assert/strict";

import {
  buildPayrollWageSourceVersion
} from "./core/repositories/payroll-historical-settings.js";

const master = {
  updated_at: "2026-12-27T10:00:00.000Z"
};

const historical = {
  ...master,
  payroll_wage_source: "payroll_historical_settings",
  payroll_wage_source_month: "2026-09",
  payroll_wage_source_revision: 1
};

test("legacy employment version remains unchanged", () => {
  assert.equal(
    buildPayrollWageSourceVersion(master),
    master.updated_at
  );
});

test("explicit master authority remains compatible", () => {
  assert.equal(
    buildPayrollWageSourceVersion({
      ...master,
      payroll_wage_source: "employee_employment",
      payroll_wage_source_revision: 0
    }),
    master.updated_at
  );
});

test("historical authority includes its month and revision", () => {
  assert.deepEqual(
    JSON.parse(buildPayrollWageSourceVersion(historical)),
    [
      "historical-wage-v1",
      "2026-09",
      1,
      master.updated_at
    ]
  );
});

test("historical correction invalidates an older version", () => {
  assert.notEqual(
    buildPayrollWageSourceVersion(historical),
    buildPayrollWageSourceVersion({
      ...historical,
      payroll_wage_source_revision: 2
    })
  );
});

test("different months cannot share historical versions", () => {
  assert.notEqual(
    buildPayrollWageSourceVersion(historical),
    buildPayrollWageSourceVersion({
      ...historical,
      payroll_wage_source_month: "2026-10"
    })
  );
});

test("employment policy changes invalidate historical versions", () => {
  assert.notEqual(
    buildPayrollWageSourceVersion(historical),
    buildPayrollWageSourceVersion({
      ...historical,
      updated_at: "2026-12-27T11:00:00.000Z"
    })
  );
});

test("historical version differs from the master version", () => {
  assert.notEqual(
    buildPayrollWageSourceVersion(historical),
    buildPayrollWageSourceVersion(master)
  );
});

test("historical revision zero is rejected", () => {
  assert.throws(() =>
    buildPayrollWageSourceVersion({
      ...historical,
      payroll_wage_source_revision: 0
    })
  );
});

test("invalid historical month is rejected", () => {
  assert.throws(() =>
    buildPayrollWageSourceVersion({
      ...historical,
      payroll_wage_source_month: "2026-13"
    })
  );
});

test("missing employment version is rejected for historical wages", () => {
  assert.throws(() =>
    buildPayrollWageSourceVersion({
      ...historical,
      updated_at: null
    })
  );
});

test("unknown wage authority is rejected", () => {
  assert.throws(() =>
    buildPayrollWageSourceVersion({
      ...master,
      payroll_wage_source: "unknown"
    })
  );
});

test("master authority cannot carry a historical revision", () => {
  assert.throws(() =>
    buildPayrollWageSourceVersion({
      ...master,
      payroll_wage_source: "employee_employment",
      payroll_wage_source_revision: 1
    })
  );
});

test("version calculation does not mutate employment", () => {
  const input = Object.freeze({ ...historical });

  assert.doesNotThrow(() =>
    buildPayrollWageSourceVersion(input)
  );

  assert.deepEqual(input, historical);
});
