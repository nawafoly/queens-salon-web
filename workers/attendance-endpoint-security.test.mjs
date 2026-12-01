import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const endpointSource = fs.readFileSync(
  "src/services/attendanceEndpoint.ts", "utf8"
);

const compiled = ts.transpileModule(
  endpointSource.replaceAll("import.meta.env", "__env"),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022
    }
  }
).outputText;

const exports = {};

vm.runInNewContext(compiled, {
  exports,
  URL,
  __env: {},
});

const validate = exports.validateAttendanceEndpoint;

test("missing endpoint fails closed", () => {
  assert.throws(() => validate(undefined), /url_missing/);
  assert.throws(() => validate(" "), /url_missing/);
});

test("malformed endpoint is rejected", () => {
  assert.throws(() => validate("invalid-url"), /url_invalid/);
});

test("HTTPS endpoint is accepted", () => {
  assert.equal(
    validate("https://attendance.example.test/"),
    "https://attendance.example.test"
  );
});

test("insecure external HTTP endpoint is rejected", () => {
  assert.throws(
    () => validate("http://attendance.example.test", true),
    /url_insecure/
  );
});

test("local HTTP requires explicit development mode", () => {
  assert.throws(
    () => validate("http://127.0.0.1:18808"),
    /url_insecure/
  );

  assert.equal(
    validate("http://127.0.0.1:18808", true),
    "http://127.0.0.1:18808"
  );
});

test("production configuration rejects loopback", () => {
  assert.throws(
    () => validate("https://localhost"),
    /url_local_forbidden/
  );
});

test("credentials query fragments and paths are rejected", () => {
  for (const url of [
    "https://user:password@example.test",
    "https://example.test?token=secret",
    "https://example.test#fragment",
    "https://example.test/api",
  ]) {
    assert.throws(() => validate(url), /url_invalid/);
  }
});

test("non HTTP protocols are rejected", () => {
  assert.throws(
    () => validate("ftp://example.test"),
    /url_insecure/
  );
});

test("attendance services use central endpoint without fallback", () => {
  for (const file of [
    "attendanceWorkerService.ts",
    "attendancePunchAdminService.ts",
    "CoreAttendanceWorkZoneService.ts",
  ]) {
    const source = fs.readFileSync(
      `src/services/${file}`, "utf8"
    );

    assert.match(source, /getAttendanceWorkerBaseUrl/);
    assert.doesNotMatch(source, /DEFAULT_ATTENDANCE_WORKER_URL/);
    assert.doesNotMatch(source, /malikat-attendance\.maedin\.workers\.dev/);
    assert.match(source, /isAnonymous/);
    assert.match(source, /redirect:\s*"error"/);
  }
});

test("work zone mutation requires confirmed canonical response", () => {
  const source = fs.readFileSync(
    "src/services/CoreAttendanceWorkZoneService.ts",
    "utf8"
  );

  assert.match(source, /attendance_work_zone_unconfirmed/);
  assert.doesNotMatch(source, /payload\?\.zone\s*\|\|\s*zone/);
});

test("work zone service protects asynchronous session boundaries", () => {
  const source = fs.readFileSync(
    "src/services/CoreAttendanceWorkZoneService.ts",
    "utf8"
  );

  assert.match(source, /getAuthSessionGeneration/);
  assert.match(source, /await user\.getIdToken\(\);\s*assertSession\(\)/);
  assert.match(source, /await response\.json\(\).*?;\s*assertSession\(\)/s);
});