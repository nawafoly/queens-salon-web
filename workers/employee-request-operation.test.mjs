import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildEmployeeRequestSubmission,
  resolveEmployeeRequestClientOperationId,
  resolveEmployeeRequestOperation,
} from "../src/services/employeeRequestOperation.ts";

test("employee request retries reuse the key only for the same owner, tenant, type and payload", () => {
  const identity = {
    tenantId: "salon-a",
    actorUid: "employee-uid",
    employeeId: "employee-a",
  };
  const first = resolveEmployeeRequestOperation(null, identity, "salary_certificate", {
    addressee: "Bank",
    reason: "Proof of employment",
  });
  const edited = resolveEmployeeRequestOperation([first], identity, "salary_certificate", {
    addressee: "Bank",
    reason: "Updated purpose",
  });
  const restored = resolveEmployeeRequestOperation([first, edited], identity, "salary_certificate", {
    reason: "Proof of employment",
    addressee: "Bank",
  });
  assert.equal(restored.key, first.key);
  assert.notEqual(
    resolveEmployeeRequestOperation(null, identity, "salary_certificate", {
      addressee: "Bank",
      reason: "Proof of employment",
    }).key,
    first.key
  );
  const retry = resolveEmployeeRequestOperation(first, identity, "salary_certificate", {
    reason: "Proof of employment",
    addressee: "Bank",
  });

  assert.equal(retry.key, first.key);
  assert.equal(retry, first);
  assert.notEqual(
    resolveEmployeeRequestOperation(first, identity, "salary_certificate", {
      addressee: "Bank",
      reason: "Updated purpose",
    }).key,
    first.key
  );
  assert.notEqual(
    resolveEmployeeRequestOperation(first, identity, "attendance_correction", {
      addressee: "Bank",
      reason: "Proof of employment",
    }).key,
    first.key
  );
  assert.notEqual(
    resolveEmployeeRequestOperation(first, { ...identity, actorUid: "other-user" }, "salary_certificate", {
      addressee: "Bank",
      reason: "Proof of employment",
    }).key,
    first.key
  );
  assert.notEqual(
    resolveEmployeeRequestOperation(first, { ...identity, employeeId: "employee-b" }, "salary_certificate", {
      addressee: "Bank",
      reason: "Proof of employment",
    }).key,
    first.key
  );
  assert.notEqual(
    resolveEmployeeRequestOperation(first, { ...identity, tenantId: "salon-b" }, "salary_certificate", {
      addressee: "Bank",
      reason: "Proof of employment",
    }).key,
    first.key
  );
});

test("submission adapter uses one compatible body and header key and rejects conflicts", () => {
  const submission = buildEmployeeRequestSubmission(
    { requestType: "salary_certificate", payload: { addressee: "Bank" } },
    "employee-request:salary_certificate:stable-key"
  );

  assert.equal(submission.operationId, submission.body.idempotencyKey);
  assert.equal(
    resolveEmployeeRequestClientOperationId(
      submission.operationId,
      submission.body,
      () => "unexpected-new-key"
    ),
    submission.operationId
  );
  assert.equal(
    resolveEmployeeRequestClientOperationId(
      undefined,
      Object.create({ idempotencyKey: "inherited-key" }),
      () => "generated-key"
    ),
    "generated-key"
  );
  assert.throws(
    () => resolveEmployeeRequestClientOperationId(
      "header-key",
      { idempotencyKey: "body-key" },
      () => "unexpected-new-key"
    ),
    /conflict/
  );
  assert.throws(
    () => resolveEmployeeRequestClientOperationId(
      undefined,
      { idempotencyKey: "camel-key", idempotency_key: "snake-key" },
      () => "unexpected-new-key"
    ),
    /conflict/
  );
});
