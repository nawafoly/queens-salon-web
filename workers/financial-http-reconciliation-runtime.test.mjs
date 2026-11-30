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
      salon_id TEXT,
      id TEXT,
      lifecycle_revision INTEGER,
      PRIMARY KEY(salon_id,id)
    );

    CREATE TABLE booking_reconciliation_jobs (
      salon_id TEXT,
      booking_id TEXT,
      state TEXT,
      generation INTEGER,
      attempts INTEGER,
      last_error TEXT,
      lease_token TEXT,
      lease_until INTEGER,
      source_kind TEXT,
      source_id TEXT,
      PRIMARY KEY(salon_id,booking_id)
    );

    CREATE TABLE booking_reconciliation_attempts (
      salon_id TEXT,
      booking_id TEXT,
      generation INTEGER,
      attempt INTEGER,
      source_kind TEXT,
      source_id TEXT,
      outcome TEXT,
      finished_at INTEGER
    );

    INSERT INTO bookings
    VALUES ('main','booking-a',3);

    INSERT INTO booking_reconciliation_jobs
    VALUES (
      'main','booking-a','pending',2,0,
      NULL,NULL,NULL,'payment','payment-a'
    );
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
      UPDATE booking_reconciliation_jobs
      SET state='completed', attempts=1,
          last_error=NULL, lease_token=NULL,
          lease_until=NULL;

      INSERT INTO booking_reconciliation_attempts
      VALUES (
        'main','booking-a',2,1,
        'payment','payment-a',
        'completed',1700000000
      );
    `);
  }

  function snapshot() {
    return [
      ...sqlite.prepare("SELECT * FROM bookings").all(),
      ...sqlite.prepare(
        "SELECT * FROM booking_reconciliation_jobs"
      ).all(),
      ...sqlite.prepare(
        "SELECT * FROM booking_reconciliation_attempts"
      ).all(),
    ];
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
      db,salonId,bookingId
    ),
    respond: (
      value=payload,
      kind="payment"
    ) => helper(
      {},{},db,"main","operation-a",kind,value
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
    "needs_attention"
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
    "needs_attention"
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
    "needs_attention"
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
    "needs_attention"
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
    "needs_attention"
  );
});

test("read status is tenant isolated", async t => {
  const f = fixture(t);

  assert.equal(
    (await f.read("other-tenant")).effect,
    "durable_reconciliation_evidence_missing"
  );
});

test("read status is booking isolated", async t => {
  const f = fixture(t);

  assert.equal(
    (await f.read("main","other-booking")).effect,
    "durable_reconciliation_evidence_missing"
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
