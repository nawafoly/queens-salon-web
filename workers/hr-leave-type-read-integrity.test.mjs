import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { SA_LEAVE_TYPES } from "../src/helpers/hr/saLeaveEntitlements.js";

const source = readFileSync(
  new URL(
    "../src/services/employeeLeaveRequestsCore.ts",
    import.meta.url
  ),
  "utf8"
);

const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
  reportDiagnostics: true,
});

assert.equal(
  (compiled.diagnostics || []).filter(
    d => d.category === ts.DiagnosticCategory.Error
  ).length,
  0
);

const exports = {};

vm.runInNewContext(compiled.outputText, {
  exports,
  require(name) {
    if (name === "../helpers/hr/saLeaveEntitlements.js") {
      return { SA_LEAVE_TYPES };
    }
    assert.equal(name, "./employeeRequests");
    return {
      listEmployeeRequests: async () => [],
    };
  },
});

const { mapCoreLeaveRequest } = exports;

assert.equal(typeof mapCoreLeaveRequest, "function");

function row(payload) {
  return {
    id: "request-test",
    employee_id: "employee-test",
    employee_uid: "employee-uid-test",
    request_number: "LEV-TEST",
    status: "submitted",
    version: 3,
    payload,
  };
}

for (const type of [
  ...new Set([
    ...Object.values(SA_LEAVE_TYPES),
    "rest",
    "other",
  ]),
]) {
  test(`preserves explicit recorded type: ${type}`, () => {
    assert.equal(
      mapCoreLeaveRequest(row({ leaveType: type })).type,
      type
    );
  });
}

test("preserves an explicit historical type", () => {
  assert.equal(
    mapCoreLeaveRequest(row({ type: "sick" })).type,
    "sick"
  );
});

for (const [name, payload] of [
  ["missing type", {}],
  ["empty type", { leaveType: "" }],
  ["blank type", { leaveType: "   " }],
  ["null type", { leaveType: null }],
  ["numeric type", { leaveType: 1 }],
  ["unknown type", { leaveType: "unknown-test" }],
]) {
  test(`${name} never becomes annual`, () => {
    const result = mapCoreLeaveRequest(row(payload));
    assert.equal(result.type, undefined);
    assert.equal(result.id, "request-test");
    assert.equal(result.employeeId, "employee-test");
    assert.equal(result.coreVersion, 3);
  });
}

test("invalid canonical type cannot fall back to historical annual", () => {
  assert.equal(
    mapCoreLeaveRequest(row({
      leaveType: "invalid-test",
      type: "annual",
    })).type,
    undefined
  );
});

test("canonical explicit type takes precedence", () => {
  assert.equal(
    mapCoreLeaveRequest(row({
      leaveType: "sick",
      type: "annual",
    })).type,
    "sick"
  );
});

test("missing type does not discard dates or operational reference", () => {
  const result = mapCoreLeaveRequest({
    ...row({
      startDate: "2026-12-20",
      endDate: "2026-12-22",
      reason: "Historical test",
    }),
    source_reference_type: "employee_leave",
    source_reference_id: "leave-test",
  });

  assert.equal(result.type, undefined);
  assert.equal(result.fromDate, "2026-12-20");
  assert.equal(result.toDate, "2026-12-22");
  assert.equal(result.days, 3);
  assert.equal(result.coreLeaveId, "leave-test");
  assert.equal(result.note, "Historical test");
});

test("mapper never defaults missing type to annual", () => {
  assert.doesNotMatch(
    source,
    /payload\.leaveType\s*\|\|\s*payload\.type\s*\|\|\s*"annual"/
  );
});

test("unknown recorded type retains its raw value", () => {
  const result = mapCoreLeaveRequest(row({
    leaveType: "historical-custom-test",
  }));

  assert.equal(result.type, undefined);
  assert.equal(result.rawLeaveType, "historical-custom-test");
});

test("snake-case canonical leave type remains readable", () => {
  const result = mapCoreLeaveRequest(row({
    leave_type: SA_LEAVE_TYPES.overtimeCompTimeUse,
  }));

  assert.equal(result.type, SA_LEAVE_TYPES.overtimeCompTimeUse);
});

test("missing type has no fabricated raw value", () => {
  const result = mapCoreLeaveRequest(row({}));

  assert.equal(result.type, undefined);
  assert.equal(result.rawLeaveType, undefined);
});

test("invalid canonical type does not inherit annual", () => {
  const result = mapCoreLeaveRequest(row({
    leaveType: "invalid-test",
    leave_type: "annual",
    type: "annual",
  }));

  assert.equal(result.type, undefined);
  assert.equal(result.rawLeaveType, "invalid-test");
});

const canonicalSource = readFileSync(
  new URL("../src/services/canonicalEmployeeLeaveRequests.ts", import.meta.url),
  "utf8"
);

const canonicalCompiled = ts.transpileModule(canonicalSource, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
  reportDiagnostics: true,
});

assert.equal(
  (canonicalCompiled.diagnostics || []).filter(
    d => d.category === ts.DiagnosticCategory.Error
  ).length,
  0
);

let authoritativeRow;
const canonicalExports = {};

vm.runInNewContext(canonicalCompiled.outputText, {
  exports: canonicalExports,

  require(name) {
    if (name === "./CoreHrService") {
      return { CoreHrService: {} };
    }

    if (name === "./employeeRequests") {
      return {
        getEmployeeRequest: async () => authoritativeRow,
        employeeRequestAction: async () => {
          throw new Error("Unexpected write");
        },
      };
    }

    if (name === "./employeeLeaveRequestsCore") {
      return exports;
    }

    throw new Error("Unexpected import: " + name);
  },
});

const previousRequest = {
  id: "request-test",
  employeeUid: "employee-uid-test",
  type: "annual",
  rawLeaveType: "annual",
  coreVersion: 2,
  fromDate: "",
  toDate: "",
};

for (const leaveType of Object.values(SA_LEAVE_TYPES)) {
  test("canonical refresh preserves: " + leaveType, async () => {
    authoritativeRow = row({ leaveType });

    const result =
      await canonicalExports.refreshCanonicalEmployeeLeaveRequest(
        previousRequest
      );

    assert.equal(result.type, leaveType);
    assert.equal(result.rawLeaveType, leaveType);
  });
}

test("canonical refresh cannot inherit stale annual", async () => {
  authoritativeRow = row({});

  const result =
    await canonicalExports.refreshCanonicalEmployeeLeaveRequest(
      previousRequest
    );

  assert.equal(result.type, undefined);
  assert.equal(result.rawLeaveType, undefined);
});

test("canonical refresh preserves unknown raw type", async () => {
  authoritativeRow = row({
    leaveType: "unknown-historical-test",
  });

  const result =
    await canonicalExports.refreshCanonicalEmployeeLeaveRequest(
      previousRequest
    );

  assert.equal(result.type, undefined);
  assert.equal(result.rawLeaveType, "unknown-historical-test");
});

test("weekly-rest substitute survives the actual request mapper", () => {
  const leaveType = SA_LEAVE_TYPES.weeklyRestSubstituteUse;
  assert.equal(leaveType, "weekly_rest_substitute_use");

  const result = mapCoreLeaveRequest(row({
    leaveType,
    startDate: "2026-12-20",
    endDate: "2026-12-20",
    entitlementMinutes: 1440,
  }));

  assert.equal(result.type, leaveType);
  assert.equal(result.rawLeaveType, leaveType);
  assert.equal(result.days, 1);
});
