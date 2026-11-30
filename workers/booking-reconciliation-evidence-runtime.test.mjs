import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

import {
  bookingReconciliationCompletionEvidence,
} from "./core/repositories/booking-reconciliation.js";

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
      generation INTEGER,
      attempts INTEGER,
      state TEXT,
      source_kind TEXT,
      source_id TEXT,
      last_error TEXT,
      lease_token TEXT,
      lease_until INTEGER,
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
      finished_at INTEGER,
      PRIMARY KEY(salon_id,booking_id,generation,attempt)
    );

    INSERT INTO bookings
    VALUES ('main','booking-a',3);

    INSERT INTO booking_reconciliation_jobs
    VALUES (
      'main','booking-a',2,2,'completed',
      'booking','booking-a',NULL,NULL,NULL
    );

    INSERT INTO booking_reconciliation_attempts
    VALUES (
      'main','booking-a',2,2,
      'booking','booking-a','completed',1700000000
    );
  `);

  const db = {
    prepare(sql) {
      return {
        bind(...params) {
          return {
            async first() {
              return sqlite.prepare(sql).get(...params) ?? null;
            },
          };
        },
      };
    },
  };

  return {
    sqlite,
    db,
    read: (
      tenant = "main",
      booking = "booking-a",
      revision = 3
    ) => bookingReconciliationCompletionEvidence(
      db, tenant, booking, revision
    ),
    snapshot() {
      return [
        ...sqlite.prepare("SELECT * FROM bookings").all(),
        ...sqlite.prepare(
          "SELECT * FROM booking_reconciliation_jobs"
        ).all(),
        ...sqlite.prepare(
          "SELECT * FROM booking_reconciliation_attempts"
        ).all(),
      ];
    },
  };
}

test("verified current generation returns explicit completion", async t => {
  const f = fixture(t);
  const before = f.snapshot();

  assert.deepEqual(await f.read(), {
    status: "completed",
    generation: 2,
    attempts: 2,
    effect: null,
  });

  assert.deepEqual(f.snapshot(), before);
});

const invalidStates = [
  [
    "pending job",
    "UPDATE booking_reconciliation_jobs SET state='pending'"
  ],
  [
    "needs attention",
    "UPDATE booking_reconciliation_jobs SET state='needs_attention'"
  ],
  [
    "unattempted job",
    "UPDATE booking_reconciliation_jobs SET attempts=0"
  ],
  [
    "missing attempt",
    "DELETE FROM booking_reconciliation_attempts"
  ],
  [
    "missing job",
    "DELETE FROM booking_reconciliation_jobs"
  ],
  [
    "missing booking",
    "DELETE FROM bookings"
  ],
  [
    "claimed attempt",
    "UPDATE booking_reconciliation_attempts SET outcome='claimed'"
  ],
  [
    "interrupted attempt",
    "UPDATE booking_reconciliation_attempts SET outcome='interrupted'"
  ],
  [
    "superseded attempt",
    "UPDATE booking_reconciliation_attempts SET outcome='superseded'"
  ],
  [
    "wrong generation",
    "UPDATE booking_reconciliation_attempts SET generation=1"
  ],
  [
    "wrong attempt number",
    "UPDATE booking_reconciliation_attempts SET attempt=1"
  ],
  [
    "wrong source kind",
    "UPDATE booking_reconciliation_attempts SET source_kind='refund'"
  ],
  [
    "wrong source identity",
    "UPDATE booking_reconciliation_attempts SET source_id='other'"
  ],
  [
    "unfinished attempt",
    "UPDATE booking_reconciliation_attempts SET finished_at=NULL"
  ],
  [
    "invalid completion timestamp",
    "UPDATE booking_reconciliation_attempts SET finished_at=0"
  ],
  [
    "remaining error",
    "UPDATE booking_reconciliation_jobs SET last_error='cashback'"
  ],
  [
    "active lease token",
    "UPDATE booking_reconciliation_jobs SET lease_token='active'"
  ],
  [
    "remaining lease deadline",
    "UPDATE booking_reconciliation_jobs SET lease_until=1700000001"
  ],
  [
    "newer booking revision",
    "UPDATE bookings SET lifecycle_revision=4"
  ],
];

for (const [name, mutation] of invalidStates) {
  test(`completion rejects ${name}`, async t => {
    const f = fixture(t);
    f.sqlite.exec(mutation);
    const before = f.snapshot();

    assert.equal(await f.read(), null);
    assert.deepEqual(f.snapshot(), before);
  });
}

test("completion is tenant bound", async t => {
  const f = fixture(t);
  assert.equal(await f.read("other-tenant"), null);
});

test("completion is booking bound", async t => {
  const f = fixture(t);
  assert.equal(await f.read("main", "booking-b"), null);
});

test("completion rejects invalid revision", async t => {
  const f = fixture(t);

  for (const revision of [-1, 1.5, "3", NaN, null]) {
    assert.equal(
      await f.read("main", "booking-a", revision),
      null
    );
  }
});

test("completion rejects previous and future revisions", async t => {
  const f = fixture(t);

  assert.equal(await f.read("main", "booking-a", 2), null);
  assert.equal(await f.read("main", "booking-a", 4), null);
});
