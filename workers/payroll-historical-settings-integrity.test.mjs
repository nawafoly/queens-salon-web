import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

const original = readFileSync(
  new URL(
    "../migrations/core/0143_payroll_historical_settings.sql",
    import.meta.url
  ),
  "utf8"
);

const integrity = readFileSync(
  new URL(
    "../migrations/core/0145_payroll_historical_settings_integrity.sql",
    import.meta.url
  ),
  "utf8"
);

const fields = [
  "salon_id",
  "employee_id",
  "payroll_month",
  "revision",
  "operation",
  "base_salary_halalas",
  "housing_allowance_halalas",
  "transportation_allowance_halalas",
  "other_allowances_halalas",
  "correction_reason",
  "actor_uid",
  "recorded_at",
];

function fixture(t, recursiveTriggers = false) {
  const db = new DatabaseSync(":memory:");

  t.after(() => db.close());

  db.exec(`
    PRAGMA recursive_triggers = ${recursiveTriggers ? "ON" : "OFF"};

    CREATE TABLE employee_employment (
      salon_id TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      updated_at TEXT,
      PRIMARY KEY (salon_id, employee_id)
    );

    CREATE TABLE payroll_entries (
      salon_id TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      payroll_month TEXT NOT NULL,
      status TEXT NOT NULL
    );

    INSERT INTO employee_employment
    VALUES ('main', 'emp-1', '2026-12-28');
  `);

  db.exec(original);
  db.exec(integrity);

  return db;
}

function create(db, month = "2026-09") {
  db.prepare(`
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
    VALUES (
      'main', 'emp-1', ?,
      350000, 50000, 20000, 0,
      'Verified historical salary',
      1, 'owner', 'owner',
      '2026-12-28', '2026-12-28'
    )
  `).run(month);
}

function update(db) {
  db.exec(`
    UPDATE payroll_historical_settings
    SET base_salary_halalas = 400000,
        revision = 2,
        updated_at = '2026-12-29'
    WHERE salon_id = 'main'
      AND employee_id = 'emp-1'
      AND payroll_month = '2026-09'
  `);
}

function snapshot(db) {
  return {
    settings: db.prepare(`
      SELECT rowid, *
      FROM payroll_historical_settings
      ORDER BY rowid
    `).all(),

    audit: db.prepare(`
      SELECT rowid, *
      FROM payroll_historical_settings_audit
      ORDER BY rowid
    `).all(),
  };
}

function reject(db, sql, error) {
  const before = snapshot(db);

  assert.throws(
    () => db.exec(sql),
    error
  );

  assert.deepEqual(
    snapshot(db),
    before,
    "Rejected statement must not change settings or audit"
  );
}

function auditInsert({
  replace = false,
  overrides = {},
  rowid = false,
  revision = 1,
} = {}) {
  const columns = rowid
    ? ["rowid", ...fields]
    : fields;

  const values = columns.map(
    (field) => overrides[field] ?? field
  );

  return `
    INSERT ${replace ? "OR REPLACE" : ""}
    INTO payroll_historical_settings_audit (
      ${columns.join(", ")}
    )
    SELECT ${values.join(", ")}
    FROM payroll_historical_settings_audit
    WHERE revision = ${revision}
  `;
}

const immutable = /payroll_historical_audit_immutable/;
const invalid = /payroll_historical_settings_invalid/;

for (const recursive of [false, true]) {
  const mode = recursive ? "ON" : "OFF";

  test(`R68 legitimate history with recursive triggers ${mode}`, (t) => {
    const db = fixture(t, recursive);

    create(db);
    update(db);

    const rows = db.prepare(`
      SELECT revision, base_salary_halalas, operation
      FROM payroll_historical_settings_audit
      ORDER BY revision
    `).all();

    assert.deepEqual(
      rows.map((row) => [
        row.revision,
        row.base_salary_halalas,
        row.operation,
      ]),
      [
        [1, 350000, "created"],
        [2, 400000, "updated"],
      ]
    );
  });

  test(`R68 audit replacement blocked with recursive triggers ${mode}`, (t) => {
    const db = fixture(t, recursive);

    create(db);
    update(db);

    reject(
      db,
      auditInsert({
        replace: true,
        overrides: {
          base_salary_halalas: "999999",
        },
      }),
      immutable
    );
  });

  test(`R68 rowid replacement blocked with recursive triggers ${mode}`, (t) => {
    const db = fixture(t, recursive);

    create(db);
    update(db);

    reject(
      db,
      auditInsert({
        replace: true,
        rowid: true,
        overrides: {
          salon_id: "'other-salon'",
        },
      }),
      immutable
    );
  });

  test(`R68 forged future revision blocked with recursive triggers ${mode}`, (t) => {
    const db = fixture(t, recursive);

    create(db);
    update(db);

    reject(
      db,
      auditInsert({
        revision: 2,
        overrides: {
          revision: "999",
        },
      }),
      immutable
    );
  });

  test(`R68 forged tenant evidence blocked with recursive triggers ${mode}`, (t) => {
    const db = fixture(t, recursive);

    create(db);
    update(db);

    reject(
      db,
      auditInsert({
        revision: 2,
        overrides: {
          salon_id: "'other-salon'",
        },
      }),
      immutable
    );
  });
}

test("R68 audit update and deletion are immutable", (t) => {
  const db = fixture(t);

  create(db);
  update(db);

  reject(
    db,
    "DELETE FROM payroll_historical_settings_audit",
    immutable
  );

  reject(
    db,
    `
      UPDATE payroll_historical_settings_audit
      SET base_salary_halalas = 1
    `,
    immutable
  );
});

test("R68 unsafe individual financial value is rejected", (t) => {
  const db = fixture(t);

  create(db);

  reject(
    db,
    `
      UPDATE payroll_historical_settings
      SET base_salary_halalas = 9007199254740992,
          revision = 2
    `,
    invalid
  );
});

test("R68 unsafe aggregate financial value is rejected", (t) => {
  const db = fixture(t);

  create(db);

  reject(
    db,
    `
      UPDATE payroll_historical_settings
      SET base_salary_halalas = 9007199254740991,
          housing_allowance_halalas = 1,
          revision = 2
    `,
    invalid
  );
});

test("R68 excessive correction reason is rejected", (t) => {
  const db = fixture(t);

  create(db);

  reject(
    db,
    `
      UPDATE payroll_historical_settings
      SET correction_reason = hex(zeroblob(501)),
          revision = 2
    `,
    invalid
  );
});

test("R68 year zero is rejected without audit mutation", (t) => {
  const db = fixture(t);

  const before = snapshot(db);

  assert.throws(
    () => create(db, "0000-09"),
    invalid
  );

  assert.deepEqual(snapshot(db), before);
});

test("R68 locked payroll prevents correction after approval or payment", (t) => {
  const db = fixture(t);

  create(db);

  for (const status of ["approved", "paid"]) {
    db.exec("DELETE FROM payroll_entries");

    db.prepare(`
      INSERT INTO payroll_entries
      VALUES ('main', 'emp-1', '2026-09', ?)
    `).run(status);

    const before = snapshot(db);

    assert.throws(() => update(db));

    assert.deepEqual(snapshot(db), before);
  }
});

test("R68 historical settings cannot be replaced to reset revision", (t) => {
  const db = fixture(t);

  create(db);
  update(db);

  const before = snapshot(db);

  assert.throws(() => db.exec(`
    INSERT OR REPLACE INTO payroll_historical_settings (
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
    VALUES (
      'main', 'emp-1', '2026-09',
      999999, 0, 0, 0,
      'Attempted revision reset',
      1, 'owner', 'owner',
      '2026-12-30', '2026-12-30'
    )
  `));

  assert.deepEqual(snapshot(db), before);
});
