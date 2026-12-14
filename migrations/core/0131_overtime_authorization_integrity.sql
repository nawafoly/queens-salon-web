-- ARC-113: exact overtime authorization integrity.
-- Existing historical records are preserved without backfill.

CREATE TRIGGER trg_overtime_exact_window_insert
BEFORE INSERT ON employee_overtime_records
WHEN NOT EXISTS (
  SELECT 1
  FROM (
    SELECT
      CAST(substr(NEW.start_time,1,2) AS INTEGER)*60 +
        CAST(substr(NEW.start_time,4,2) AS INTEGER) AS rs,

      CAST(substr(NEW.end_time,1,2) AS INTEGER)*60 +
        CAST(substr(NEW.end_time,4,2) AS INTEGER) AS re,

      CAST(substr(NEW.approved_start_time,1,2) AS INTEGER)*60 +
        CAST(substr(NEW.approved_start_time,4,2) AS INTEGER) AS astart,

      CAST(substr(NEW.approved_end_time,1,2) AS INTEGER)*60 +
        CAST(substr(NEW.approved_end_time,4,2) AS INTEGER) AS aend
  ) AS bounds

  WHERE NEW.start_time GLOB '[0-2][0-9]:[0-5][0-9]'
    AND substr(NEW.start_time,1,2) <= '23'

    AND NEW.end_time GLOB '[0-2][0-9]:[0-5][0-9]'
    AND substr(NEW.end_time,1,2) <= '23'

    AND NEW.approved_start_time GLOB '[0-2][0-9]:[0-5][0-9]'
    AND substr(NEW.approved_start_time,1,2) <= '23'

    AND NEW.approved_end_time GLOB '[0-2][0-9]:[0-5][0-9]'
    AND substr(NEW.approved_end_time,1,2) <= '23'

    AND typeof(NEW.requested_minutes) = 'integer'
    AND typeof(NEW.approved_minutes) = 'integer'

    AND NEW.requested_minutes BETWEEN 15 AND 960
    AND NEW.approved_minutes BETWEEN 15 AND NEW.requested_minutes

    AND rs <> re

    AND NEW.requested_minutes =
      re - rs + CASE WHEN re < rs THEN 1440 ELSE 0 END

    AND (
      (
        re > rs
        AND astart >= rs
        AND aend <= re
        AND aend > astart
        AND aend - astart = NEW.approved_minutes
      )
      OR
      (
        re < rs
        AND astart = rs
        AND aend = re
        AND NEW.approved_minutes = NEW.requested_minutes
      )
    )
)
BEGIN
  SELECT RAISE(ABORT, 'invalid_overtime_authorized_window');
END;

CREATE TRIGGER trg_overtime_authorization_immutable
BEFORE UPDATE OF
  id,
  salon_id,
  request_id,
  employee_id,
  date_key,
  start_time,
  end_time,
  requested_minutes,
  approved_minutes,
  approved_start_time,
  approved_end_time
ON employee_overtime_records
WHEN
  NEW.id IS NOT OLD.id
  OR NEW.salon_id IS NOT OLD.salon_id
  OR NEW.request_id IS NOT OLD.request_id
  OR NEW.employee_id IS NOT OLD.employee_id
  OR NEW.date_key IS NOT OLD.date_key
  OR NEW.start_time IS NOT OLD.start_time
  OR NEW.end_time IS NOT OLD.end_time
  OR NEW.requested_minutes IS NOT OLD.requested_minutes
  OR NEW.approved_minutes IS NOT OLD.approved_minutes
  OR NEW.approved_start_time IS NOT OLD.approved_start_time
  OR NEW.approved_end_time IS NOT OLD.approved_end_time
BEGIN
  SELECT RAISE(ABORT, 'overtime_authorization_is_immutable');
END;

CREATE TRIGGER trg_overtime_authorization_no_replacement
BEFORE INSERT ON employee_overtime_records
WHEN EXISTS (
  SELECT 1
  FROM employee_overtime_records existing
  WHERE existing.id = NEW.id
    OR (
      existing.salon_id = NEW.salon_id
      AND existing.request_id = NEW.request_id
    )
)
BEGIN
  SELECT RAISE(ABORT, 'overtime_authorization_already_exists');
END;
