import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = path =>
  readFileSync(new URL(path, import.meta.url), "utf8");

const source = read(
  "./core/repositories/employee-requests.js"
);

const routes = read("./core/index.js");

const start = source.indexOf(
  "  const transitioned = await legacyTransitionEmployeeRequest("
);

assert.ok(start >= 0);

const body = source.slice(start).trim();

class AppError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function fixture(overrides = {}) {
  const calls = [];
  const approved = {
    id: "leave-request-test",
    status: "approved",
    execution_status: "not_started",
    source_reference_id: null,
    version: 7,
  };

  const scope = {
    db: {},
    salonId: "test-salon",
    idValue: approved.id,
    action: "approve",
    actionKey: "approve",
    requestType: "leave",
    input: { version: 6 },
    actor: { uid: "authorized-test-admin" },
    options: { autoExecuteApprovedLeave: true },
    AppError,
    cleanText: value => String(value ?? "").trim(),
    legacyTransitionEmployeeRequest: async (...args) => {
      calls.push({ stage: "approval", args });
      return approved;
    },
    transitionEmployeeRequest: async (...args) => {
      calls.push({ stage: "canonical_execution", args });
      return {
        ...approved,
        status: "completed",
        execution_status: "completed",
        source_reference_id: "test-leave",
        version: 9,
      };
    },
    ...overrides,
  };

  const run = vm.runInNewContext(
    "(async () => {\n" + body + ")",
    scope
  );

  return { run, calls, approved };
}

test("authorized leave approval invokes canonical execution", async () => {
  const { run, calls } = fixture();

  const result = await run();

  assert.equal(result.status, "completed");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].stage, "canonical_execution");
  assert.equal(calls[1].args[3], "execute");
  assert.equal(calls[1].args[4].version, 7);
  assert.equal(
    calls[1].args[4].idempotencyKey,
    "leave_auto_execute:7"
  );
  assert.equal(
    calls[1].args[6].autoExecuteApprovedLeave,
    false
  );
});

test("approval without execution authority remains approved", async () => {
  const { run, calls } = fixture({
    options: { autoExecuteApprovedLeave: false },
  });

  assert.equal((await run()).status, "approved");
  assert.equal(calls.length, 1);
});

test("self-service context never triggers automatic execution", async () => {
  const { run, calls } = fixture({
    options: {
      ownOnly: true,
      autoExecuteApprovedLeave: true,
    },
  });

  await run();
  assert.equal(calls.length, 1);
});

test("non-leave approval is unchanged", async () => {
  const { run, calls } = fixture({
    requestType: "salary_advance",
  });

  await run();
  assert.equal(calls.length, 1);
});

test("non-approval transitions cannot trigger auto execution", async () => {
  const { run, calls } = fixture({
    actionKey: "execute",
  });

  await run();
  assert.equal(calls.length, 1);
});

test("execution errors are not presented as completed requests", async () => {
  const { run } = fixture({
    transitionEmployeeRequest: async () => {
      throw new Error("execution_failed");
    },
  });

  await assert.rejects(run, /execution_failed/);
});

test("invalid execution state is rejected", async () => {
  const { run, calls } = fixture({
    legacyTransitionEmployeeRequest: async () => ({
      status: "approved",
      execution_status: "running",
      version: 7,
    }),
  });

  await assert.rejects(
    run,
    /leave_auto_execution_state_conflict/
  );

  assert.equal(calls.length, 0);
});

test("existing operational reference prevents automatic execution", async () => {
  const { run } = fixture({
    legacyTransitionEmployeeRequest: async () => ({
      status: "approved",
      execution_status: "not_started",
      source_reference_id: "existing-leave",
      version: 7,
    }),
  });

  await assert.rejects(
    run,
    /leave_auto_execution_state_conflict/
  );
});

test("route grants automation only to authorized leave approval", () => {
  assert.match(
    routes,
    /autoExecuteApprovedLeave:\s*requestRow\.request_type === "leave" &&\s*route\.action === "approve" &&\s*\(leaveManager \|\| ctx\.permissions\.includes\("employee_requests\.execute"\)\)/
  );

  assert.match(
    routes,
    /await requireFinalLeaveAuthority\(db, ctx\.salonId, actorInfo, requestRow\.employee_id\)/
  );
});

test("canonical policy and documentation validation remain active", () => {
  assert.match(source, /approved_policy_mismatch/);
  assert.match(source, /documentation_verification_required/);
  assert.match(source, /assertLeaveRequestDecisionAllowed\(/);
});