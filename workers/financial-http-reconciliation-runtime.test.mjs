import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

import {
  readFinancialReconciliationStatus,
} from "./core/repositories/booking-reconciliation.js";

import {
  pendingResponseReconciliations,
  confirmedResponseReconciliations,
} from "../src/helpers/hr/reconciliationStatus.js";

function fixture(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());

  sqlite.exec(`
    CREATE TABLE bookings (
      salon_id TEXT, id TEXT, lifecycle_revision INTEGER, PRIMARY KEY (salon_id, id)
    );
    CREATE TABLE payments (salon_id TEXT, id TEXT, booking_id TEXT, status TEXT);
    CREATE TABLE refunds (salon_id TEXT, id TEXT, booking_id TEXT, status TEXT);
    CREATE TABLE invoices (salon_id TEXT, id TEXT, booking_id TEXT);
    CREATE TABLE booking_items (salon_id TEXT, id TEXT, booking_id TEXT);
    CREATE TABLE booking_lifecycle_receipts (
      salon_id TEXT, operation_id TEXT, PRIMARY KEY (salon_id, operation_id)
    );
    CREATE TABLE core_idempotency_operations (
      salon_id TEXT, operation_id TEXT, state TEXT, request_fingerprint TEXT,
      execution_token TEXT, response_status INTEGER, response_body TEXT, completed_at TEXT,
      PRIMARY KEY (salon_id, operation_id)
    );
    INSERT INTO bookings VALUES ('main', 'booking-a', 3);
    INSERT INTO core_idempotency_operations VALUES (
      'main', 'operation-a', 'pending', 'fingerprint-a', 'owner-a', NULL, NULL, NULL
    );
  `);
  for (const name of ['0124_booking_reconciliation_jobs', '0125_financial_reconciliation_evidence']) {
    sqlite.exec(readFileSync(new URL(`../migrations/core/${name}.sql`, import.meta.url), 'utf8'));
  }
  sqlite.exec(`
    INSERT INTO booking_reconciliation_enqueue VALUES ('main', 'booking-a', 'booking_target', 'booking-a');
    INSERT INTO payments VALUES ('main', 'payment-a', 'booking-a', 'paid');
    INSERT INTO financial_operation_reconciliation VALUES ('main','operation-a','fingerprint-a','owner-a','payment','payment-a','booking-a',2);
    UPDATE core_idempotency_operations
    SET state = 'completed', response_status = 200, completed_at = '2026-01-01',
      response_body = '{"ok":true,"data":{"id":"payment-a","salon_id":"main","booking_id":"booking-a"}}';
  `);

  const queries = [];

  const db = {
    prepare(sql) {
      return {
        bind(...params) {
          return {
            async first() {
              queries.push({sql,params});
              return sqlite.prepare(sql).get(...params) ?? null;
            },
          };
        },
      };
    },
  };

  function complete() {
    sqlite.exec(`
      INSERT INTO booking_reconciliation_attempts
      VALUES ('main','booking-a',2,1,'payment_create','payment-a',1699999999,NULL,'claimed');
      UPDATE booking_reconciliation_jobs
      SET state='completed', attempts=1, last_error=NULL, lease_token=NULL, lease_until=NULL;
      UPDATE booking_reconciliation_attempts SET outcome='completed', finished_at=1700000000;
    `);
  }

  function snapshot() {
    return Object.fromEntries([
      "bookings", "payments", "refunds", "booking_reconciliation_jobs", "booking_reconciliation_attempts",
      "booking_reconciliation_generations", "booking_reconciliation_completions", "financial_operation_reconciliation",
      "core_idempotency_operations",
    ].map(table => [table, sqlite.prepare("SELECT * FROM " + table).all()]));
  }

  const source = readFileSync(
    new URL("./core/index.js", import.meta.url),
    "utf8"
  );

  const ast = ts.createSourceFile(
    "index.js",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS
  );

  const declaration = ast.statements.find(
    node =>
      ts.isFunctionDeclaration(node) &&
      node.name?.text === "financialCommitHttpResponse"
  );

  assert.ok(declaration);

  const helper = vm.runInNewContext(
    declaration.getText(ast) +
      "\nfinancialCommitHttpResponse;",
    {
      readFinancialReconciliationStatus,
      jsonResponse: (_request,_env,status,payload) => ({
        status,
        payload: JSON.parse(JSON.stringify(payload)),
      }),
    }
  );

  const payload = {
    ok:true,
    data:{
      id:"payment-a",
      salon_id:"main",
      booking_id:"booking-a",
      amount_halalas:7500,
      status:"paid",
    },
  };

  return {
    sqlite,
    db,
    queries,
    complete,
    snapshot,
    payload,
    read: (
      salonId="main",
      bookingId="booking-a"
    ) => readFinancialReconciliationStatus(
      db,salonId,bookingId,{ operationId:"operation-a", fingerprint:"fingerprint-a", kind:"payment", entityId:"payment-a" }
    ),
    respond: (
      value=payload,
      kind="payment"
    ) => helper(
      {},{},db,"main","operation-a",kind,value,"fingerprint-a"
    ),
  };
}

test("pending generation is read using one SQL statement", async t => {
  const f = fixture(t);
  const before = f.snapshot();

  assert.deepEqual(await f.read(),{
    status:"pending",
    generation:2,
    attempts:0,
    effect:null,
  });

  assert.equal(f.queries.length,1);
  assert.deepEqual(f.snapshot(),before);
});

test("payment pending response returns 202 with commit evidence", async t => {
  const f = fixture(t);
  const before = f.snapshot();

  const response = await f.respond();

  assert.equal(response.status,202);
  assert.equal(response.payload.ok,true);
  assert.equal(response.payload.data.amount_halalas,7500);
  assert.equal(response.payload.receipt.operationId,"operation-a");
  assert.equal(response.payload.receipt.outcome,"applied");
  assert.equal(response.payload.reconciliation.status,"pending");

  assert.deepEqual(
    pendingResponseReconciliations(
      response.payload,response.status,"operation-a"
    ),
    [{id:"operation-a",status:"pending"}]
  );

  assert.deepEqual(f.snapshot(),before);
});

test("refund pending response preserves refund identity", async t => {
  const f = fixture(t);

  const response = await f.respond({
    ok:true,
    data:{
      ...f.payload.data,
      id:"refund-a",
      status:"completed",
    },
  },"refund");

  assert.equal(response.status,202);
  assert.equal(response.payload.receipt.kind,"refund");
  assert.equal(response.payload.receipt.entityId,"refund-a");
  assert.equal(response.payload.data.amount_halalas,7500);
});

test("missing job cannot appear as financial completion", async t => {
  const f = fixture(t);

  f.sqlite.exec("DELETE FROM booking_reconciliation_jobs");

  const response = await f.respond();

  assert.equal(response.status,202);
  assert.equal(
    response.payload.reconciliation.status,
    "unknown"
  );
  assert.equal(
    response.payload.reconciliation.effect,
    "durable_reconciliation_evidence_missing"
  );
});

test("missing schema produces a committed but unverified response", async t => {
  const f = fixture(t);

  f.sqlite.exec("DROP TABLE booking_reconciliation_jobs");

  const response = await f.respond();

  assert.equal(response.status,202);
  assert.equal(response.payload.ok,true);
  assert.equal(
    response.payload.reconciliation.effect,
    "durable_reconciliation_read_failed"
  );
});

test("current completed generation has durable attempt evidence", async t => {
  const f = fixture(t);
  f.complete();

  assert.deepEqual(await f.read(),{
    status:"completed",
    generation:2,
    attempts:1,
    effect:null,
    evidence:{
      operationId:"operation-a",salonId:"main",bookingId:"booking-a",kind:"payment",
      entityId:"payment-a",operationGeneration:2,completedGeneration:2,completedAttempt:1
    },
  });

  assert.equal(f.queries.length,1);
});

test("completed job without matching attempt is not completed", async t => {
  const f = fixture(t);
  f.complete();

  f.sqlite.exec(
    "DELETE FROM booking_reconciliation_attempts"
  );

  assert.equal(
    (await f.read()).status,
    "unknown"
  );
});

test("historical generation cannot establish current completion", async t => {
  const f = fixture(t);
  f.complete();

  f.sqlite.exec(
    "UPDATE booking_reconciliation_jobs SET generation=3"
  );

  assert.equal(
    (await f.read()).status,
    "unknown"
  );
});

test("wrong source identity cannot establish current completion", async t => {
  const f = fixture(t);
  f.complete();

  f.sqlite.exec(`
    UPDATE booking_reconciliation_attempts
    SET source_id='other-payment'
  `);

  assert.equal(
    (await f.read()).status,
    "unknown"
  );
});

test("active lease cannot establish completion", async t => {
  const f = fixture(t);
  f.complete();

  f.sqlite.exec(`
    UPDATE booking_reconciliation_jobs
    SET lease_token='active'
  `);

  assert.equal(
    (await f.read()).status,
    "unknown"
  );
});

test("read status is tenant isolated", async t => {
  const f = fixture(t);

  assert.equal(
    (await f.read("other-tenant")).effect,
    "durable_reconciliation_binding_unverified"
  );
});

test("read status is booking isolated", async t => {
  const f = fixture(t);

  assert.equal(
    (await f.read("main","other-booking")).effect,
    "durable_reconciliation_binding_unverified"
  );
});

test("non-booking financial commit preserves response contract", async t => {
  const f = fixture(t);

  const payload = {
    ok:true,
    data:{...f.payload.data,booking_id:null},
  };

  const response = await f.respond(payload);

  assert.equal(response.status,200);
  assert.deepEqual(response.payload,payload);
  assert.equal(f.queries.length,0);
});

test("initial pending and later completed response preserve commit fields", async t => {
  const f = fixture(t);

  const original = JSON.stringify(f.payload);

  const pending = await f.respond();

  assert.equal(pending.status,202);

  f.complete();

  const before = f.snapshot();
  const completed = await f.respond();

  assert.equal(completed.status,200);
  assert.deepEqual(completed.payload.data,f.payload.data);
  assert.deepEqual(
    completed.payload.receipt,
    pending.payload.receipt
  );

  assert.equal(
    completed.payload.reconciliation.status,
    "completed"
  );

  assert.deepEqual(
    confirmedResponseReconciliations(
      completed.payload,200,"operation-a"
    ),
    [{id:"operation-a",status:"completed"}]
  );

  assert.deepEqual(
    confirmedResponseReconciliations(
      completed.payload,200,"other-operation"
    ),
    []
  );

  assert.equal(JSON.stringify(f.payload),original);
  assert.deepEqual(f.snapshot(),before);
});

test("administrator attention cannot clear pending notification", async t => {
  const f = fixture(t);

  f.sqlite.exec(`
    UPDATE booking_reconciliation_jobs
    SET state='needs_attention',
        attempts=8,
        last_error='cashback'
  `);

  const response = await f.respond();

  assert.equal(response.status,202);

  assert.deepEqual(
    confirmedResponseReconciliations(
      response.payload,response.status,"operation-a"
    ),
    []
  );
});

for (const [label, mutate] of [
  ["missing binding", "DELETE FROM financial_operation_reconciliation"],
  ["wrong generation", "UPDATE financial_operation_reconciliation SET generation=1"],
  ["wrong tenant", "UPDATE financial_operation_reconciliation SET salon_id='other'"],
  ["wrong booking", "UPDATE financial_operation_reconciliation SET booking_id='other'"],
  ["wrong entity", "UPDATE financial_operation_reconciliation SET entity_id='other'"],
  ["wrong kind", "UPDATE financial_operation_reconciliation SET entity_kind='refund'"],
  ["wrong fingerprint", "UPDATE financial_operation_reconciliation SET request_fingerprint='other'"],
  ["wrong execution owner", "UPDATE financial_operation_reconciliation SET execution_token='other'"],
]) {
  test(`B08 D6 ${label} cannot clear an operation warning`, async t => {
    const f = fixture(t);
    f.complete();
    // Use the full read path with synthetic corruption that normal writes forbid.
    f.sqlite.exec("PRAGMA foreign_keys=OFF; DROP TRIGGER trg_financial_reconciliation_binding_immutable");
    f.sqlite.exec(mutate);
    const before = f.snapshot();
    const response = await f.respond();
    assert.equal(response.status, 202);
    assert.equal(response.payload.reconciliation.status, "unknown");
    assert.equal(response.payload.reconciliation.effect, "durable_reconciliation_binding_unverified");
    assert.deepEqual(confirmedResponseReconciliations(response.payload, 202, "operation-a"), []);
    assert.equal(f.queries.length, 1);
    assert.deepEqual(f.snapshot(), before);
  });
}

test("B08 D6 a completion with a forged timestamp cannot stand in for a sealed attempt", async t => {
  const f = fixture(t);
  f.complete();
  f.sqlite.exec("UPDATE booking_reconciliation_attempts SET finished_at=1700000001");
  const response = await f.respond();
  assert.equal(response.status, 202);
  assert.equal(response.payload.reconciliation.effect, "durable_reconciliation_evidence_invalid");
});

test("B08 D7 a missing historical job without a journal is never reconstructed", async t => {
  const f = fixture(t);
  f.sqlite.exec(`
    INSERT INTO bookings VALUES ('main','legacy-booking',1);
    INSERT INTO core_idempotency_operations VALUES (
      'main','legacy-operation','completed','legacy-fingerprint','legacy-owner',200,
      '{"ok":true,"data":{"id":"legacy-payment","salon_id":"main","booking_id":"legacy-booking"}}',
      '2026-01-01'
    );
  `);
  const { recoverBookingReconciliation } = await import("./core/repositories/booking-reconciliation.js");
  const db = {
    prepare(sql) {
      return {
        bind(...params) {
          return {
            run: async () => f.sqlite.prepare(sql).run(...params),
            all: async () => ({ results: f.sqlite.prepare(sql).all(...params) }),
          };
        },
      };
    },
  };
  await recoverBookingReconciliation(db, "main");
  assert.equal(f.sqlite.prepare("SELECT 1 FROM booking_reconciliation_jobs WHERE booking_id='legacy-booking'").get(), undefined);
  const status = await readFinancialReconciliationStatus(f.db, "main", "legacy-booking", {
    operationId: "legacy-operation", fingerprint: "legacy-fingerprint", kind: "payment", entityId: "legacy-payment",
  });
  assert.deepEqual(status, { status: "unknown", effect: "durable_reconciliation_binding_unverified" });
});

test("B08 D6 lifecycle pending and completed states each use one snapshot", async t => {
  const f = fixture(t);
  f.sqlite.exec(`
    ALTER TABLE booking_lifecycle_receipts ADD COLUMN booking_id TEXT;
    ALTER TABLE booking_lifecycle_receipts ADD COLUMN action TEXT;
    ALTER TABLE booking_lifecycle_receipts ADD COLUMN lifecycle_revision INTEGER;
    ALTER TABLE booking_lifecycle_receipts ADD COLUMN outcome TEXT;
    INSERT INTO core_idempotency_operations VALUES (
      'main','booking-operation','completed','booking-fingerprint','booking-owner',200,'{}','2026-01-01'
    );
    INSERT INTO booking_lifecycle_reconciliation (salon_id,operation_id,booking_id,generation_before)
    VALUES ('main','booking-operation','booking-a',1);
    INSERT INTO booking_lifecycle_receipts VALUES ('main','booking-operation','booking-a','complete',3,'applied');
  `);
  const { readBookingLifecycleReconciliation } = await import("./core/repositories/booking-reconciliation.js");
  const receipt = { action: "complete", bookingId: "booking-a", operationId: "booking-operation", revision: 3, outcome: "applied" };
  assert.equal((await readBookingLifecycleReconciliation(f.db, "main", receipt)).status, "pending");
  assert.equal(f.queries.length, 1);
  f.complete();
  const before = f.snapshot();
  const completed = await readBookingLifecycleReconciliation(f.db, "main", receipt);
  assert.equal(completed.status, "completed");
  assert.equal(completed.evidence.operationId, receipt.operationId);
  assert.equal(f.queries.length, 2);
  assert.deepEqual(f.snapshot(), before);

  f.sqlite.exec(`
    INSERT INTO core_idempotency_operations VALUES (
      'main','notes-operation','completed','notes-fingerprint','notes-owner',200,'{}','2026-01-01'
    );
    INSERT INTO booking_lifecycle_reconciliation (salon_id,operation_id,booking_id,generation_before)
    VALUES ('main','notes-operation','booking-a',2);
    INSERT INTO booking_lifecycle_receipts VALUES ('main','notes-operation','booking-a','patch',3,'applied');
  `);
  const notes = { ...receipt, action: "patch", operationId: "notes-operation" };
  assert.equal(await readBookingLifecycleReconciliation(f.db, "main", notes), null);
  assert.equal(f.queries.length, 3);
});
