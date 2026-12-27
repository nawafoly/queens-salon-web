import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

import {
  saveHistoricalPayrollSettings,
  readHistoricalPayrollSettings,
} from "./core/repositories/payroll-historical-settings.js";

import { normalizeError } from "./core/errors.js";

const migration = readFileSync(
  new URL(
    "../migrations/core/0143_payroll_historical_settings.sql",
    import.meta.url
  ),
  "utf8"
);

function fixture(t) {
  const sqlite = new DatabaseSync(":memory:");

  t.after(() => sqlite.close());

  sqlite.exec(`
    CREATE TABLE employee_employment (
      salon_id TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      PRIMARY KEY (salon_id, employee_id)
    );

    CREATE TABLE payroll_entries (
      salon_id TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      payroll_month TEXT NOT NULL,
      status TEXT NOT NULL
    );

    INSERT INTO employee_employment VALUES
      ('salon-a', 'emp-1'),
      ('salon-a', 'emp-2'),
      ('salon-b', 'emp-1');
  `);

  sqlite.exec(migration);

  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              return sqlite.prepare(sql).get(...args) ?? null;
            }
          };
        }
      };
    }
  };

  return { db, sqlite };
}

const input = {
  salonId: "salon-a",
  employeeId: "emp-1",
  payrollMonth: "2026-08",
  actorUid: "admin-1",
  expectedRevision: 0,
  correctionReason: "Documented historical salary",
  amounts: {
    base_salary_halalas: 300000,
    housing_allowance_halalas: 25000,
    transportation_allowance_halalas: 10000,
    other_allowances_halalas: 0,
  },
};

function count(sqlite, table) {
  return Number(
    sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n
  );
}

function assertConflict(error) {
  const result = normalizeError(error);

  assert.equal(result.status, 409);
  assert.equal(
    result.code,
    "core_payroll:historical_revision_invalid"
  );

  return true;
}

test("create historical salary at revision one", async (t) => {
  const { db, sqlite } = fixture(t);

  const row = await saveHistoricalPayrollSettings(db, input);

  assert.equal(row.revision, 1);
  assert.equal(row.base_salary_halalas, 300000);
  assert.equal(row.created_by_uid, "admin-1");

  assert.equal(count(sqlite, "payroll_historical_settings"), 1);
  assert.equal(count(sqlite, "payroll_historical_settings_audit"), 1);
});

test("duplicate creation is rejected", async (t) => {
  const { db, sqlite } = fixture(t);

  await saveHistoricalPayrollSettings(db, input);

  await assert.rejects(
    () => saveHistoricalPayrollSettings(db, input),
    assertConflict
  );

  assert.equal(count(sqlite, "payroll_historical_settings"), 1);
  assert.equal(count(sqlite, "payroll_historical_settings_audit"), 1);
});

test("valid revision updates historical salary", async (t) => {
  const { db, sqlite } = fixture(t);

  await saveHistoricalPayrollSettings(db, input);

  const row = await saveHistoricalPayrollSettings(db, {
    ...input,
    actorUid: "admin-2",
    expectedRevision: 1,
    amounts: {
      ...input.amounts,
      base_salary_halalas: 350000,
    },
  });

  assert.equal(row.revision, 2);
  assert.equal(row.base_salary_halalas, 350000);
  assert.equal(row.created_by_uid, "admin-1");
  assert.equal(row.updated_by_uid, "admin-2");

  assert.equal(count(sqlite, "payroll_historical_settings_audit"), 2);
});

test("stale revision cannot overwrite newer salary", async (t) => {
  const { db, sqlite } = fixture(t);

  await saveHistoricalPayrollSettings(db, input);

  await saveHistoricalPayrollSettings(db, {
    ...input,
    expectedRevision: 1,
    amounts: {
      ...input.amounts,
      base_salary_halalas: 350000,
    },
  });

  await assert.rejects(
    () => saveHistoricalPayrollSettings(db, {
      ...input,
      expectedRevision: 1,
      amounts: {
        ...input.amounts,
        base_salary_halalas: 900000,
      },
    }),
    assertConflict
  );

  const row = await readHistoricalPayrollSettings(
    db, "salon-a", "emp-1", "2026-08"
  );

  assert.equal(row.revision, 2);
  assert.equal(row.base_salary_halalas, 350000);
  assert.equal(count(sqlite, "payroll_historical_settings_audit"), 2);
});

test("only one competing update can succeed", async (t) => {
  const { db, sqlite } = fixture(t);

  await saveHistoricalPayrollSettings(db, input);

  const results = await Promise.allSettled([
    saveHistoricalPayrollSettings(db, {
      ...input,
      expectedRevision: 1,
      amounts: {
        ...input.amounts,
        base_salary_halalas: 400000,
      },
    }),

    saveHistoricalPayrollSettings(db, {
      ...input,
      expectedRevision: 1,
      amounts: {
        ...input.amounts,
        base_salary_halalas: 500000,
      },
    }),
  ]);

  assert.equal(
    results.filter(r => r.status === "fulfilled").length,
    1
  );

  assert.equal(
    results.filter(r => r.status === "rejected").length,
    1
  );

  assert.equal(count(sqlite, "payroll_historical_settings_audit"), 2);
});

test("update of nonexistent revision is rejected", async (t) => {
  const { db, sqlite } = fixture(t);

  await assert.rejects(
    () => saveHistoricalPayrollSettings(db, {
      ...input,
      expectedRevision: 1,
    }),
    assertConflict
  );

  assert.equal(count(sqlite, "payroll_historical_settings"), 0);
});

test("approved payroll cannot receive historical settings", async (t) => {
  const { db, sqlite } = fixture(t);

  sqlite.exec(`
    INSERT INTO payroll_entries VALUES
      ('salon-a', 'emp-1', '2026-08', 'approved')
  `);

  await assert.rejects(
    () => saveHistoricalPayrollSettings(db, input),
    /payroll_historical_settings_locked/
  );

  assert.equal(count(sqlite, "payroll_historical_settings_audit"), 0);
});

test("paid payroll cannot receive historical settings", async (t) => {
  const { db, sqlite } = fixture(t);

  sqlite.exec(`
    INSERT INTO payroll_entries VALUES
      ('salon-a', 'emp-1', '2026-08', 'paid')
  `);

  await assert.rejects(
    () => saveHistoricalPayrollSettings(db, input),
    /payroll_historical_settings_locked/
  );
});

test("existing settings cannot change after payroll approval", async (t) => {
  const { db, sqlite } = fixture(t);

  await saveHistoricalPayrollSettings(db, input);

  sqlite.exec(`
    INSERT INTO payroll_entries VALUES
      ('salon-a', 'emp-1', '2026-08', 'approved')
  `);

  await assert.rejects(
    () => saveHistoricalPayrollSettings(db, {
      ...input,
      expectedRevision: 1,
    }),
    /payroll_historical_settings_locked/
  );

  assert.equal(count(sqlite, "payroll_historical_settings_audit"), 1);
});

test("historical settings are isolated by month", async (t) => {
  const { db } = fixture(t);

  await saveHistoricalPayrollSettings(db, input);

  const row = await saveHistoricalPayrollSettings(db, {
    ...input,
    payrollMonth: "2026-09",
    amounts: {
      ...input.amounts,
      base_salary_halalas: 600000,
    },
  });

  assert.equal(row.revision, 1);

  const august = await readHistoricalPayrollSettings(
    db, "salon-a", "emp-1", "2026-08"
  );

  assert.equal(august.base_salary_halalas, 300000);
});

test("historical settings are isolated by salon", async (t) => {
  const { db } = fixture(t);

  await saveHistoricalPayrollSettings(db, input);

  await saveHistoricalPayrollSettings(db, {
    ...input,
    salonId: "salon-b",
    amounts: {
      ...input.amounts,
      base_salary_halalas: 700000,
    },
  });

  const original = await readHistoricalPayrollSettings(
    db, "salon-a", "emp-1", "2026-08"
  );

  assert.equal(original.base_salary_halalas, 300000);
});

test("historical settings are isolated by employee", async (t) => {
  const { db } = fixture(t);

  await saveHistoricalPayrollSettings(db, input);

  await saveHistoricalPayrollSettings(db, {
    ...input,
    employeeId: "emp-2",
    amounts: {
      ...input.amounts,
      base_salary_halalas: 800000,
    },
  });

  const original = await readHistoricalPayrollSettings(
    db, "salon-a", "emp-1", "2026-08"
  );

  assert.equal(original.base_salary_halalas, 300000);
});

test("missing employment cannot receive settings", async (t) => {
  const { db, sqlite } = fixture(t);

  await assert.rejects(
    () => saveHistoricalPayrollSettings(db, {
      ...input,
      employeeId: "missing",
    }),
    /payroll_historical_employee_missing/
  );

  assert.equal(count(sqlite, "payroll_historical_settings_audit"), 0);
});

test("invalid financial input cannot write records", async (t) => {
  const { db, sqlite } = fixture(t);

  await assert.rejects(
    () => saveHistoricalPayrollSettings(db, {
      ...input,
      amounts: {
        ...input.amounts,
        base_salary_halalas: -100,
      },
    })
  );

  assert.equal(count(sqlite, "payroll_historical_settings"), 0);
});

test("invalid correction reason cannot write records", async (t) => {
  const { db, sqlite } = fixture(t);

  await assert.rejects(
    () => saveHistoricalPayrollSettings(db, {
      ...input,
      correctionReason: "",
    })
  );

  assert.equal(count(sqlite, "payroll_historical_settings"), 0);
});

test("audit retains previous salary revisions", async (t) => {
  const { db, sqlite } = fixture(t);

  await saveHistoricalPayrollSettings(db, input);

  await saveHistoricalPayrollSettings(db, {
    ...input,
    expectedRevision: 1,
    amounts: {
      ...input.amounts,
      base_salary_halalas: 450000,
    },
  });

  const rows = sqlite.prepare(`
    SELECT revision, base_salary_halalas
    FROM payroll_historical_settings_audit
    ORDER BY revision
  `).all();

  assert.equal(rows.length, 2);
  assert.equal(rows[0].revision, 1);
  assert.equal(rows[0].base_salary_halalas, 300000);
  assert.equal(rows[1].revision, 2);
  assert.equal(rows[1].base_salary_halalas, 450000);
});
