-- ARC-113: exact operational overtime authorization.
-- Preserve historical rows without guessing partial approval intervals.

ALTER TABLE employee_overtime_records
  ADD COLUMN approved_start_time TEXT;

ALTER TABLE employee_overtime_records
  ADD COLUMN approved_end_time TEXT;
