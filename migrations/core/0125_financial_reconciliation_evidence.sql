-- Journal each newly enqueued obligation in its domain transaction. Existing jobs
-- remain runnable, but no historical operation bindings are inferred.
CREATE TABLE booking_reconciliation_generations (
  salon_id TEXT NOT NULL,
  booking_id TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (generation > 0),
  source_kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  lifecycle_revision INTEGER NOT NULL,
  enqueued_at INTEGER NOT NULL DEFAULT (unixepoch()),
  covers_from INTEGER NOT NULL CHECK (covers_from BETWEEN 1 AND generation),
  employee_targets INTEGER NOT NULL CHECK (employee_targets IN (0, 1)),
  cashback INTEGER NOT NULL CHECK (cashback IN (0, 1)),
  state TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  lease_until INTEGER,
  last_error TEXT,
  PRIMARY KEY (salon_id, booking_id, generation)
);

CREATE TRIGGER trg_reconciliation_generation_identity_immutable
BEFORE UPDATE OF salon_id, booking_id, generation, source_kind, source_id,
  lifecycle_revision, enqueued_at, covers_from, employee_targets, cashback ON booking_reconciliation_generations
BEGIN
  SELECT RAISE(ABORT, 'core_reconciliation:generation_identity_immutable');
END;

-- The seal is emitted only by the atomic job/attempt completion. Historical
-- reads still verify the referenced attempt, even after the job is superseded.
CREATE TABLE booking_reconciliation_completions (
  salon_id TEXT NOT NULL,
  booking_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  attempt INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  PRIMARY KEY (salon_id, booking_id, generation)
);

CREATE TRIGGER trg_reconciliation_completion_immutable
BEFORE UPDATE ON booking_reconciliation_completions
BEGIN
  SELECT RAISE(ABORT, 'core_reconciliation:completion_immutable');
END;

CREATE VIEW verified_booking_reconciliation_generations AS
SELECT g.salon_id, g.booking_id, g.generation, g.covers_from, a.attempt
FROM booking_reconciliation_generations g
JOIN booking_reconciliation_completions c USING (salon_id, booking_id, generation)
JOIN booking_reconciliation_attempts a
  ON a.salon_id = c.salon_id AND a.booking_id = c.booking_id
 AND a.generation = c.generation AND a.attempt = c.attempt
 AND a.source_kind = g.source_kind AND a.source_id = g.source_id
LEFT JOIN booking_reconciliation_jobs j ON j.salon_id = g.salon_id AND j.booking_id = g.booking_id
WHERE g.state = 'completed' AND g.attempts = c.attempt AND c.attempt BETWEEN 1 AND 8
  AND g.lease_token IS NULL AND g.lease_until IS NULL AND g.last_error IS NULL
  AND a.outcome = 'completed' AND a.finished_at = c.finished_at
  AND a.started_at > 0 AND a.finished_at >= a.started_at
  AND ((j.generation > g.generation AND EXISTS (
    SELECT 1 FROM booking_reconciliation_generations later
    WHERE later.salon_id = j.salon_id AND later.booking_id = j.booking_id
      AND later.generation = j.generation AND later.source_kind = j.source_kind AND later.source_id = j.source_id
  )) OR (
    j.generation = g.generation AND j.state = 'completed' AND j.attempts = c.attempt
    AND j.source_kind = g.source_kind AND j.source_id = g.source_id
    AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.last_error IS NULL
  ));

CREATE VIEW booking_reconciliation_generation_heads AS
SELECT g.* FROM booking_reconciliation_generations g
WHERE g.generation = (
  SELECT MAX(h.generation) FROM booking_reconciliation_generations h
  WHERE h.salon_id = g.salon_id AND h.booking_id = g.booking_id
);

DROP TRIGGER trg_booking_reconciliation_enqueue;
CREATE TRIGGER trg_booking_reconciliation_enqueue
INSTEAD OF INSERT ON booking_reconciliation_enqueue
WHEN NEW.booking_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM bookings WHERE salon_id = NEW.salon_id AND id = NEW.booking_id
)
BEGIN
  INSERT INTO booking_reconciliation_generations
    (salon_id, booking_id, generation, source_kind, source_id, lifecycle_revision,
     covers_from, employee_targets, cashback)
  SELECT b.salon_id, b.id, MAX(COALESCE(j.generation, 0), COALESCE(g.generation, 0)) + 1,
    NEW.source_kind, NEW.source_id, b.lifecycle_revision,
    CASE WHEN g.generation IS NOT NULL AND v.generation IS NULL
      AND NEW.source_kind <> 'booking_soft_delete'
      AND (NEW.source_kind <> 'booking_cancellation' OR g.cashback = 0)
      THEN g.covers_from
      ELSE MAX(COALESCE(j.generation, 0), COALESCE(g.generation, 0)) + 1 END,
    NEW.source_kind <> 'booking_soft_delete',
    CASE WHEN NEW.source_kind IN ('booking_soft_delete', 'booking_cancellation') THEN 0
      ELSE NEW.source_kind NOT IN ('booking_target', 'invoice')
        OR (v.generation IS NULL AND COALESCE(g.cashback, j.state = 'pending' AND j.source_kind NOT IN ('booking_soft_delete', 'booking_cancellation'), 0))
    END
  FROM bookings b
  LEFT JOIN booking_reconciliation_jobs j ON j.salon_id = b.salon_id AND j.booking_id = b.id
  LEFT JOIN booking_reconciliation_generation_heads g ON g.salon_id = b.salon_id AND g.booking_id = b.id
  LEFT JOIN verified_booking_reconciliation_generations v ON v.salon_id = g.salon_id AND v.booking_id = g.booking_id AND v.generation = g.generation
  WHERE b.salon_id = NEW.salon_id AND b.id = NEW.booking_id;

  UPDATE booking_reconciliation_attempts
  SET outcome = 'superseded', finished_at = unixepoch()
  WHERE salon_id = NEW.salon_id AND booking_id = NEW.booking_id AND outcome = 'claimed';

  INSERT INTO booking_reconciliation_jobs
    (salon_id, booking_id, generation, source_kind, source_id, state)
  SELECT salon_id, booking_id, generation, source_kind, source_id, 'pending'
  FROM booking_reconciliation_generation_heads WHERE salon_id = NEW.salon_id AND booking_id = NEW.booking_id
  ON CONFLICT (salon_id, booking_id) DO UPDATE SET
    generation = excluded.generation, source_kind = excluded.source_kind,
    source_id = excluded.source_id, state = 'pending', attempts = 0,
    next_attempt_at = 0, lease_token = NULL, lease_until = NULL, last_error = NULL;
END;

CREATE TRIGGER trg_reconciliation_generation_progress
AFTER UPDATE ON booking_reconciliation_jobs
BEGIN
  UPDATE booking_reconciliation_generations
  SET state = NEW.state, attempts = NEW.attempts, next_attempt_at = NEW.next_attempt_at,
    lease_token = NEW.lease_token, lease_until = NEW.lease_until, last_error = NEW.last_error
  WHERE salon_id = NEW.salon_id AND booking_id = NEW.booking_id AND generation = NEW.generation
    AND source_kind = NEW.source_kind AND source_id = NEW.source_id;
END;

CREATE TRIGGER trg_reconciliation_seal_completion
AFTER UPDATE OF outcome ON booking_reconciliation_attempts
WHEN OLD.outcome = 'claimed' AND NEW.outcome = 'completed'
BEGIN
  INSERT INTO booking_reconciliation_completions
    (salon_id, booking_id, generation, attempt, finished_at)
  SELECT NEW.salon_id, NEW.booking_id, NEW.generation, NEW.attempt, NEW.finished_at
  FROM booking_reconciliation_generations g
  JOIN booking_reconciliation_jobs j USING (salon_id, booking_id, generation, source_kind, source_id)
  WHERE g.salon_id = NEW.salon_id AND g.booking_id = NEW.booking_id AND g.generation = NEW.generation
    AND g.source_kind = NEW.source_kind AND g.source_id = NEW.source_id AND g.state = 'completed'
    AND j.attempts = NEW.attempt AND j.state = 'completed';
END;

CREATE TABLE financial_operation_reconciliation (
  salon_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  execution_token TEXT NOT NULL,
  entity_kind TEXT NOT NULL CHECK (entity_kind IN ('payment', 'refund')),
  entity_id TEXT NOT NULL,
  booking_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  PRIMARY KEY (salon_id, operation_id),
  UNIQUE (salon_id, entity_kind, entity_id),
  FOREIGN KEY (salon_id, operation_id) REFERENCES core_idempotency_operations (salon_id, operation_id),
  FOREIGN KEY (salon_id, booking_id, generation)
    REFERENCES booking_reconciliation_generations (salon_id, booking_id, generation)
);

CREATE TRIGGER trg_financial_reconciliation_binding_immutable
BEFORE UPDATE ON financial_operation_reconciliation
BEGIN
  SELECT RAISE(ABORT, 'core_reconciliation:operation_binding_immutable');
END;

CREATE TRIGGER trg_bound_financial_commit_immutable
BEFORE UPDATE OF request_fingerprint, state, response_status, response_body, completed_at
ON core_idempotency_operations
WHEN OLD.state = 'completed' AND EXISTS (
  SELECT 1 FROM financial_operation_reconciliation f
  WHERE f.salon_id = OLD.salon_id AND f.operation_id = OLD.operation_id
) AND (
  OLD.request_fingerprint IS NOT NEW.request_fingerprint OR OLD.state IS NOT NEW.state
  OR OLD.response_status IS NOT NEW.response_status OR OLD.response_body IS NOT NEW.response_body
  OR OLD.completed_at IS NOT NEW.completed_at
)
BEGIN
  SELECT RAISE(ABORT, 'core_reconciliation:financial_commit_immutable');
END;

DROP TRIGGER trg_booking_reconciliation_payments_insert;
CREATE TRIGGER trg_booking_reconciliation_payments_insert
AFTER INSERT ON payments
WHEN LOWER(TRIM(NEW.status)) IN ('paid', 'completed', 'succeeded')
BEGIN
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  VALUES (NEW.salon_id, NEW.booking_id, 'payment_create', NEW.id);
END;

DROP TRIGGER trg_booking_reconciliation_refunds_insert;
CREATE TRIGGER trg_booking_reconciliation_refunds_insert
AFTER INSERT ON refunds
WHEN LOWER(TRIM(NEW.status)) = 'completed'
BEGIN
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  VALUES (NEW.salon_id, NEW.booking_id, 'refund_create', NEW.id);
END;

DROP TRIGGER trg_booking_reconciliation_bookings_update;
CREATE TRIGGER trg_booking_reconciliation_bookings_update
AFTER UPDATE OF status, booking_date, start_time, staff_id, client_id, deleted_at,
  total_halalas, discount_halalas, package_sessions_used ON bookings
WHEN OLD.status IS NOT NEW.status OR OLD.booking_date IS NOT NEW.booking_date
  OR OLD.start_time IS NOT NEW.start_time OR OLD.staff_id IS NOT NEW.staff_id
  OR OLD.client_id IS NOT NEW.client_id OR OLD.deleted_at IS NOT NEW.deleted_at
  OR OLD.total_halalas IS NOT NEW.total_halalas OR OLD.discount_halalas IS NOT NEW.discount_halalas
  OR OLD.package_sessions_used IS NOT NEW.package_sessions_used
BEGIN
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  VALUES (NEW.salon_id, NEW.id,
    CASE
      WHEN NEW.deleted_at IS NOT NULL THEN 'booking_soft_delete'
      WHEN OLD.status IS NOT NEW.status AND LOWER(NEW.status) IN ('cancelled', 'canceled', 'rejected')
        THEN 'booking_cancellation'
      WHEN OLD.status IS NOT NEW.status OR OLD.total_halalas IS NOT NEW.total_halalas
        OR OLD.package_sessions_used IS NOT NEW.package_sessions_used OR OLD.client_id IS NOT NEW.client_id
        THEN 'booking'
      ELSE 'booking_target'
    END, NEW.id);
END;

DROP TRIGGER trg_booking_reconciliation_booking_items_update;
CREATE TRIGGER trg_booking_reconciliation_booking_items_update
AFTER UPDATE OF service_id, final_total_halalas, total_halalas, staff_id, booking_date,
  start_time, discount_halalas, client_package_id, package_reservation_id, package_covered ON booking_items
WHEN OLD.service_id IS NOT NEW.service_id OR OLD.final_total_halalas IS NOT NEW.final_total_halalas
  OR OLD.total_halalas IS NOT NEW.total_halalas OR OLD.staff_id IS NOT NEW.staff_id
  OR OLD.booking_date IS NOT NEW.booking_date OR OLD.start_time IS NOT NEW.start_time
  OR OLD.discount_halalas IS NOT NEW.discount_halalas OR OLD.client_package_id IS NOT NEW.client_package_id
  OR OLD.package_reservation_id IS NOT NEW.package_reservation_id OR OLD.package_covered IS NOT NEW.package_covered
BEGIN
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  VALUES (NEW.salon_id, NEW.booking_id,
    CASE WHEN OLD.service_id IS NOT NEW.service_id OR OLD.final_total_halalas IS NOT NEW.final_total_halalas
      OR OLD.total_halalas IS NOT NEW.total_halalas THEN 'booking_item' ELSE 'booking_target' END, NEW.id);
END;

CREATE TRIGGER trg_booking_reconciliation_booking_items_insert
AFTER INSERT ON booking_items
BEGIN
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  SELECT NEW.salon_id, NEW.booking_id, 'booking_item', NEW.id FROM bookings b
  WHERE b.salon_id = NEW.salon_id AND b.id = NEW.booking_id
    AND (LOWER(b.status) = 'completed' OR EXISTS (
      SELECT 1 FROM invoices i WHERE i.salon_id = b.salon_id AND i.booking_id = b.id AND i.paid_halalas > 0
    ));
END;

CREATE TRIGGER trg_booking_reconciliation_booking_items_delete
AFTER DELETE ON booking_items
BEGIN
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  SELECT OLD.salon_id, OLD.booking_id, 'booking_item', OLD.id FROM bookings b
  WHERE b.salon_id = OLD.salon_id AND b.id = OLD.booking_id
    AND (LOWER(b.status) = 'completed' OR EXISTS (
      SELECT 1 FROM invoices i WHERE i.salon_id = b.salon_id AND i.booking_id = b.id AND i.paid_halalas > 0
    ));
END;

DROP TRIGGER trg_booking_reconciliation_invoices_update;
CREATE TRIGGER trg_booking_reconciliation_invoices_update
AFTER UPDATE OF salon_id, booking_id, total_halalas, paid_halalas, discount_halalas ON invoices
WHEN OLD.salon_id IS NOT NEW.salon_id OR OLD.booking_id IS NOT NEW.booking_id
  OR OLD.total_halalas IS NOT NEW.total_halalas OR OLD.paid_halalas IS NOT NEW.paid_halalas
  OR OLD.discount_halalas IS NOT NEW.discount_halalas
BEGIN
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  VALUES (NEW.salon_id, NEW.booking_id, 'invoice', NEW.id);
  INSERT INTO booking_reconciliation_enqueue (salon_id, booking_id, source_kind, source_id)
  SELECT OLD.salon_id, OLD.booking_id, 'invoice', OLD.id
  WHERE OLD.salon_id IS NOT NEW.salon_id OR OLD.booking_id IS NOT NEW.booking_id;
END;

CREATE TABLE booking_lifecycle_reconciliation (
  salon_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  booking_id TEXT NOT NULL,
  generation_before INTEGER NOT NULL,
  generation INTEGER,
  recorded INTEGER NOT NULL DEFAULT 0 CHECK (recorded IN (0, 1)),
  PRIMARY KEY (salon_id, operation_id),
  FOREIGN KEY (salon_id, operation_id) REFERENCES core_idempotency_operations (salon_id, operation_id),
  FOREIGN KEY (salon_id, booking_id, generation)
    REFERENCES booking_reconciliation_generations (salon_id, booking_id, generation)
);

CREATE TRIGGER trg_booking_lifecycle_reconciliation_immutable
BEFORE UPDATE ON booking_lifecycle_reconciliation
WHEN OLD.recorded = 1 OR NEW.recorded <> 1
  OR OLD.salon_id IS NOT NEW.salon_id OR OLD.operation_id IS NOT NEW.operation_id
  OR OLD.booking_id IS NOT NEW.booking_id OR OLD.generation_before IS NOT NEW.generation_before
BEGIN
  SELECT RAISE(ABORT, 'core_reconciliation:lifecycle_binding_immutable');
END;

CREATE TRIGGER trg_bind_booking_lifecycle_reconciliation
AFTER INSERT ON booking_lifecycle_receipts
WHEN NEW.outcome = 'applied'
BEGIN
  UPDATE booking_lifecycle_reconciliation
  SET recorded = 1, generation = (
    SELECT g.generation FROM booking_reconciliation_generation_heads g
    WHERE g.salon_id = NEW.salon_id AND g.booking_id = NEW.booking_id
      AND g.generation > booking_lifecycle_reconciliation.generation_before
  )
  WHERE salon_id = NEW.salon_id AND operation_id = NEW.operation_id
    AND booking_id = NEW.booking_id AND recorded = 0;
END;
