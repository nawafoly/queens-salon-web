
import test from "node:test";
import assert from "node:assert/strict";
import { AppError } from "./core/errors.js";

import {
  SA_LEAVE_TYPES,
  getSaLeaveTypePolicy,
} from "../src/helpers/hr/saLeaveEntitlements.js";

import {
  requireExplicitSaLeaveType,
  leaveDecisionRuntime,
} from "./core/repositories/leaves.js";

function expectError(input, code) {
  assert.throws(
    () => requireExplicitSaLeaveType(input),
    error =>
      error instanceof AppError &&
      error.status === 400 &&
      error.code === code
  );
}

for (const type of Object.values(SA_LEAVE_TYPES)) {
  test("accepts canonical type: " + type, () => {
    const result = requireExplicitSaLeaveType({
      leaveType: type,
    });

    assert.equal(result.rawLeaveType, type);
    assert.equal(result.leaveType, type);

    assert.deepEqual(
      result.policy,
      getSaLeaveTypePolicy(type)
    );
  });

  test("accepts snake-case field: " + type, () => {
    assert.equal(
      requireExplicitSaLeaveType({
        leave_type: type,
      }).leaveType,
      type
    );
  });
}

for (const input of [
  {},
  { leaveType: undefined },
  { leaveType: null },
  { leaveType: "" },
  { leaveType: "   " },
]) {
  test("missing type: " + JSON.stringify(input), () => {
    expectError(
      input,
      "core_leave:leave_type_required"
    );
  });
}

for (const value of [
  0,
  1,
  false,
  true,
  {},
  [],
  ["annual"],
  "made_up_type",
  "unknown",
  "annuall",
  "general",
  "rest",
  "__proto__",
  "constructor",
]) {
  test("invalid type: " + JSON.stringify(value), () => {
    expectError(
      { leaveType: value },
      "core_leave:invalid_leave_type"
    );
  });
}

for (const value of [null, [], "annual", 1]) {
  test("invalid container: " + JSON.stringify(value), () => {
    expectError(
      value,
      "core_leave:invalid_leave_type"
    );
  });
}

for (const fields of [
  { leaveType: "annual", leave_type: "sick" },
  { leaveType: "sick", leave_type: "annual" },
  { leaveType: "other", leave_type: "annual" },
  { leaveType: "annual", leave_type: "other" },
]) {
  test("conflicting aliases: " + JSON.stringify(fields), () => {
    expectError(
      fields,
      "core_leave:conflicting_leave_type"
    );
  });
}

for (const fields of [
  { leaveType: "annual", leave_type: "" },
  { leaveType: "", leave_type: "annual" },
]) {
  test("malformed type alias is not treated as a recognized conflict: " + JSON.stringify(fields), () => {
    expectError(fields, "core_leave:leave_type_required");
  });
}

test("numeric secondary alias is rejected", () => {
  expectError({
    leaveType: "annual",
    leave_type: 123,
  }, "core_leave:invalid_leave_type");
});

test("numeric primary alias is rejected", () => {
  expectError({
    leaveType: 123,
    leave_type: "annual",
  }, "core_leave:invalid_leave_type");
});

test("matching aliases normalize consistently", () => {
  assert.equal(
    requireExplicitSaLeaveType({
      leaveType: " Annual ",
      leave_type: "annual",
    }).leaveType,
    "annual"
  );
});

for (const input of [
  { leaveType: "other_hr_review", leave_type: "other" },
  { leaveType: "other", leave_type: "other_hr_review" },
  { leaveType: " OTHER_HR_REVIEW ", leave_type: " other " },
]) {
  test("equivalent legacy aliases resolve semantically: " + JSON.stringify(input), () => {
    assert.equal(
      requireExplicitSaLeaveType(input).leaveType,
      "other_hr_review"
    );
  });
}

test("null primary field preserves supported secondary field", () => {
  assert.equal(
    requireExplicitSaLeaveType({
      leaveType: null,
      leave_type: "sick",
    }).leaveType,
    "sick"
  );
});

test("explicit other compatibility remains manual review", () => {
  const result = requireExplicitSaLeaveType({
    leaveType: "other",
  });

  assert.equal(result.rawLeaveType, "other");
  assert.equal(result.leaveType, "other_hr_review");
  assert.equal(result.policy.reviewRequired, true);
  assert.equal(result.policy.deductAnnualBalance, false);
  assert.equal(result.policy.affectsPayroll, false);
});

test("explicit HR review cannot auto-approve financially", () => {
  const result = requireExplicitSaLeaveType({
    leaveType: "other_hr_review",
  });

  assert.equal(result.policy.reviewRequired, true);

  assert.equal(
    leaveDecisionRuntime({
      leave_type: result.leaveType,
      status: "pending",
    }, "approved"),
    "hr_review_block"
  );
});

for (const [type, bucket, deduct, payroll] of [
  ["annual", "annual", true, false],
  ["emergency", "annual", true, false],
  ["sick", "sick_year", false, false],
  ["weekly_rest_substitute_use", "weekly_rest_due", false, false],
  ["overtime_comp_time_use", "overtime_comp", false, false],
  ["unpaid", null, false, true],
]) {
  test("financial policy remains isolated: " + type, () => {
    const { policy } = requireExplicitSaLeaveType({
      leaveType: type,
    });

    assert.equal(policy.entitlementBucket, bucket);
    assert.equal(policy.deductAnnualBalance, deduct);
    assert.equal(policy.affectsPayroll, payroll);
  });
}

for (const [type, expected] of [
  ["annual", "annual_cancel"],
  ["emergency", "annual_cancel"],
  ["sick", "sick_cancel"],
  ["weekly_rest_substitute_use", "time_entitlement_cancel"],
  ["overtime_comp_time_use", "time_entitlement_cancel"],
  ["marriage", "special_statutory_cancel"],
  ["maternity", "sensitive_family_cancel"],
]) {
  test("historical reversal dispatch preserved: " + type, () => {
    assert.equal(
      leaveDecisionRuntime({
        leave_type: type,
        status: "approved",
      }, "rejected"),
      expected
    );
  });
}
