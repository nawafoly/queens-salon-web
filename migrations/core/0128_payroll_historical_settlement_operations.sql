-- Durable identity for historical payroll settlement operations.
-- Historical records without operation evidence are not backfilled.
CREATE TABLE payroll_historical_settlement_operations (
  salon_id TEXT NOT NULL CHECK(length(trim(salon_id)) > 0),
  operation_id TEXT NOT NULL CHECK(length(operation_id) BETWEEN 1 AND 128 AND operation_id NOT GLOB '*[^A-Za-z0-9._:-]*'),
  operation_kind TEXT NOT NULL CHECK(operation_kind IN ('record','void')),
  settlement_id TEXT NOT NULL CHECK(length(trim(settlement_id)) > 0),
  actor_uid TEXT NOT NULL CHECK(length(trim(actor_uid)) > 0),
  request_fingerprint TEXT NOT NULL CHECK(length(request_fingerprint) = 64 AND request_fingerprint NOT GLOB '*[^0-9a-f]*'),
  created_at TEXT NOT NULL CHECK(length(trim(created_at)) > 0),
  PRIMARY KEY (salon_id, operation_id),
  UNIQUE (salon_id, settlement_id, operation_kind)
) WITHOUT ROWID;

CREATE TRIGGER trg_payroll_settlement_operation_insert_guard
BEFORE INSERT ON payroll_historical_settlement_operations
WHEN NOT EXISTS (
  SELECT 1 FROM payroll_historical_settlements s
  WHERE s.salon_id = NEW.salon_id AND s.id = NEW.settlement_id
  AND ((NEW.operation_kind = 'record' AND s.status = 'recorded'
    AND s.operation_id = NEW.operation_id AND s.recorded_by_uid = NEW.actor_uid)
    OR (NEW.operation_kind = 'void' AND s.status = 'void'
    AND s.voided_by_uid = NEW.actor_uid AND s.operation_id <> NEW.operation_id))
)
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_evidence_mismatch');
END;

CREATE TRIGGER trg_payroll_settlement_operation_update_guard
BEFORE UPDATE ON payroll_historical_settlement_operations
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_immutable');
END;

CREATE TRIGGER trg_payroll_settlement_operation_delete_guard
BEFORE DELETE ON payroll_historical_settlement_operations
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_immutable');
END;

CREATE TRIGGER trg_payroll_settlement_operation_no_replace
BEFORE INSERT ON payroll_historical_settlement_operations
WHEN EXISTS (
  SELECT 1 FROM payroll_historical_settlement_operations o
  WHERE o.salon_id = NEW.salon_id
    AND (o.operation_id = NEW.operation_id
      OR (o.settlement_id = NEW.settlement_id AND o.operation_kind = NEW.operation_kind))
)
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_immutable');
END;

CREATE TRIGGER trg_payroll_settlement_void_legacy_key_guard
BEFORE INSERT ON payroll_historical_settlement_operations
WHEN NEW.operation_kind = 'void' AND EXISTS (
  SELECT 1 FROM payroll_historical_settlements s
  WHERE s.salon_id = NEW.salon_id AND s.operation_id = NEW.operation_id
)
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_evidence_mismatch');
END;

CREATE TRIGGER trg_payroll_historical_settlement_protected_update
BEFORE UPDATE ON payroll_historical_settlements
WHEN NOT (
    OLD.status = 'recorded' AND NEW.status = 'void'
    AND NEW.voided_at IS NOT NULL AND length(trim(NEW.voided_at)) > 0
    AND NEW.voided_by_uid IS NOT NULL AND length(trim(NEW.voided_by_uid)) > 0
    AND NEW.void_reason IS NOT NULL AND length(trim(NEW.void_reason)) > 0
    AND NEW.updated_at IS NEW.voided_at
    AND NEW.rowid IS OLD.rowid
    AND NEW.id IS OLD.id
    AND NEW.salon_id IS OLD.salon_id
    AND NEW.employee_id IS OLD.employee_id
    AND NEW.source_payroll_month IS OLD.source_payroll_month
    AND NEW.source_payroll_entry_id IS OLD.source_payroll_entry_id
    AND NEW.source_snapshot_id IS OLD.source_snapshot_id
    AND NEW.direction IS OLD.direction
    AND NEW.amount_halalas IS OLD.amount_halalas
    AND NEW.settlement_method IS OLD.settlement_method
    AND NEW.settlement_date IS OLD.settlement_date
    AND NEW.reference IS OLD.reference
    AND NEW.reason IS OLD.reason
    AND NEW.note IS OLD.note
    AND NEW.operation_id IS OLD.operation_id
    AND NEW.recorded_by_uid IS OLD.recorded_by_uid
    AND NEW.recorded_by_name IS OLD.recorded_by_name
    AND NEW.created_at IS OLD.created_at
)
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_immutable');
END;

CREATE TRIGGER trg_payroll_historical_settlement_protected_delete
BEFORE DELETE ON payroll_historical_settlements
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_immutable');
END;

CREATE TRIGGER trg_payroll_historical_settlement_protected_replace
BEFORE INSERT ON payroll_historical_settlements
WHEN EXISTS (
  SELECT 1 FROM payroll_historical_settlements s
  WHERE (s.rowid = NEW.rowid
     OR s.id = NEW.id
     OR (s.salon_id = NEW.salon_id AND s.operation_id = NEW.operation_id))
)
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_immutable');
END;

CREATE TABLE payroll_historical_settlement_evidence_requirements (
  salon_id TEXT NOT NULL,
  settlement_id TEXT NOT NULL,
  operation_kind TEXT NOT NULL CHECK(operation_kind IN ('record','void')),
  PRIMARY KEY (salon_id, settlement_id, operation_kind),
  FOREIGN KEY (salon_id, settlement_id, operation_kind)
    REFERENCES payroll_historical_settlement_operations (salon_id, settlement_id, operation_kind)
    DEFERRABLE INITIALLY DEFERRED
) WITHOUT ROWID;

CREATE TRIGGER trg_payroll_settlement_requirement_after_record
AFTER INSERT ON payroll_historical_settlements
BEGIN
  INSERT INTO payroll_historical_settlement_evidence_requirements
    (salon_id, settlement_id, operation_kind)
  VALUES (NEW.salon_id, NEW.id, 'record');
END;

CREATE TRIGGER trg_payroll_settlement_requirement_after_void
AFTER UPDATE OF status ON payroll_historical_settlements
WHEN OLD.status = 'recorded' AND NEW.status = 'void'
BEGIN
  INSERT INTO payroll_historical_settlement_evidence_requirements
    (salon_id, settlement_id, operation_kind)
  VALUES (NEW.salon_id, NEW.id, 'void');
END;

CREATE TRIGGER trg_payroll_settlement_requirement_no_update
BEFORE UPDATE ON payroll_historical_settlement_evidence_requirements
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_immutable');
END;

CREATE TRIGGER trg_payroll_settlement_requirement_no_delete
BEFORE DELETE ON payroll_historical_settlement_evidence_requirements
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_immutable');
END;

CREATE TRIGGER trg_payroll_settlement_requirement_no_replace
BEFORE INSERT ON payroll_historical_settlement_evidence_requirements
WHEN EXISTS (
  SELECT 1 FROM payroll_historical_settlement_evidence_requirements r
  WHERE r.salon_id = NEW.salon_id
    AND r.settlement_id = NEW.settlement_id
    AND r.operation_kind = NEW.operation_kind
)
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_immutable');
END;

CREATE TRIGGER trg_payroll_settlement_operation_requires_obligation
BEFORE INSERT ON payroll_historical_settlement_operations
WHEN NOT EXISTS (
  SELECT 1 FROM payroll_historical_settlement_evidence_requirements r
  WHERE r.salon_id = NEW.salon_id
    AND r.settlement_id = NEW.settlement_id
    AND r.operation_kind = NEW.operation_kind
)
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_evidence_mismatch');
END;

-- Immutable inventory of settlements existing before migration 0128.
-- This inventory does not constitute financial operation evidence.
CREATE TABLE payroll_historical_settlement_legacy_baseline (
  salon_id TEXT NOT NULL,
  settlement_id TEXT NOT NULL,
  initial_status TEXT NOT NULL CHECK(initial_status IN ('recorded','void')),
  PRIMARY KEY (salon_id, settlement_id)
) WITHOUT ROWID;

INSERT INTO payroll_historical_settlement_legacy_baseline
  (salon_id, settlement_id, initial_status)
SELECT salon_id, id, status FROM payroll_historical_settlements;

CREATE TRIGGER trg_payroll_settlement_legacy_baseline_no_insert
BEFORE INSERT ON payroll_historical_settlement_legacy_baseline
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_immutable');
END;

CREATE TRIGGER trg_payroll_settlement_legacy_baseline_no_update
BEFORE UPDATE ON payroll_historical_settlement_legacy_baseline
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_immutable');
END;

CREATE TRIGGER trg_payroll_settlement_legacy_baseline_no_delete
BEFORE DELETE ON payroll_historical_settlement_legacy_baseline
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_immutable');
END;

CREATE TRIGGER trg_payroll_settlement_requirement_no_retroactive
BEFORE INSERT ON payroll_historical_settlement_evidence_requirements
WHEN EXISTS (
  SELECT 1 FROM payroll_historical_settlement_legacy_baseline b
  WHERE b.salon_id = NEW.salon_id
    AND b.settlement_id = NEW.settlement_id
    AND (NEW.operation_kind = 'record' OR b.initial_status = 'void')
)
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_evidence_mismatch');
END;

CREATE TRIGGER trg_payroll_settlement_requirement_matching_source
BEFORE INSERT ON payroll_historical_settlement_evidence_requirements
WHEN NOT EXISTS (
  SELECT 1 FROM payroll_historical_settlements s
  WHERE s.salon_id = NEW.salon_id
    AND s.id = NEW.settlement_id
    AND ((NEW.operation_kind = 'record' AND s.status = 'recorded')
      OR (NEW.operation_kind = 'void' AND s.status = 'void'))
)
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_evidence_mismatch');
END;

-- Preserve completed HTTP execution evidence for historical settlements.
CREATE TRIGGER trg_payroll_settlement_completed_ledger_no_update
BEFORE UPDATE ON core_idempotency_operations
WHEN OLD.state = 'completed' AND EXISTS (
  SELECT 1 FROM payroll_historical_settlement_operations o
  WHERE o.salon_id = OLD.salon_id AND o.operation_id = OLD.operation_id
) AND (
  NEW.rowid IS NOT OLD.rowid
  OR NEW.salon_id IS NOT OLD.salon_id
  OR NEW.operation_id IS NOT OLD.operation_id
  OR NEW.request_fingerprint IS NOT OLD.request_fingerprint
  OR NEW.execution_token IS NOT OLD.execution_token
  OR NEW.state IS NOT OLD.state
  OR NEW.response_status IS NOT OLD.response_status
  OR NEW.response_body IS NOT OLD.response_body
  OR NEW.first_request_id IS NOT OLD.first_request_id
  OR NEW.created_at IS NOT OLD.created_at
  OR NEW.completed_at IS NOT OLD.completed_at
)
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_immutable');
END;

CREATE TRIGGER trg_payroll_settlement_completed_ledger_no_delete
BEFORE DELETE ON core_idempotency_operations
WHEN OLD.state = 'completed' AND EXISTS (
  SELECT 1 FROM payroll_historical_settlement_operations o
  WHERE o.salon_id = OLD.salon_id AND o.operation_id = OLD.operation_id
)
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_immutable');
END;

CREATE TRIGGER trg_payroll_settlement_completed_ledger_no_replace
BEFORE INSERT ON core_idempotency_operations
WHEN EXISTS (
  SELECT 1 FROM core_idempotency_operations l
  JOIN payroll_historical_settlement_operations o
    ON o.salon_id = l.salon_id AND o.operation_id = l.operation_id
  WHERE l.state = 'completed'
    AND (l.rowid = NEW.rowid OR (l.salon_id = NEW.salon_id AND l.operation_id = NEW.operation_id))
)
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_immutable');
END;

-- Prevent UPDATE OR REPLACE from displacing completed settlement evidence.
CREATE TRIGGER trg_payroll_settlement_completed_ledger_no_update_collision
BEFORE UPDATE ON core_idempotency_operations
WHEN EXISTS (
  SELECT 1 FROM core_idempotency_operations l
  JOIN payroll_historical_settlement_operations o
    ON o.salon_id = l.salon_id AND o.operation_id = l.operation_id
  WHERE l.state = 'completed'
    AND l.rowid <> OLD.rowid
    AND (l.rowid = NEW.rowid
      OR (l.salon_id = NEW.salon_id AND l.operation_id = NEW.operation_id))
)
BEGIN
  SELECT RAISE(ABORT, 'payroll_settlement_operation_immutable');
END;
