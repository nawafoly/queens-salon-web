CREATE TRIGGER trg_employee_leave_approved_overlap_insert
BEFORE INSERT ON employee_leaves
WHEN NEW.status = 'approved'
AND EXISTS (
  SELECT 1
    FROM employee_leaves existing
   WHERE existing.salon_id = NEW.salon_id
     AND existing.employee_id = NEW.employee_id
     AND (
       existing.status = 'approved'
       OR (
         existing.registration_source = 'admin_direct'
         AND existing.status = 'pending'
       )
     )
     AND existing.start_date <= NEW.end_date
     AND existing.end_date >= NEW.start_date
     AND (
       COALESCE(NEW.duration_kind, 'full_day') <> 'partial'
       OR COALESCE(existing.duration_kind, 'full_day') <> 'partial'
       OR NEW.start_date <> existing.start_date
       OR NEW.partial_start_time IS NULL
       OR NEW.partial_end_time IS NULL
       OR existing.partial_start_time IS NULL
       OR existing.partial_end_time IS NULL
       OR (
         NEW.partial_start_time < existing.partial_end_time
         AND existing.partial_start_time < NEW.partial_end_time
       )
     )
     AND NOT (
       COALESCE(existing.id = NEW.statutory_linked_leave_id, 0) = 1
       OR COALESCE(NEW.id = existing.statutory_linked_leave_id, 0) = 1
     )
)
BEGIN
  SELECT RAISE(ABORT, 'employee_leave_overlap');
END;

CREATE TRIGGER trg_employee_leave_approved_overlap_update
BEFORE UPDATE OF
  status,
  salon_id,
  employee_id,
  start_date,
  end_date,
  duration_kind,
  partial_start_time,
  partial_end_time,
  statutory_linked_leave_id
ON employee_leaves
WHEN NEW.status = 'approved'
AND (
  NEW.status IS NOT OLD.status
  OR NEW.salon_id IS NOT OLD.salon_id
  OR NEW.employee_id IS NOT OLD.employee_id
  OR NEW.start_date IS NOT OLD.start_date
  OR NEW.end_date IS NOT OLD.end_date
  OR NEW.duration_kind IS NOT OLD.duration_kind
  OR NEW.partial_start_time IS NOT OLD.partial_start_time
  OR NEW.partial_end_time IS NOT OLD.partial_end_time
  OR NEW.statutory_linked_leave_id IS NOT OLD.statutory_linked_leave_id
)
AND EXISTS (
  SELECT 1
    FROM employee_leaves existing
   WHERE existing.id <> OLD.id
     AND existing.salon_id = NEW.salon_id
     AND existing.employee_id = NEW.employee_id
     AND (
       existing.status = 'approved'
       OR (
         existing.registration_source = 'admin_direct'
         AND existing.status = 'pending'
       )
     )
     AND existing.start_date <= NEW.end_date
     AND existing.end_date >= NEW.start_date
     AND (
       COALESCE(NEW.duration_kind, 'full_day') <> 'partial'
       OR COALESCE(existing.duration_kind, 'full_day') <> 'partial'
       OR NEW.start_date <> existing.start_date
       OR NEW.partial_start_time IS NULL
       OR NEW.partial_end_time IS NULL
       OR existing.partial_start_time IS NULL
       OR existing.partial_end_time IS NULL
       OR (
         NEW.partial_start_time < existing.partial_end_time
         AND existing.partial_start_time < NEW.partial_end_time
       )
     )
     AND NOT (
       COALESCE(existing.id = NEW.statutory_linked_leave_id, 0) = 1
       OR COALESCE(NEW.id = existing.statutory_linked_leave_id, 0) = 1
     )
)
BEGIN
  SELECT RAISE(ABORT, 'employee_leave_overlap');
END;
