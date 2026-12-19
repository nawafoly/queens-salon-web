-- Opt-in for malikat-staging-core only. Not part of production migrations.
CREATE TABLE IF NOT EXISTS moyasar_qa_invoices (
  salon_id TEXT NOT NULL CHECK(salon_id = 'staging'),
  booking_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  amount_halalas INTEGER NOT NULL CHECK(amount_halalas >= 100),
  reference TEXT NOT NULL UNIQUE,
  remote_id TEXT UNIQUE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (salon_id, booking_id),
  UNIQUE (salon_id, invoice_id)
);

-- Historical test observations only. Never use these rows to authorize bookings.
CREATE TABLE IF NOT EXISTS moyasar_qa_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  remote_id TEXT NOT NULL,
  payment_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(event_type IN ('payment_paid','payment_captured')),
  state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','verified_test','review')),
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_after INTEGER NOT NULL DEFAULT 0,
  received_at INTEGER NOT NULL,
  checked_at INTEGER
);
CREATE INDEX IF NOT EXISTS moyasar_qa_due ON moyasar_qa_events(state,retry_after);
CREATE UNIQUE INDEX IF NOT EXISTS moyasar_qa_verified_once
  ON moyasar_qa_events(remote_id) WHERE state='verified_test';
