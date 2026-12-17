import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const PROD = {
  name: "queens-salon-core",
  config: "wrangler.core.jsonc",
  id: "d0565103-0b29-490d-8c10-c955e8d65c4a",
  salon: "main"
};

const STAGING = {
  name: "malikat-staging-core",
  config: "wrangler.core.staging.jsonc",
  id: "3ffae051-12d6-4cce-a992-5e39245b80a3",
  salon: "staging"
};

const tables = [
  "service_sections",
  "service_categories",
  "services"
];

const apply = process.argv.includes("--apply");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");

const backupDir = path.resolve(
  ".local-backups",
  "catalog-sync",
  stamp
);

fs.mkdirSync(backupDir, { recursive: true });

function validateConfig(db) {
  const raw = fs.readFileSync(db.config, "utf8");
  if (
    !raw.includes(`"${db.id}"`) ||
    !raw.includes(`"${db.name}"`) ||
    !new RegExp(`"SALON_ID"\\s*:\\s*"${db.salon}"`).test(raw)
  ) {
    throw new Error(`Unexpected configuration: ${db.config}`);
  }
}

function wrangler(db, args) {
  const output = execFileSync(
    process.execPath,
    [
      path.resolve("node_modules/wrangler/bin/wrangler.js"),
      "d1",
      "execute",
      db.name,
      "--config", db.config,
      "--remote",
      "--json",
      ...args
    ],
    {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true
    }
  );

  if (args.includes("--file")) {
    console.log(output);
    return [];
  }

  const result = JSON.parse(output);

  if (!Array.isArray(result) ||
      result.some(item => item.success !== true)) {
    throw new Error(`D1 execution failed: ${db.name}`);
  }

  return result;
}

function readTable(db, table) {
  if (!tables.includes(table)) {
    throw new Error("Table not allowed");
  }

  return wrangler(db, [
    "--command",
    `SELECT * FROM ${table} WHERE salon_id = '${db.salon}' ORDER BY id;`
  ]).flatMap(item => item.results ?? []);
}

function literal(value) {
  if (value === null) return "NULL";
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value !== "string") {
    throw new Error("Unsupported SQL value");
  }
  if (value.includes("\u0000")) {
    throw new Error("Invalid SQL text");
  }
  return "'" + value.replaceAll("'", "''") + "'";
}

function identifier(value) {
  if (!/^[a-z_][a-z0-9_]*$/i.test(value)) {
    throw new Error("Invalid SQL identifier");
  }
  return `"${value}"`;
}

function upsert(table, row) {
  const data = { ...row, salon_id: "staging" };
  const columns = Object.keys(data);

  const updates = columns
    .filter(key => key !== "id" && key !== "salon_id")
    .map(key =>
      `${identifier(key)} = excluded.${identifier(key)}`
    );

  return [
    `INSERT INTO ${identifier(table)}`,
    `(${columns.map(identifier).join(", ")})`,
    `VALUES (${columns.map(key => literal(data[key])).join(", ")})`,
    `ON CONFLICT(id) DO UPDATE SET ${updates.join(", ")}`,
    `WHERE ${identifier(table)}.salon_id = 'staging';`
  ].join(" ");
}

validateConfig(PROD);
validateConfig(STAGING);

if (PROD.id === STAGING.id) {
  throw new Error("Production and staging must be different");
}

const source = {};
const backup = {};
const statements = [];

for (const table of tables) {
  source[table] = readTable(PROD, table);
  backup[table] = readTable(STAGING, table);

  if (!source[table].length) {
    throw new Error(`Empty production table: ${table}`);
  }

  console.log(
    `${table}: production=${source[table].length}, staging=${backup[table].length}`
  );

  for (const row of source[table]) {
    if (row.salon_id !== "main" || !row.id) {
      throw new Error(`Invalid source row: ${table}`);
    }

    statements.push(upsert(table, row));
  }
}

fs.writeFileSync(
  path.join(backupDir, "staging-before.json"),
  JSON.stringify(backup, null, 2),
  "utf8"
);

fs.writeFileSync(
  path.join(backupDir, "production-catalog.json"),
  JSON.stringify(source, null, 2),
  "utf8"
);

const sqlFile = path.join(backupDir, "sync.sql");

fs.writeFileSync(
  sqlFile,
  statements.join("\n") + "\n",
  "utf8"
);

console.log("Backup:", backupDir);
console.log("Prepared statements:", statements.length);

if (!apply) {
  console.log("DRY RUN COMPLETE. No database writes.");
  process.exit(0);
}

wrangler(STAGING, ["--file", `${sqlFile}`]);

for (const table of tables) {
  const actual = readTable(STAGING, table);
  const byId = new Map(actual.map(row => [row.id, row]));

  for (const expected of source[table]) {
    const row = byId.get(expected.id);

    if (!row || row.salon_id !== "staging") {
      throw new Error(`Missing staging row: ${table}/${expected.id}`);
    }

    for (const key of Object.keys(expected)) {
      if (key === "salon_id") continue;

      if (row[key] !== expected[key]) {
        throw new Error(
          `Verification mismatch: ${table}/${expected.id}/${key}`
        );
      }
    }
  }

  console.log(
    `VERIFIED ${table}: ${source[table].length} production rows`
  );
}

console.log("CATALOG SYNC COMPLETE");
