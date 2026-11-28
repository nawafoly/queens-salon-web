-- A receipt is written in the same batch as the booking mutation and execution completion.
-- Existing ledger records have no receipt and are never backfilled.
CREATE TABLE booking_lifecycle_receipts (
  salon_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  booking_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('cancel', 'complete', 'reschedule', 'patch', 'delete', 'rollback')),
  lifecycle_revision INTEGER NOT NULL CHECK (lifecycle_revision >= 0),
  outcome TEXT NOT NULL CHECK (outcome IN ('applied', 'no_op')),
  actor_uid TEXT NOT NULL,
  user_id TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  execution_token TEXT NOT NULL,
  PRIMARY KEY (salon_id, operation_id),
  FOREIGN KEY (salon_id, operation_id)
    REFERENCES core_idempotency_operations (salon_id, operation_id)
);
