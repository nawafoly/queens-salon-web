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
  "export async function transitionEmployeeRequest("
);

assert.ok(start >= 0);

const transition = source.slice(start);

const guard = transition.match(
  /if \(actionKey === 'execute'\) \{\s*(if \(options\.ownOnly\) \{\s*throw new AppError\(403, 'core_employee_request:employee_action_forbidden'\);\s*\})/
);

assert.ok(guard, "Execution authorization guard missing");

class AppError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

const runGuard = vm.runInNewContext(
  `(options) => { ${guard[1]} return true; }`,
  { AppError }
);

test("employee self-service cannot execute operational requests", () => {
  assert.throws(
    () => runGuard({ ownOnly: true }),
    error =>
      error.status === 403 &&
      error.code === "core_employee_request:employee_action_forbidden"
  );
});

test("administrative execution continues to downstream validation", () => {
  assert.equal(runGuard({ ownOnly: false }), true);
});

test("authorization precedes execution state mutation", () => {
  const executionStart = transition.indexOf(
    "if (actionKey === 'execute')"
  );

  const denied = transition.indexOf(
    "employee_action_forbidden",
    executionStart
  );

  const mutation = transition.indexOf(
    "await updateStatus(",
    executionStart
  );

  assert.ok(executionStart >= 0);
  assert.ok(denied > executionStart);
  assert.ok(mutation > denied);
});

test("existing execution version conflict protection remains", () => {
  assert.match(
    transition,
    /core_employee_request:version_conflict/
  );
});

test("completed request failure guard remains intact", () => {
  assert.match(
    transition,
    /employee_request_post_completion_failure/
  );
});