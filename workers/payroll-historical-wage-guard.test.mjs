import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import {
  buildPayrollWageSourceVersion
} from "./core/repositories/payroll-historical-settings.js";

const migration = readFileSync(
  new URL(
    "../migrations/core/0144_payroll_historical_wage_guard.sql",
    import.meta.url
  ),
  "utf8"
);

const timestamp = "2026-12-27T10:00:00.000Z";
const changedTimestamp = "2026-12-27T11:00:00.000Z";

function token(
  revision = 1,
  month = "2026-09",
  updatedAt = timestamp
) {
  return buildPayrollWageSourceVersion({
    updated_at: updatedAt,
    payroll_wage_source: "payroll_historical_settings",
    payroll_wage_source_revision: revision,
    payroll_wage_source_month: month
  });
}

function fixture(t, options = {}) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());

  db.exec(`
    CREATE TABLE employee_employment (
      salon_id TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      updated_at TEXT,
      PRIMARY KEY (salon_id, employee_id)
    );

    CREATE TABLE payroll_historical_settings (
      salon_id TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      payroll_month TEXT NOT NULL,
      revision INTEGER NOT NULL,
      PRIMARY KEY (salon_id, employee_id, payroll_month)
    );

    CREATE TABLE payroll_entries (
      id TEXT PRIMARY KEY,
      salon_id TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      payroll_month TEXT NOT NULL,
      status TEXT NOT NULL,
      wage_source_updated_at TEXT
    );

    CREATE TABLE financial_effects (
      id TEXT PRIMARY KEY
    );
  `);

  db.prepare(`
    INSERT INTO employee_employment
    VALUES ('main', 'employee-1', ?)
  `).run(timestamp);

  if (options.historical !== false) {
    db.exec(`
      INSERT INTO payroll_historical_settings
      VALUES ('main', 'employee-1', '2026-09', 1)
    `);
  }

  db.prepare(`
    INSERT INTO payroll_entries
    VALUES (
      'payroll-1',
      'main',
      'employee-1',
      '2026-09',
      ?,
      ?
    )
  `).run(
    options.status ?? "draft",
    options.version ??
      (options.historical === false ? timestamp : token())
  );

  db.exec(migration);
  return db;
}

function status(db) {
  return db.prepare(`
    SELECT status
      FROM payroll_entries
     WHERE id = 'payroll-1'
  `).get().status;
}

function transition(db, nextStatus) {
  db.prepare(`
    UPDATE payroll_entries
       SET status = ?
     WHERE id = 'payroll-1'
  `).run(nextStatus);
}

function rejects(fn) {
  assert.throws(
    fn,
    /payroll_historical_revision_invalid/
  );
}

test("current historical revision permits approval", t => {
  const db = fixture(t);
  transition(db, "approved");
  assert.equal(status(db), "approved");
});

test("current historical revision permits direct payment", t => {
  const db = fixture(t);
  transition(db, "paid");
  assert.equal(status(db), "paid");
});

test("reviewed payroll uses the same historical guard", t => {
  const db = fixture(t, { status: "reviewed" });
  transition(db, "approved");
  assert.equal(status(db), "approved");
});

test("changed historical revision blocks approval", t => {
  const db = fixture(t);

  db.exec(`
    UPDATE payroll_historical_settings
       SET revision = 2
  `);

  rejects(() => transition(db, "approved"));
  assert.equal(status(db), "draft");
});

test("changed historical revision blocks direct payment", t => {
  const db = fixture(t);

  db.exec(`
    UPDATE payroll_historical_settings
       SET revision = 2
  `);

  rejects(() => transition(db, "paid"));
  assert.equal(status(db), "draft");
});

test("changed master version blocks historical approval", t => {
  const db = fixture(t);

  db.prepare(`
    UPDATE employee_employment
       SET updated_at = ?
  `).run(changedTimestamp);

  rejects(() => transition(db, "approved"));
  assert.equal(status(db), "draft");
});

test("new historical settings invalidate master-only preview", t => {
  const db = fixture(t, { historical: false });

  db.exec(`
    INSERT INTO payroll_historical_settings
    VALUES ('main', 'employee-1', '2026-09', 1)
  `);

  rejects(() => transition(db, "approved"));
});

test("legacy payroll without historical settings remains compatible", t => {
  const db = fixture(t, { historical: false });

  transition(db, "approved");
  assert.equal(status(db), "approved");
});

test("historical settings for another month do not interfere", t => {
  const db = fixture(t, { historical: false });

  db.exec(`
    INSERT INTO payroll_historical_settings
    VALUES ('main', 'employee-1', '2026-10', 1)
  `);

  transition(db, "approved");
  assert.equal(status(db), "approved");
});

test("another tenant cannot affect payroll approval", t => {
  const db = fixture(t, { historical: false });

  db.exec(`
    INSERT INTO payroll_historical_settings
    VALUES ('other', 'employee-1', '2026-09', 1)
  `);

  transition(db, "approved");
  assert.equal(status(db), "approved");
});

test("another employee cannot affect payroll approval", t => {
  const db = fixture(t, { historical: false });

  db.exec(`
    INSERT INTO payroll_historical_settings
    VALUES ('main', 'employee-2', '2026-09', 1)
  `);

  transition(db, "approved");
  assert.equal(status(db), "approved");
});

test("historical version without matching settings fails closed", t => {
  const db = fixture(t, {
    historical: false,
    version: token()
  });

  rejects(() => transition(db, "approved"));
});

test("historical version from another month is rejected", t => {
  const db = fixture(t, {
    version: token(1, "2026-10")
  });

  rejects(() => transition(db, "approved"));
});

test("missing master authority fails closed", t => {
  const db = fixture(t);

  db.exec("DELETE FROM employee_employment");

  rejects(() => transition(db, "approved"));
});

test("approved payroll can be paid without rewriting history", t => {
  const db = fixture(t, { status: "approved" });

  db.prepare(`
    UPDATE employee_employment
       SET updated_at = ?
  `).run(changedTimestamp);

  transition(db, "paid");
  assert.equal(status(db), "paid");
});

test("stale draft remains editable for recalculation", t => {
  const db = fixture(t);

  db.exec(`
    UPDATE payroll_historical_settings
       SET revision = 2
  `);

  db.prepare(`
    UPDATE payroll_entries
       SET wage_source_updated_at = ?
     WHERE id = 'payroll-1'
  `).run(token(2));

  transition(db, "approved");
  assert.equal(status(db), "approved");
});

test("failed approval rolls back surrounding financial writes", t => {
  const db = fixture(t);

  db.exec(`
    UPDATE payroll_historical_settings
       SET revision = 2
  `);

  db.exec("BEGIN");

  try {
    db.exec(`
      INSERT INTO financial_effects
      VALUES ('effect-1')
    `);

    rejects(() => transition(db, "paid"));
  } finally {
    db.exec("ROLLBACK");
  }

  assert.equal(status(db), "draft");

  assert.equal(
    db.prepare(`
      SELECT COUNT(*) AS total
        FROM financial_effects
    `).get().total,
    0
  );
});

test("inserting approved payroll with stale version is rejected", t => {
  const db = fixture(t);

  rejects(() => db.prepare(`
    INSERT INTO payroll_entries
    VALUES (
      'payroll-2',
      'main',
      'employee-1',
      '2026-09',
      'approved',
      ?
    )
  `).run(token(2)));
});

test("inserting paid payroll with stale version is rejected", t => {
  const db = fixture(t);

  rejects(() => db.prepare(`
    INSERT INTO payroll_entries
    VALUES (
      'payroll-2',
      'main',
      'employee-1',
      '2026-09',
      'paid',
      ?
    )
  `).run(token(2)));
});

test("SQL and JavaScript historical versions are identical", t => {
  const db = fixture(t);

  const row = db.prepare(`
    SELECT json_array(
      'historical-wage-v1',
      h.payroll_month,
      h.revision,
      trim(e.updated_at)
    ) AS version
      FROM payroll_historical_settings h
      JOIN employee_employment e
        ON e.salon_id = h.salon_id
       AND e.employee_id = h.employee_id
  `).get();

  assert.equal(row.version, token());
});