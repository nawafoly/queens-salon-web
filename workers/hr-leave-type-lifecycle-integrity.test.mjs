
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  SA_LEAVE_TYPES,
} from "../src/helpers/hr/saLeaveEntitlements.js";

import {
  requireExplicitSaLeaveType,
} from "./core/repositories/leaves.js";

import {
  canonicalizeNewLeaveRequestPayload,
} from "./core/repositories/employee-requests.js";

function canonicalize(payload) {
  return canonicalizeNewLeaveRequestPayload(
    payload,
    requireExplicitSaLeaveType(payload)
  );
}

for (const type of Object.values(SA_LEAVE_TYPES)) {
  for (const field of ["leaveType", "leave_type"]) {
    test("canonical stored type: " + field + ":" + type, () => {
      const input = {
        [field]: type,
        startDate: "2027-01-20",
        endDate: "2027-01-21",
        reason: "Synthetic integrity test",
      };

      const before = structuredClone(input);
      const stored = canonicalize(input);

      assert.equal(stored.leaveType, type);
      assert.equal(
        Object.hasOwn(stored, "leave_type"),
        false
      );

      assert.equal(
        Object.hasOwn(stored, "type"),
        false
      );

      assert.equal(stored.startDate, input.startDate);
      assert.equal(stored.endDate, input.endDate);
      assert.equal(stored.reason, input.reason);

      assert.deepEqual(input, before);

      const persisted = JSON.parse(
        JSON.stringify(stored)
      );

      assert.equal(
        requireExplicitSaLeaveType(persisted).leaveType,
        type
      );
    });
  }
}

for (const input of [
  { leaveType: "other" },
  { leave_type: "other" },
  { leaveType: "other", leave_type: "other" },
]) {
  test("other alias survives subsequent validation: " + JSON.stringify(input), () => {
    const stored = canonicalize(input);

    assert.equal(
      stored.leaveType,
      "other_hr_review"
    );

    assert.equal(
      Object.hasOwn(stored, "leave_type"),
      false
    );

    assert.equal(
      requireExplicitSaLeaveType(stored).leaveType,
      "other_hr_review"
    );
  });
}

test("matching aliases collapse to one canonical field", () => {
  const stored = canonicalize({
    leaveType: " Annual ",
    leave_type: "annual",
  });

  for (const input of [
    { leaveType: "other_hr_review", leave_type: "other" },
    { leaveType: "other", leave_type: "other_hr_review" },
  ]) {
    test("equivalent other aliases collapse to one canonical field: " + JSON.stringify(input), () => {
      assert.deepEqual(canonicalize(input), {
        leaveType: "other_hr_review",
      });
    });
  }

  assert.deepEqual(stored, {
    leaveType: "annual",
  });
});

test("supported secondary type remains canonical", () => {
  const stored = canonicalize({
    leaveType: null,
    leave_type: "sick",
  });

  assert.deepEqual(stored, {
    leaveType: "sick",
  });
});

test("obsolete type field cannot remain in new stored payload", () => {
  const stored = canonicalize({
    leaveType: "sick",
    type: "annual",
  });

  assert.deepEqual(stored, {
    leaveType: "sick",
  });
});

test("conflicting recognized fields remain rejected", () => {
  assert.throws(
    () => canonicalize({
      leaveType: "annual",
      leave_type: "sick",
    }),
    {
      code: "core_leave:conflicting_leave_type",
    }
  );
});

test("unknown type cannot enter persisted HR review", () => {
  assert.throws(
    () => canonicalize({
      leave_type: "made_up_type",
    }),
    {
      code: "core_leave:invalid_leave_type",
    }
  );
});

test("caller cannot substitute a fabricated resolved type", () => {
  assert.throws(
    () => canonicalizeNewLeaveRequestPayload(
      { leaveType: "sick" },
      {
        rawLeaveType: "annual",
        leaveType: "annual",
      }
    ),
    {
      code: "core_leave:conflicting_leave_type",
    }
  );
});

test("canonicalization preserves signature and entitlement payload", () => {
  const input = {
    leave_type: "weekly_rest_substitute_use",
    startDate: "2027-01-20",
    endDate: "2027-01-20",
    entitlementMinutes: 1440,
    durationKind: "full_day",
    employeeSignature: "synthetic-signature",
    reason: "Synthetic compensatory leave",
  };

  const stored = canonicalize(input);

  assert.equal(stored.entitlementMinutes, 1440);
  assert.equal(stored.durationKind, "full_day");

  assert.equal(
    stored.employeeSignature,
    input.employeeSignature
  );

  assert.equal(stored.reason, input.reason);

  assert.equal(
    stored.leaveType,
    "weekly_rest_substitute_use"
  );
});

test("creation wrapper uses canonical payload before persistence", () => {
  const source = readFileSync(
    new URL(
      "./core/repositories/employee-requests.js",
      import.meta.url
    ),
    "utf8"
  );

  assert.ok(
    source.includes(
      "canonicalizeNewLeaveRequestPayload(payload, resolved)"
    )
  );

  assert.ok(
    source.includes("payload: nextPayload")
  );
});
