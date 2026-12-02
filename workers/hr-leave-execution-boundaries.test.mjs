import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path =>
  readFileSync(new URL(path, import.meta.url), "utf8");

const canonical = read(
  "./core/repositories/employee-requests.js"
);

const legacy = read(
  "./core/repositories/employee-requests-legacy.js"
);

const routes = read("./core/index.js");

test("leave transitions retain canonical compliance validation", () => {
  assert.match(
    canonical,
    /assertLeaveRequestDecisionAllowed\s*\(/
  );
});

test("custom leave execution retains approved financial policy", () => {
  assert.match(canonical, /approved_policy_mismatch/);
  assert.match(canonical, /hr_review_resolution_required/);
  assert.match(
    canonical,
    /input\s*=\s*\{\s*\.\.\.input,\s*manualLeavePolicy:\s*approvedPolicy\s*\}/
  );
});

test("sick leave execution retains documentation verification", () => {
  assert.match(
    canonical,
    /documentation_verification_required/
  );

  assert.match(
    canonical,
    /documentationVerified:\s*true/
  );
});

test("leave approval retains final authority verification", () => {
  assert.match(
    routes,
    /requireFinalLeaveAuthority\s*\(/
  );
});

test("leave execution uses existing operational effect", () => {
  assert.match(
    legacy,
    /case 'leave':\s*\{[\s\S]*?await createLeaveEffect\s*\(/
  );
});

test("execution requires an operational source reference", () => {
  assert.match(
    legacy,
    /core_employee_request:execution_reference_missing/
  );
});

test("execution failures remain explicitly recorded", () => {
  assert.match(
    legacy,
    /execution_status\s*=\s*'failed'/
  );

  assert.match(
    legacy,
    /eventType:\s*'execution_failed'/
  );
});

test("failed execution supports version-checked retry", () => {
  assert.match(
    legacy,
    /row\.status === 'executing' && row\.execution_status === 'failed'/
  );

  assert.match(
    legacy,
    /core_employee_request:version_conflict/
  );
});

test("successful execution retains completion event", () => {
  assert.match(
    legacy,
    /eventType:\s*'execution_completed'/
  );
});

test("existing leave reversal mechanism remains available", () => {
  assert.match(
    legacy,
    /async function cancelExecutedLeaveRequest\s*\(/
  );
});