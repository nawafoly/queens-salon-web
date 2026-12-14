-- ARC-113: atomic availability revision.
-- First authority source: operational overtime revocation.

CREATE TABLE booking_availability_revisions (
  salon_id TEXT NOT NULL PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 0
    CHECK (
      typeof(revision) = 'integer'
      AND revision BETWEEN 0 AND 9007199254740991
    )
);

CREATE TABLE booking_availability_cas_guard (
  id TEXT NOT NULL PRIMARY KEY CHECK (0)
);

CREATE TRIGGER trg_overtime_revocation_availability_revision
AFTER INSERT ON employee_overtime_booking_revocations
BEGIN
  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  ) VALUES (
    NEW.salon_id,
    1
  )
  ON CONFLICT(salon_id)
  DO UPDATE SET
    revision = booking_availability_revisions.revision + 1;
END;

CREATE TRIGGER trg_booking_availability_revision_no_delete
BEFORE DELETE ON booking_availability_revisions
BEGIN
  SELECT RAISE(ABORT, 'booking_availability_revision_is_immutable');
END;

CREATE TRIGGER trg_booking_availability_revision_monotonic
BEFORE UPDATE ON booking_availability_revisions
WHEN
  NEW.salon_id IS NOT OLD.salon_id
  OR NEW.revision <> OLD.revision + 1
BEGIN
  SELECT RAISE(ABORT, 'invalid_booking_availability_revision');
END;