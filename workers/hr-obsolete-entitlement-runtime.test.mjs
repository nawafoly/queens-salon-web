import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path =>
  readFileSync(new URL(path, import.meta.url), "utf8");

const requests = read(
  "./core/repositories/employee-requests.js"
);

const leaves = read(
  "./core/repositories/leaves.js"
);

test("obsolete entitlement blocking runtime is retired", () => {
  assert.doesNotMatch(
    requests,
    /entitlement_consumption_block/
  );
  assert.doesNotMatch(
    leaves,
    /entitlement_consumption_block/
  );
});

test("entitlement approvals retain canonical runtime", () => {
  assert.match(
    leaves,
    /ENTITLEMENT_CONSUMPTION_TYPES\.has\(leaveType\)\s*\)\s*\{\s*return 'time_entitlement_approve'/
  );
});

test("canonical entitlement approval engine remains connected", () => {
  assert.match(
    leaves,
    /case 'time_entitlement_approve':\s*return approveTimeEntitlementLeave\(/
  );
});

test("canonical entitlement cancellation remains connected", () => {
  assert.match(
    leaves,
    /case 'time_entitlement_cancel':\s*return cancelTimeEntitlementLeave\(/
  );
});

test("weekly rest consumption retains full-day validation", () => {
  assert.match(
    leaves,
    /weekly_rest_requires_single_full_day/
  );
  assert.match(
    leaves,
    /weekly_rest_requires_24h_block/
  );
});

test("custom leave and statutory compliance guards remain", () => {
  assert.match(requests, /hr_review_resolution_required/);
  assert.match(requests, /statutory_validation_required/);
  assert.match(requests, /documentation_verification_required/);
  assert.match(requests, /approved_policy_mismatch/);
});