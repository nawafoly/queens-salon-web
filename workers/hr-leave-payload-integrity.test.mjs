import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(
  new URL(
    "./core/repositories/employee-requests-legacy.js",
    import.meta.url
  ),
  "utf8"
);

const start = source.indexOf(
  "async function createLeaveEffect("
);

assert.ok(start >= 0);

const end = source.indexOf(
  "\nasync function ",
  start + 1
);

const effect = source.slice(
  start,
  end < 0 ? undefined : end
);

const mapping = effect.match(
  /leaveType:\s*cleanText\(payload\.leaveType\),\s*entitlementMinutes:\s*payload\.entitlementMinutes\s*\?\?\s*payload\.entitlement_minutes,/
);

assert.ok(mapping, "Canonical entitlement mapping missing");

const mapPayload = vm.runInNewContext(
  `(payload) => ({ ${mapping[0]} })`,
  {
    cleanText: value =>
      String(value ?? "").trim(),
  }
);

test("requested leave type is preserved", () => {
  const result = mapPayload({
    leaveType: "weekly_rest_substitute_use",
  });

  assert.equal(
    result.leaveType,
    "weekly_rest_substitute_use"
  );
});

test("missing leave type is not converted to annual", () => {
  assert.equal(mapPayload({}).leaveType, "");
});

test("camelCase entitlement minutes are preserved", () => {
  assert.equal(
    mapPayload({
      entitlementMinutes: 1440,
    }).entitlementMinutes,
    1440
  );
});

test("snake_case entitlement minutes are preserved", () => {
  assert.equal(
    mapPayload({
      entitlement_minutes: 120,
    }).entitlementMinutes,
    120
  );
});

test("missing entitlement minutes are not invented", () => {
  assert.equal(
    mapPayload({}).entitlementMinutes,
    undefined
  );
});

test("invalid zero minutes reach canonical validation", () => {
  assert.equal(
    mapPayload({
      entitlementMinutes: 0,
    }).entitlementMinutes,
    0
  );
});

test("negative entitlement minutes are not silently corrected", () => {
  assert.equal(
    mapPayload({
      entitlementMinutes: -60,
    }).entitlementMinutes,
    -60
  );
});

test("request identity remains linked to the operational leave", () => {
  assert.match(
    effect,
    /requestId:\s*row\.id/
  );
});

test("canonical approval remains responsible for leave execution", () => {
  assert.match(
    effect,
    /await decideLeave\s*\(/
  );
});