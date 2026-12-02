import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(
  new URL(
    "./core/repositories/employee-requests-legacy.js",
    import.meta.url
  ),
  "utf8"
);

const transition = source.slice(
  source.indexOf(
    "export async function transitionEmployeeRequest("
  )
);

test("execution failure re-reads authoritative request state", () => {
  assert.match(
    transition,
    /catch \(error\) \{\s*\/\/ Notification[\s\S]*?const executionState = await getRow\(db, salonId, row\.id\)/
  );
});

test("completed request with operational reference is not downgraded", () => {
  assert.match(
    transition,
    /executionState\.status === 'completed' &&\s*executionState\.execution_status === 'completed' &&\s*cleanText\(executionState\.source_reference_id\)/
  );
});

test("completed request returns before failure mutation", () => {
  const start = transition.indexOf(
    "const executionState = await getRow"
  );

  const returned = transition.indexOf(
    "return requestSummary(executionState)",
    start
  );

  const failureWrite = transition.indexOf(
    "SET execution_status = 'failed'",
    start
  );

  assert.ok(start >= 0);
  assert.ok(returned > start);
  assert.ok(failureWrite > returned);
});

test("failure mutation is restricted to running execution", () => {
  assert.match(
    transition,
    /UPDATE employee_requests SET execution_status = 'failed'[^`]+AND status = 'executing' AND execution_status = 'running'/
  );
});

test("operational completion still requires a source reference", () => {
  assert.match(
    transition,
    /if \(!sourceType \|\| !sourceId\) throw new AppError/
  );
});