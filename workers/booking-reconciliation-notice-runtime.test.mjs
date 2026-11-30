import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

import {
  bookingReconciliationNotice,
} from "./core/repositories/booking-reconciliation.js";

function fixture(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());

  sqlite.exec(`
    CREATE TABLE booking_reconciliation_jobs (
      salon_id TEXT NOT NULL,
      booking_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      state TEXT NOT NULL,
      attempts INTEGER NOT NULL,
      last_error TEXT,
      PRIMARY KEY (salon_id, booking_id)
    );
  `);

  return {
    insert(tenant, booking, state, attempts, error = null) {
      sqlite.prepare(`
        INSERT INTO booking_reconciliation_jobs
        VALUES (?, ?, 1, ?, ?, ?)
      `).run(tenant, booking, state, attempts, error);
    },

    snapshot() {
      return sqlite.prepare(`
        SELECT * FROM booking_reconciliation_jobs
        ORDER BY salon_id, booking_id
      `).all();
    },

    db: {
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
    },
  };
}

test("unattempted durable reconciliation is not reported as complete", async t => {
  const f = fixture(t);

  f.insert("main", "booking-1", "pending", 0);

  const before = f.snapshot();

  assert.deepEqual(
    await bookingReconciliationNotice(
      f.db, "main", "booking-1"
    ),
    {
      status: "pending",
      generation: 1,
      attempts: 0,
      effect: null,
    }
  );

  assert.deepEqual(f.snapshot(), before);
});

test("completed reconciliation has no pending notice", async t => {
  const f = fixture(t);

  f.insert("main", "booking-1", "completed", 1);

  assert.equal(
    await bookingReconciliationNotice(f.db, "main", "booking-1"),
    null
  );
});

test("reconciliation exhaustion remains visible", async t => {
  const f = fixture(t);

  f.insert(
    "main",
    "booking-1",
    "needs_attention",
    8,
    "cashback"
  );

  const result = await bookingReconciliationNotice(
    f.db, "main", "booking-1"
  );

  assert.equal(result.status, "needs_attention");
  assert.equal(result.attempts, 8);
  assert.equal(result.effect, "cashback");
});

test("reconciliation notice cannot read another tenant or booking", async t => {
  const f = fixture(t);

  f.insert("other", "booking-1", "pending", 0);

  assert.equal(
    await bookingReconciliationNotice(f.db, "main", "booking-1"),
    null
  );

  assert.equal(
    await bookingReconciliationNotice(f.db, "other", "booking-2"),
    null
  );
});
