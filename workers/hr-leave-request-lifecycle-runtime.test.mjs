import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = path =>
  readFileSync(new URL(path, import.meta.url), "utf8");

const source = read(
  "./core/repositories/employee-requests-legacy.js"
);

const start = source.indexOf(
  "function validatePayload("
);

const end = source.indexOf(
  "\n    case 'exit_return':",
  start
);

assert.ok(start >= 0);
assert.ok(end > start);

const validation = source.slice(start, end);

const leaveStart = validation.indexOf(
  "case 'leave': {"
);

assert.ok(leaveStart >= 0);

const leaveBody = validation
  .slice(leaveStart)
  .trim()
  .replace(/^case 'leave':\s*\{/, "")
  .replace(/\}\s*$/, "");

class AppError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

const validateLeave = vm.runInNewContext(
  `(payload) => { ${leaveBody} }`,
  {
    AppError,
    cleanText: value =>
      String(value ?? "").trim(),
    validDate: value => {
      assert.match(value, /^\d{4}-\d{2}-\d{2}$/);
      return value;
    },
    validTime: value => {
      assert.match(value, /^\d{2}:\d{2}$/);
      return value;
    },
    requiredReason: value => {
      assert.ok(String(value ?? "").trim());
      return value;
    },
    durationMinutes: (from, to) => {
      const minutes = value => {
        const [h, m] = value.split(":").map(Number);
        return h * 60 + m;
      };
      return minutes(to) - minutes(from);
    },
  }
);

const fixture = {
  leaveType: "weekly_rest_substitute_use",
  startDate: "2027-01-10",
  endDate: "2027-01-10",
  durationKind: "full_day",
  entitlementMinutes: 1440,
  reason: "Synthetic test leave",
};

test("request normalization preserves weekly rest entitlement", () => {
  const result = validateLeave(fixture);
  assert.equal(result.leaveType, fixture.leaveType);
  assert.equal(result.entitlementMinutes, 1440);
  assert.equal(result.startDate, fixture.startDate);
});

test("request normalization preserves overtime entitlement", () => {
  const result = validateLeave({
    ...fixture,
    leaveType: "overtime_comp_time_use",
    entitlementMinutes: 120,
  });

  assert.equal(result.leaveType, "overtime_comp_time_use");
  assert.equal(result.entitlementMinutes, 120);
});

test("stored JSON round trip preserves entitlement evidence", () => {
  const normalized = validateLeave(fixture);
  const stored = JSON.parse(JSON.stringify(normalized));

  assert.equal(stored.entitlementMinutes, 1440);
  assert.equal(stored.leaveType, fixture.leaveType);
  assert.equal(stored.durationKind, "full_day");
});

test("missing leave type never silently becomes annual", () => {
  const result = validateLeave({
    ...fixture,
    leaveType: undefined,
  });

  assert.equal(result.leaveType, "");
});

test("partial leave retains requested time and entitlement", () => {
  const result = validateLeave({
    ...fixture,
    leaveType: "overtime_comp_time_use",
    durationKind: "partial",
    partialStartTime: "10:00",
    partialEndTime: "12:00",
    entitlementMinutes: 120,
  });

  assert.equal(result.partialStartTime, "10:00");
  assert.equal(result.partialEndTime, "12:00");
  assert.equal(result.entitlementMinutes, 120);
});

test("invalid date range fails before request storage", () => {
  assert.throws(
    () => validateLeave({
      ...fixture,
      endDate: "2027-01-09",
    }),
    /invalid_leave_range/
  );
});

test("canonical request entry rejects missing leave type", () => {
  const canonical = read(
    "./core/repositories/employee-requests.js"
  );

  assert.match(
    canonical,
    /const resolved = requireExplicitSaLeaveType\(payload\)/
  );
});

test("request storage serializes validated payload", () => {
  assert.match(
    source,
    /let payload = validatePayload\(type,/
  );

  assert.match(
    source,
    /payload_json: json\(payload\)/
  );
});