// Local validation only. Never invokes Wrangler or opens a network connection.
import { readFileSync, writeFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { strict as assert } from "node:assert";
import { assertStagingConfig } from "./staging-inventory-ops.mjs";
import { loadEnv } from "vite";

const read = path => readFileSync(path, "utf8").replace(/^\uFEFF/, "");
const core = JSON.parse(read("wrangler.core.staging.jsonc"));
assertStagingConfig(core);
const env = parseEnv(read(".env.staging.local"));
const baseline = read("workers/wrangler.toml");
const forbidden = baseline + read("wrangler.core.jsonc");
const name = "malikat-staging-attendance";
const check = (condition, label) => assert.ok(condition, "Staging validation failed: " + label);
const effective = loadEnv("staging", process.cwd(), "VITE_");
for (const key of Object.keys(effective).filter(key => /^VITE_(FIREBASE_|CORE_WORKER_URL|ATTENDANCE_WORKER_URL)/.test(key))) {
  check(effective[key] === env[key], "unexpected build override for " + key);
}
check(core.name === "malikat-staging-core-api", "core worker");
for (const [key, expected] of [["CORE", core.name], ["ATTENDANCE", name]]) {
  const value = env["VITE_" + key + "_WORKER_URL"];
  check(/^https:\/\/[a-z0-9.-]+\/?$/.test(value), key + " URL");
  const host = new URL(value).hostname;
  check(host.startsWith(expected + ".") && host.endsWith(".workers.dev"), key + " host");
}
const { SALON_ID, ATTENDANCE_DB_SALON_ID, FIREBASE_PROJECT_ID, ALLOWED_ORIGINS } = core.vars;
check(SALON_ID === "staging" && ATTENDANCE_DB_SALON_ID === SALON_ID, "tenant");
check(FIREBASE_PROJECT_ID === env.VITE_FIREBASE_PROJECT_ID &&
  FIREBASE_PROJECT_ID.includes("staging") && !forbidden.includes(FIREBASE_PROJECT_ID), "Firebase");
check(env.VITE_FIREBASE_AUTH_DOMAIN === FIREBASE_PROJECT_ID + ".firebaseapp.com", "Firebase auth domain");
const databases = ["CORE_DB", "ATTENDANCE_DB"].map(binding => {
  const rows = core.d1_databases.filter(row => row.binding === binding);
  check(rows.length === 1, binding);
  const { database_id, database_name } = rows[0];
  check(database_name === (binding === "CORE_DB" ? "malikat-staging-core" : name), binding + " name");
  check(/^[a-f0-9-]{36}$/.test(database_id) && !forbidden.includes(database_id), binding + " isolation");
  return { binding, database_name, database_id,
    ...(binding === "ATTENDANCE_DB" ? { migrations_dir: "workers/attendance-migrations" } : {}) };
});
check(databases[0].database_id !== databases[1].database_id, "distinct databases");
const config = {
  name, main: "workers/malikat-attendance-worker.js",
  compatibility_date: baseline.match(/^compatibility_date = "([0-9-]+)"/m)?.[1],
  triggers: { crons: [] },
  d1_databases: databases,
  vars: { SALON_ID, ATTENDANCE_DB_SALON_ID, FIREBASE_PROJECT_ID, CORS_ALLOWED_ORIGINS: ALLOWED_ORIGINS },
};
check(config.compatibility_date && !config.triggers.crons.length, "worker configuration");
console.log("Local staging binding checks passed. Remote state was not queried.");
if (process.argv.includes("--write")) {
  writeFileSync(".wrangler.attendance-staging.local.generated.jsonc", JSON.stringify(config, null, 2) + "\n", { flag: "wx" });
  console.log("Created local staging configuration. No Wrangler command was run.");
}
