-- ARC-113: operational booking revocation.
-- Financial overtime records remain unchanged.

CREATE TABLE employee_overtime_booking_revocations (
  salon_id TEXT NOT NULL,
  overtime_record_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  date_key TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 1000),
  revoked_by_uid TEXT NOT NULL CHECK (length(trim(revoked_by_uid)) > 0),
  revoked_at TEXT NOT NULL,
  PRIMARY KEY (salon_id, overtime_record_id),
  FOREIGN KEY (overtime_record_id)
    REFERENCES employee_overtime_records(id)
);

CREATE INDEX idx_overtime_booking_revocation_request
ON employee_overtime_booking_revocations(salon_id, request_id);

CREATE TRIGGER trg_overtime_booking_revocation_scope
BEFORE INSERT ON employee_overtime_booking_revocations
WHEN NOT EXISTS (
  SELECT 1
    FROM employee_overtime_records overtime
    JOIN employee_requests request
      ON request.salon_id = overtime.salon_id
     AND request.id = overtime.request_id
     AND request.employee_id = overtime.employee_id
   WHERE overtime.id = NEW.overtime_record_id
     AND overtime.salon_id = NEW.salon_id
     AND overtime.request_id = NEW.request_id
     AND overtime.employee_id = NEW.employee_id
     AND overtime.date_key = NEW.date_key
     AND request.request_type = 'overtime'
     AND request.status = 'completed'
     AND request.execution_status = 'completed'
     AND request.source_reference_type = 'overtime'
     AND request.source_reference_id = overtime.id
)
BEGIN
  SELECT RAISE(ABORT, 'invalid_overtime_booking_revocation_scope');
END;

CREATE TRIGGER trg_overtime_booking_revocation_no_update
BEFORE UPDATE ON employee_overtime_booking_revocations
BEGIN
  SELECT RAISE(ABORT, 'overtime_booking_revocation_is_immutable');
END;

CREATE TRIGGER trg_overtime_booking_revocation_no_delete
BEFORE DELETE ON employee_overtime_booking_revocations
BEGIN
  SELECT RAISE(ABORT, 'overtime_booking_revocation_is_immutable');
END;
