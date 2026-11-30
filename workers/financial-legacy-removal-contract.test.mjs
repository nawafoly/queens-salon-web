import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

function source(name) {
  return readFileSync(
    new URL(
      `./core/repositories/${name}.js`,
      import.meta.url
    ),
    "utf8"
  );
}

for (const name of ["bookings", "payments", "refunds"]) {
  test(`${name} uses canonical durable financial reconciliation`, () => {
    const code = source(name);

    assert.match(
      code,
      /\breconcileRequiredBookingEffects\(/
    );

    assert.doesNotMatch(
      code,
      /\bawait reconcileCashbackForBooking\(/
    );

    assert.doesNotMatch(
      code,
      /\bawait safeRefreshTargetsForBooking\(/
    );

    const ast = ts.createSourceFile(
      `${name}.js`,
      code,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS
    );

    assert.equal(ast.parseDiagnostics.length, 0);
  });
}

test("atomic refund cannot suppress pending reconciliation", () => {
  const code = source("refunds");

  assert.doesNotMatch(
    code,
    /if\s*\(executionContext\)\s*return\s+row\s*;/
  );

  assert.match(
    code,
    /reconciliation_pending:\s*pending/
  );
});

test("durable reconciliation distinguishes missing evidence", () => {
  const code = source("booking-reconciliation");

  assert.match(
    code,
    /result === null/
  );

  assert.match(
    code,
    /durable_reconciliation_evidence_missing/
  );
});
