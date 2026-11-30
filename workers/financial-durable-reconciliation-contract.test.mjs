import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import ts from "typescript";

function source(relative) {
  return readFileSync(
    new URL(relative, import.meta.url),
    "utf8"
  );
}

function loadContract(result) {
  const code = source(
    "./core/repositories/booking-reconciliation.js"
  );

  const ast = ts.createSourceFile(
    "booking-reconciliation.js",
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS
  );

  const declaration = ast.statements.find(
    node =>
      ts.isFunctionDeclaration(node) &&
      node.name?.text === "reconcileRequiredBookingEffects"
  );

  assert.ok(declaration);
  assert.equal(ast.parseDiagnostics.length, 0);

  const calls = [];
  const exports = {};

  const compiled = ts.transpileModule(
    declaration.getText(ast),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
      },
    }
  ).outputText;

  vm.runInNewContext(compiled, {
    exports,
    reconcileQueuedBookingAfterCommit: async (...args) => {
      calls.push(args);
      if (result instanceof Error) throw result;
      return result;
    },
  });

  return {
    calls,
    run: (
      bookingId = "booking-a",
      salonId = "main",
      actorUid = "actor-a"
    ) =>
      exports.reconcileRequiredBookingEffects(
        {},
        salonId,
        bookingId,
        actorUid
      ),
  };
}

test("missing durable job cannot be reported completed", async () => {
  const f = loadContract(null);
  assert.equal(
    JSON.stringify(await f.run()),
    JSON.stringify(["durable_reconciliation_evidence_missing"])
  );
  assert.equal(f.calls.length, 1);
});

test("missing durable job cannot invoke legacy financial projections", async () => {
  const f = loadContract(null);
  await f.run();
  assert.equal(f.calls.length, 1);
});

test("completed durable reconciliation preserves an empty pending set", async () => {
  const f = loadContract([]);
  assert.equal((await f.run()).length, 0);
  assert.equal(f.calls.length, 1);
});

test("pending cashback remains visible", async () => {
  const f = loadContract(["cashback"]);
  assert.equal(
    JSON.stringify(await f.run()),
    JSON.stringify(["cashback"])
  );
});

test("pending target ledger remains visible", async () => {
  const f = loadContract(["employee_targets"]);
  assert.equal(
    JSON.stringify(await f.run()),
    JSON.stringify(["employee_targets"])
  );
});

test("multiple pending effects are preserved", async () => {
  const f = loadContract(["employee_targets", "cashback"]);
  assert.equal(
    JSON.stringify(await f.run()),
    JSON.stringify(["employee_targets", "cashback"])
  );
});

for (const value of [
  undefined,
  false,
  true,
  {},
  "completed",
  [null],
  [123],
  [""],
]) {
  test(`invalid evidence is rejected: ${JSON.stringify(value)}`, async () => {
    const f = loadContract(value);
    assert.equal(
      JSON.stringify(await f.run()),
      JSON.stringify(["durable_reconciliation_evidence_invalid"])
    );
  });
}

test("non-booking payment does not request booking reconciliation", async () => {
  const f = loadContract(null);
  assert.equal((await f.run("")).length, 0);
  assert.equal(f.calls.length, 0);
});

test("reconciliation preserves tenant booking and actor scope", async () => {
  const f = loadContract([]);
  await f.run("booking-b", "tenant-b", "actor-b");

  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0][1], "tenant-b");
  assert.equal(f.calls[0][2], "booking-b");
  assert.equal(f.calls[0][3], "actor-b");
});

test("unexpected reconciliation failure is not fabricated as success", async () => {
  const f = loadContract(new Error("synthetic_db_failure"));
  await assert.rejects(f.run(), /synthetic_db_failure/);
});

test("refund repository uses required durable reconciliation", () => {
  const code = source("./core/repositories/refunds.js");
  assert.match(
    code,
    /return reconcileRequiredBookingEffects\(/
  );
  assert.doesNotMatch(
    code,
    /\bawait safeRefreshTargetsForBooking\(/
  );
  assert.doesNotMatch(
    code,
    /\bawait reconcileCashbackForBooking\(/
  );
});

test("payment repository preserves pending durable effects", () => {
  const code = source("./core/repositories/payments.js");

  assert.match(
    code,
    /const pending = await reconcileRequiredBookingEffects\(/
  );

  assert.match(
    code,
    /reconciliation_pending: pending/
  );

  assert.doesNotMatch(
    code,
    /reconcileQueuedBookingAfterCommit\([^)]*\)\) === null/
  );
});
