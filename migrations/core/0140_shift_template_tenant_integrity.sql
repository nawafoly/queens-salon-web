-- Shift template reference integrity.
-- Preserve historical records.

CREATE TRIGGER trg_hr_shift_assignments_template_tenant_insert
BEFORE INSERT ON hr_shift_assignments
WHEN NEW.shift_template_id IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM hr_shift_templates
   WHERE id = NEW.shift_template_id
     AND salon_id = NEW.salon_id
 )
BEGIN
  SELECT RAISE(ABORT, 'shift_template_tenant_mismatch');
END;

CREATE TRIGGER trg_hr_shift_assignments_template_tenant_update
BEFORE UPDATE OF shift_template_id, salon_id ON hr_shift_assignments
WHEN (
  NEW.shift_template_id IS NOT OLD.shift_template_id
  OR NEW.salon_id IS NOT OLD.salon_id
)
AND NEW.shift_template_id IS NOT NULL
AND NOT EXISTS (
  SELECT 1 FROM hr_shift_templates
  WHERE id = NEW.shift_template_id
    AND salon_id = NEW.salon_id
)
BEGIN
  SELECT RAISE(ABORT, 'shift_template_tenant_mismatch');
END;


CREATE TRIGGER trg_hr_schedule_exceptions_template_tenant_insert
BEFORE INSERT ON hr_schedule_exceptions
WHEN NEW.shift_template_id IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM hr_shift_templates
   WHERE id = NEW.shift_template_id
     AND salon_id = NEW.salon_id
 )
BEGIN
  SELECT RAISE(ABORT, 'shift_template_tenant_mismatch');
END;

CREATE TRIGGER trg_hr_schedule_exceptions_template_tenant_update
BEFORE UPDATE OF shift_template_id, salon_id ON hr_schedule_exceptions
WHEN (
  NEW.shift_template_id IS NOT OLD.shift_template_id
  OR NEW.salon_id IS NOT OLD.salon_id
)
AND NEW.shift_template_id IS NOT NULL
AND NOT EXISTS (
  SELECT 1 FROM hr_shift_templates
  WHERE id = NEW.shift_template_id
    AND salon_id = NEW.salon_id
)
BEGIN
  SELECT RAISE(ABORT, 'shift_template_tenant_mismatch');
END;


CREATE TRIGGER trg_hr_work_schedules_template_tenant_insert
BEFORE INSERT ON hr_work_schedules
WHEN NEW.shift_template_id IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM hr_shift_templates
   WHERE id = NEW.shift_template_id
     AND salon_id = NEW.salon_id
 )
BEGIN
  SELECT RAISE(ABORT, 'shift_template_tenant_mismatch');
END;

CREATE TRIGGER trg_hr_work_schedules_template_tenant_update
BEFORE UPDATE OF shift_template_id, salon_id ON hr_work_schedules
WHEN (
  NEW.shift_template_id IS NOT OLD.shift_template_id
  OR NEW.salon_id IS NOT OLD.salon_id
)
AND NEW.shift_template_id IS NOT NULL
AND NOT EXISTS (
  SELECT 1 FROM hr_shift_templates
  WHERE id = NEW.shift_template_id
    AND salon_id = NEW.salon_id
)
BEGIN
  SELECT RAISE(ABORT, 'shift_template_tenant_mismatch');
END;


CREATE TRIGGER trg_shift_template_identity_immutable
BEFORE UPDATE ON hr_shift_templates
WHEN NEW.id IS NOT OLD.id
 OR NEW.salon_id IS NOT OLD.salon_id
BEGIN
  SELECT RAISE(ABORT, 'shift_template_identity_immutable');
END;

