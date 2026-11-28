-- Current per-booking projection generation. Domain triggers enqueue in the source transaction.
CREATE TABLE booking_reconciliation_jobs (
  salon_id TEXT NOT NULL,
  booking_id TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (generation > 0),
  source_kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'completed', 'needs_attention')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 8),
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  lease_until INTEGER,
  last_error TEXT,
  PRIMARY KEY (salon_id, booking_id)
);
CREATE INDEX booking_reconciliation_due ON booking_reconciliation_jobs
  (salon_id, state, next_attempt_at, lease_until);

CREATE TABLE booking_reconciliation_attempts (
  salon_id TEXT NOT NULL,
  booking_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  attempt INTEGER NOT NULL,
  source_kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  outcome TEXT NOT NULL CHECK (outcome IN ('claimed', 'completed', 'retry', 'needs_attention', 'superseded', 'interrupted')),
  PRIMARY KEY (salon_id, booking_id, generation, attempt)
);

CREATE VIEW booking_reconciliation_enqueue AS
  SELECT salon_id, booking_id, source_kind, source_id FROM booking_reconciliation_jobs WHERE 0;

CREATE TRIGGER trg_booking_reconciliation_enqueue
INSTEAD OF INSERT ON booking_reconciliation_enqueue
WHEN NEW.booking_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM bookings WHERE salon_id = NEW.salon_id AND id = NEW.booking_id
)
BEGIN
  UPDATE booking_reconciliation_attempts
  SET outcome = 'superseded', finished_at = unixepoch()
  WHERE salon_id = NEW.salon_id AND booking_id = NEW.booking_id AND outcome = 'claimed';
  INSERT INTO booking_reconciliation_jobs
    (salon_id, booking_id, generation, source_kind, source_id, state)
  VALUES (NEW.salon_id, NEW.booking_id, 1, NEW.source_kind, NEW.source_id, 'pending')
  ON CONFLICT (salon_id, booking_id) DO UPDATE SET
    generation = generation + 1, source_kind = excluded.source_kind,
    source_id = excluded.source_id, state = 'pending', attempts = 0,
    next_attempt_at = 0, lease_token = NULL, lease_until = NULL, last_error = NULL;
END;

CREATE TRIGGER trg_booking_reconciliation_bookings_update
AFTER UPDATE OF lifecycle_revision ON bookings
WHEN OLD.lifecycle_revision IS NOT NEW.lifecycle_revision
  AND (OLD.status IS NOT NEW.status OR OLD.booking_date IS NOT NEW.booking_date
       OR OLD.deleted_at IS NOT NEW.deleted_at OR OLD.total_halalas IS NOT NEW.total_halalas)
BEGIN
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  VALUES (NEW.salon_id, NEW.id,
    CASE
      WHEN NEW.deleted_at IS NOT NULL THEN 'booking_soft_delete'
      WHEN OLD.status IS NOT NEW.status AND LOWER(NEW.status) IN ('cancelled', 'canceled', 'rejected')
        THEN 'booking_cancellation'
      ELSE 'booking'
    END, NEW.id);
END;

CREATE TRIGGER trg_booking_reconciliation_booking_items_update
AFTER UPDATE OF service_id, final_total_halalas, total_halalas ON booking_items
WHEN OLD.service_id IS NOT NEW.service_id
  OR OLD.final_total_halalas IS NOT NEW.final_total_halalas
  OR OLD.total_halalas IS NOT NEW.total_halalas
BEGIN
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  VALUES (NEW.salon_id, NEW.booking_id, 'booking_item', NEW.id);
END;

CREATE TRIGGER trg_booking_reconciliation_payments_insert
AFTER INSERT ON payments
BEGIN
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  VALUES (NEW.salon_id, NEW.booking_id, 'payment', NEW.id);
END;

CREATE TRIGGER trg_booking_reconciliation_payments_update
AFTER UPDATE OF salon_id, booking_id, amount_halalas, status, paid_at ON payments
WHEN OLD.salon_id IS NOT NEW.salon_id
  OR OLD.booking_id IS NOT NEW.booking_id
  OR OLD.amount_halalas IS NOT NEW.amount_halalas
  OR OLD.status IS NOT NEW.status
  OR OLD.paid_at IS NOT NEW.paid_at
BEGIN
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  VALUES (NEW.salon_id, NEW.booking_id, 'payment', NEW.id);
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  SELECT OLD.salon_id, OLD.booking_id, 'payment', OLD.id
  WHERE OLD.salon_id IS NOT NEW.salon_id OR OLD.booking_id IS NOT NEW.booking_id;
END;

CREATE TRIGGER trg_booking_reconciliation_payments_delete
AFTER DELETE ON payments
BEGIN
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  VALUES (OLD.salon_id, OLD.booking_id, 'payment', OLD.id);
END;

CREATE TRIGGER trg_booking_reconciliation_refunds_insert
AFTER INSERT ON refunds
BEGIN
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  VALUES (NEW.salon_id, NEW.booking_id, 'refund', NEW.id);
END;

CREATE TRIGGER trg_booking_reconciliation_refunds_update
AFTER UPDATE OF salon_id, booking_id, amount_halalas, status, refunded_at ON refunds
WHEN OLD.salon_id IS NOT NEW.salon_id
  OR OLD.booking_id IS NOT NEW.booking_id
  OR OLD.amount_halalas IS NOT NEW.amount_halalas
  OR OLD.status IS NOT NEW.status
  OR OLD.refunded_at IS NOT NEW.refunded_at
BEGIN
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  VALUES (NEW.salon_id, NEW.booking_id, 'refund', NEW.id);
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  SELECT OLD.salon_id, OLD.booking_id, 'refund', OLD.id
  WHERE OLD.salon_id IS NOT NEW.salon_id OR OLD.booking_id IS NOT NEW.booking_id;
END;

CREATE TRIGGER trg_booking_reconciliation_refunds_delete
AFTER DELETE ON refunds
BEGIN
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  VALUES (OLD.salon_id, OLD.booking_id, 'refund', OLD.id);
END;

CREATE TRIGGER trg_booking_reconciliation_invoices_insert
AFTER INSERT ON invoices
BEGIN
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  VALUES (NEW.salon_id, NEW.booking_id, 'invoice', NEW.id);
END;

CREATE TRIGGER trg_booking_reconciliation_invoices_update
AFTER UPDATE OF salon_id, booking_id, total_halalas, paid_halalas, status ON invoices
WHEN OLD.salon_id IS NOT NEW.salon_id
  OR OLD.booking_id IS NOT NEW.booking_id
  OR OLD.total_halalas IS NOT NEW.total_halalas
  OR OLD.paid_halalas IS NOT NEW.paid_halalas
  OR OLD.status IS NOT NEW.status
BEGIN
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  VALUES (NEW.salon_id, NEW.booking_id, 'invoice', NEW.id);
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  SELECT OLD.salon_id, OLD.booking_id, 'invoice', OLD.id
  WHERE OLD.salon_id IS NOT NEW.salon_id OR OLD.booking_id IS NOT NEW.booking_id;
END;

CREATE TRIGGER trg_booking_reconciliation_invoices_delete
AFTER DELETE ON invoices
BEGIN
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  VALUES (OLD.salon_id, OLD.booking_id, 'invoice', OLD.id);
END;
