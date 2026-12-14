-- ARC-113: protect the canonical booking availability revision.
-- Preserve every existing authority predicate.

DROP TRIGGER "trg_avrev_employee_absences_delete";
CREATE TRIGGER trg_avrev_employee_absences_delete
AFTER DELETE ON employee_absences
WHEN (1)
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   );
END;

DROP TRIGGER "trg_avrev_employee_absences_insert";
CREATE TRIGGER trg_avrev_employee_absences_insert
AFTER INSERT ON employee_absences
WHEN (1)
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   );
END;

DROP TRIGGER "trg_avrev_employee_absences_update";
CREATE TRIGGER trg_avrev_employee_absences_update
AFTER UPDATE OF id, salon_id, employee_id, date_key, absence_type ON employee_absences
WHEN (
      NEW.id IS NOT OLD.id
      OR NEW.salon_id IS NOT OLD.salon_id
      OR NEW.employee_id IS NOT OLD.employee_id
      OR NEW.date_key IS NOT OLD.date_key
      OR NEW.absence_type IS NOT OLD.absence_type
)
AND ((1) OR (1))
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id AND ((1));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   ) AND ((1));

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id AND ((1)
    AND (
      NOT (1)
      OR NEW.salon_id IS NOT OLD.salon_id
    ));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   ) AND ((1)
    AND (
      NOT (1)
      OR NEW.salon_id IS NOT OLD.salon_id
    ));
END;

DROP TRIGGER "trg_avrev_employee_employment_delete";
CREATE TRIGGER trg_avrev_employee_employment_delete
AFTER DELETE ON employee_employment
WHEN (1)
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   );
END;

DROP TRIGGER "trg_avrev_employee_employment_insert";
CREATE TRIGGER trg_avrev_employee_employment_insert
AFTER INSERT ON employee_employment
WHEN (1)
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   );
END;

DROP TRIGGER "trg_avrev_employee_employment_update";
CREATE TRIGGER trg_avrev_employee_employment_update
AFTER UPDATE OF salon_id, employee_id, employment_status, start_date, end_date ON employee_employment
WHEN (
      NEW.salon_id IS NOT OLD.salon_id
      OR NEW.employee_id IS NOT OLD.employee_id
      OR NEW.employment_status IS NOT OLD.employment_status
      OR NEW.start_date IS NOT OLD.start_date
      OR NEW.end_date IS NOT OLD.end_date
)
AND ((1) OR (1))
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id AND ((1));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   ) AND ((1));

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id AND ((1)
    AND (
      NOT (1)
      OR NEW.salon_id IS NOT OLD.salon_id
    ));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   ) AND ((1)
    AND (
      NOT (1)
      OR NEW.salon_id IS NOT OLD.salon_id
    ));
END;

DROP TRIGGER "trg_avrev_employee_leave_recalls_delete";
CREATE TRIGGER trg_avrev_employee_leave_recalls_delete
AFTER DELETE ON employee_leave_recalls
WHEN (OLD.status = 'active')
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   );
END;

DROP TRIGGER "trg_avrev_employee_leave_recalls_insert";
CREATE TRIGGER trg_avrev_employee_leave_recalls_insert
AFTER INSERT ON employee_leave_recalls
WHEN (NEW.status = 'active')
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   );
END;

DROP TRIGGER "trg_avrev_employee_leave_recalls_update";
CREATE TRIGGER trg_avrev_employee_leave_recalls_update
AFTER UPDATE OF id, salon_id, employee_id, leave_id, recall_date, status ON employee_leave_recalls
WHEN (
      NEW.id IS NOT OLD.id
      OR NEW.salon_id IS NOT OLD.salon_id
      OR NEW.employee_id IS NOT OLD.employee_id
      OR NEW.leave_id IS NOT OLD.leave_id
      OR NEW.recall_date IS NOT OLD.recall_date
      OR NEW.status IS NOT OLD.status
)
AND ((OLD.status = 'active') OR (NEW.status = 'active'))
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id AND ((OLD.status = 'active'));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   ) AND ((OLD.status = 'active'));

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id AND ((NEW.status = 'active')
    AND (
      NOT (OLD.status = 'active')
      OR NEW.salon_id IS NOT OLD.salon_id
    ));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   ) AND ((NEW.status = 'active')
    AND (
      NOT (OLD.status = 'active')
      OR NEW.salon_id IS NOT OLD.salon_id
    ));
END;

DROP TRIGGER "trg_avrev_employee_leaves_delete";
CREATE TRIGGER trg_avrev_employee_leaves_delete
AFTER DELETE ON employee_leaves
WHEN (LOWER(OLD.status) = 'approved')
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   );
END;

DROP TRIGGER "trg_avrev_employee_leaves_insert";
CREATE TRIGGER trg_avrev_employee_leaves_insert
AFTER INSERT ON employee_leaves
WHEN (LOWER(NEW.status) = 'approved')
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   );
END;

DROP TRIGGER "trg_avrev_employee_leaves_update";
CREATE TRIGGER trg_avrev_employee_leaves_update
AFTER UPDATE OF id, salon_id, employee_id, status, leave_type, start_date, end_date, duration_kind, partial_start_time, partial_end_time ON employee_leaves
WHEN (
      NEW.id IS NOT OLD.id
      OR NEW.salon_id IS NOT OLD.salon_id
      OR NEW.employee_id IS NOT OLD.employee_id
      OR NEW.status IS NOT OLD.status
      OR NEW.leave_type IS NOT OLD.leave_type
      OR NEW.start_date IS NOT OLD.start_date
      OR NEW.end_date IS NOT OLD.end_date
      OR NEW.duration_kind IS NOT OLD.duration_kind
      OR NEW.partial_start_time IS NOT OLD.partial_start_time
      OR NEW.partial_end_time IS NOT OLD.partial_end_time
)
AND ((LOWER(OLD.status) = 'approved') OR (LOWER(NEW.status) = 'approved'))
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id AND ((LOWER(OLD.status) = 'approved'));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   ) AND ((LOWER(OLD.status) = 'approved'));

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id AND ((LOWER(NEW.status) = 'approved')
    AND (
      NOT (LOWER(OLD.status) = 'approved')
      OR NEW.salon_id IS NOT OLD.salon_id
    ));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   ) AND ((LOWER(NEW.status) = 'approved')
    AND (
      NOT (LOWER(OLD.status) = 'approved')
      OR NEW.salon_id IS NOT OLD.salon_id
    ));
END;

DROP TRIGGER "trg_avrev_employee_overtime_records_delete";
CREATE TRIGGER trg_avrev_employee_overtime_records_delete
AFTER DELETE ON employee_overtime_records
WHEN (1)
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   );
END;

DROP TRIGGER "trg_avrev_employee_overtime_records_insert";
CREATE TRIGGER trg_avrev_employee_overtime_records_insert
AFTER INSERT ON employee_overtime_records
WHEN (1)
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   );
END;

DROP TRIGGER "trg_avrev_employee_overtime_records_update";
CREATE TRIGGER trg_avrev_employee_overtime_records_update
AFTER UPDATE OF id, salon_id, request_id, employee_id, date_key, start_time, end_time, requested_minutes, approved_minutes, approved_start_time, approved_end_time ON employee_overtime_records
WHEN (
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
)
AND ((1) OR (1))
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id AND ((1));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   ) AND ((1));

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id AND ((1)
    AND (
      NOT (1)
      OR NEW.salon_id IS NOT OLD.salon_id
    ));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   ) AND ((1)
    AND (
      NOT (1)
      OR NEW.salon_id IS NOT OLD.salon_id
    ));
END;

DROP TRIGGER "trg_avrev_employee_profiles_delete";
CREATE TRIGGER trg_avrev_employee_profiles_delete
AFTER DELETE ON employee_profiles
WHEN (1)
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   );
END;

DROP TRIGGER "trg_avrev_employee_profiles_insert";
CREATE TRIGGER trg_avrev_employee_profiles_insert
AFTER INSERT ON employee_profiles
WHEN (1)
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   );
END;

DROP TRIGGER "trg_avrev_employee_profiles_update";
CREATE TRIGGER trg_avrev_employee_profiles_update
AFTER UPDATE OF id, salon_id, firebase_uid, status ON employee_profiles
WHEN (
      NEW.id IS NOT OLD.id
      OR NEW.salon_id IS NOT OLD.salon_id
      OR NEW.firebase_uid IS NOT OLD.firebase_uid
      OR NEW.status IS NOT OLD.status
)
AND ((1) OR (1))
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id AND ((1));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   ) AND ((1));

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id AND ((1)
    AND (
      NOT (1)
      OR NEW.salon_id IS NOT OLD.salon_id
    ));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   ) AND ((1)
    AND (
      NOT (1)
      OR NEW.salon_id IS NOT OLD.salon_id
    ));
END;

DROP TRIGGER "trg_avrev_employee_requests_delete";
CREATE TRIGGER trg_avrev_employee_requests_delete
AFTER DELETE ON employee_requests
WHEN (OLD.request_type = 'overtime' AND OLD.status = 'completed' AND OLD.execution_status = 'completed' AND OLD.source_reference_type = 'overtime' AND OLD.source_reference_id IS NOT NULL)
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   );
END;

DROP TRIGGER "trg_avrev_employee_requests_insert";
CREATE TRIGGER trg_avrev_employee_requests_insert
AFTER INSERT ON employee_requests
WHEN (NEW.request_type = 'overtime' AND NEW.status = 'completed' AND NEW.execution_status = 'completed' AND NEW.source_reference_type = 'overtime' AND NEW.source_reference_id IS NOT NULL)
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   );
END;

DROP TRIGGER "trg_avrev_employee_requests_update";
CREATE TRIGGER trg_avrev_employee_requests_update
AFTER UPDATE OF id, salon_id, employee_id, request_type, status, execution_status, source_reference_type, source_reference_id ON employee_requests
WHEN (
      NEW.id IS NOT OLD.id
      OR NEW.salon_id IS NOT OLD.salon_id
      OR NEW.employee_id IS NOT OLD.employee_id
      OR NEW.request_type IS NOT OLD.request_type
      OR NEW.status IS NOT OLD.status
      OR NEW.execution_status IS NOT OLD.execution_status
      OR NEW.source_reference_type IS NOT OLD.source_reference_type
      OR NEW.source_reference_id IS NOT OLD.source_reference_id
)
AND ((OLD.request_type = 'overtime' AND OLD.status = 'completed' AND OLD.execution_status = 'completed' AND OLD.source_reference_type = 'overtime' AND OLD.source_reference_id IS NOT NULL) OR (NEW.request_type = 'overtime' AND NEW.status = 'completed' AND NEW.execution_status = 'completed' AND NEW.source_reference_type = 'overtime' AND NEW.source_reference_id IS NOT NULL))
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id AND ((OLD.request_type = 'overtime' AND OLD.status = 'completed' AND OLD.execution_status = 'completed' AND OLD.source_reference_type = 'overtime' AND OLD.source_reference_id IS NOT NULL));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   ) AND ((OLD.request_type = 'overtime' AND OLD.status = 'completed' AND OLD.execution_status = 'completed' AND OLD.source_reference_type = 'overtime' AND OLD.source_reference_id IS NOT NULL));

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id AND ((NEW.request_type = 'overtime' AND NEW.status = 'completed' AND NEW.execution_status = 'completed' AND NEW.source_reference_type = 'overtime' AND NEW.source_reference_id IS NOT NULL)
    AND (
      NOT (OLD.request_type = 'overtime' AND OLD.status = 'completed' AND OLD.execution_status = 'completed' AND OLD.source_reference_type = 'overtime' AND OLD.source_reference_id IS NOT NULL)
      OR NEW.salon_id IS NOT OLD.salon_id
    ));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   ) AND ((NEW.request_type = 'overtime' AND NEW.status = 'completed' AND NEW.execution_status = 'completed' AND NEW.source_reference_type = 'overtime' AND NEW.source_reference_id IS NOT NULL)
    AND (
      NOT (OLD.request_type = 'overtime' AND OLD.status = 'completed' AND OLD.execution_status = 'completed' AND OLD.source_reference_type = 'overtime' AND OLD.source_reference_id IS NOT NULL)
      OR NEW.salon_id IS NOT OLD.salon_id
    ));
END;

DROP TRIGGER "trg_avrev_employee_weekly_rest_rescheduling_delete";
CREATE TRIGGER trg_avrev_employee_weekly_rest_rescheduling_delete
AFTER DELETE ON employee_weekly_rest_rescheduling
WHEN (OLD.status = 'active')
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   );
END;

DROP TRIGGER "trg_avrev_employee_weekly_rest_rescheduling_insert";
CREATE TRIGGER trg_avrev_employee_weekly_rest_rescheduling_insert
AFTER INSERT ON employee_weekly_rest_rescheduling
WHEN (NEW.status = 'active')
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   );
END;

DROP TRIGGER "trg_avrev_employee_weekly_rest_rescheduling_update";
CREATE TRIGGER trg_avrev_employee_weekly_rest_rescheduling_update
AFTER UPDATE OF id, salon_id, employee_id, original_rest_date, replacement_rest_date, original_rest_exception_id, work_exception_id, rest_exception_id, work_start_time, work_end_time, status ON employee_weekly_rest_rescheduling
WHEN (
      NEW.id IS NOT OLD.id
      OR NEW.salon_id IS NOT OLD.salon_id
      OR NEW.employee_id IS NOT OLD.employee_id
      OR NEW.original_rest_date IS NOT OLD.original_rest_date
      OR NEW.replacement_rest_date IS NOT OLD.replacement_rest_date
      OR NEW.original_rest_exception_id IS NOT OLD.original_rest_exception_id
      OR NEW.work_exception_id IS NOT OLD.work_exception_id
      OR NEW.rest_exception_id IS NOT OLD.rest_exception_id
      OR NEW.work_start_time IS NOT OLD.work_start_time
      OR NEW.work_end_time IS NOT OLD.work_end_time
      OR NEW.status IS NOT OLD.status
)
AND ((OLD.status = 'active') OR (NEW.status = 'active'))
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id AND ((OLD.status = 'active'));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   ) AND ((OLD.status = 'active'));

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id AND ((NEW.status = 'active')
    AND (
      NOT (OLD.status = 'active')
      OR NEW.salon_id IS NOT OLD.salon_id
    ));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   ) AND ((NEW.status = 'active')
    AND (
      NOT (OLD.status = 'active')
      OR NEW.salon_id IS NOT OLD.salon_id
    ));
END;

DROP TRIGGER "trg_avrev_employee_weekly_rest_work_assignments_delete";
CREATE TRIGGER trg_avrev_employee_weekly_rest_work_assignments_delete
AFTER DELETE ON employee_weekly_rest_work_assignments
WHEN (OLD.status IN ('assigned','completed'))
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   );
END;

DROP TRIGGER "trg_avrev_employee_weekly_rest_work_assignments_insert";
CREATE TRIGGER trg_avrev_employee_weekly_rest_work_assignments_insert
AFTER INSERT ON employee_weekly_rest_work_assignments
WHEN (NEW.status IN ('assigned','completed'))
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   );
END;

DROP TRIGGER "trg_avrev_employee_weekly_rest_work_assignments_update";
CREATE TRIGGER trg_avrev_employee_weekly_rest_work_assignments_update
AFTER UPDATE OF id, salon_id, employee_id, rest_date, start_time, end_time, status, created_at ON employee_weekly_rest_work_assignments
WHEN (
      NEW.id IS NOT OLD.id
      OR NEW.salon_id IS NOT OLD.salon_id
      OR NEW.employee_id IS NOT OLD.employee_id
      OR NEW.rest_date IS NOT OLD.rest_date
      OR NEW.start_time IS NOT OLD.start_time
      OR NEW.end_time IS NOT OLD.end_time
      OR NEW.status IS NOT OLD.status
      OR NEW.created_at IS NOT OLD.created_at
)
AND ((OLD.status IN ('assigned','completed')) OR (NEW.status IN ('assigned','completed')))
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id AND ((OLD.status IN ('assigned','completed')));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   ) AND ((OLD.status IN ('assigned','completed')));

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id AND ((NEW.status IN ('assigned','completed'))
    AND (
      NOT (OLD.status IN ('assigned','completed'))
      OR NEW.salon_id IS NOT OLD.salon_id
    ));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   ) AND ((NEW.status IN ('assigned','completed'))
    AND (
      NOT (OLD.status IN ('assigned','completed'))
      OR NEW.salon_id IS NOT OLD.salon_id
    ));
END;

DROP TRIGGER "trg_avrev_hr_schedule_exceptions_delete";
CREATE TRIGGER trg_avrev_hr_schedule_exceptions_delete
AFTER DELETE ON hr_schedule_exceptions
WHEN (OLD.status IN ('approved','active') AND (OLD.exception_type = 'off' OR OLD.enabled = 1))
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   );
END;

DROP TRIGGER "trg_avrev_hr_schedule_exceptions_insert";
CREATE TRIGGER trg_avrev_hr_schedule_exceptions_insert
AFTER INSERT ON hr_schedule_exceptions
WHEN (NEW.status IN ('approved','active') AND (NEW.exception_type = 'off' OR NEW.enabled = 1))
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   );
END;

DROP TRIGGER "trg_avrev_hr_schedule_exceptions_update";
CREATE TRIGGER trg_avrev_hr_schedule_exceptions_update
AFTER UPDATE OF id, salon_id, employee_id, date_from, date_to, exception_type, shift_template_id, enabled, start_time, end_time, status, created_at ON hr_schedule_exceptions
WHEN (
      NEW.id IS NOT OLD.id
      OR NEW.salon_id IS NOT OLD.salon_id
      OR NEW.employee_id IS NOT OLD.employee_id
      OR NEW.date_from IS NOT OLD.date_from
      OR NEW.date_to IS NOT OLD.date_to
      OR NEW.exception_type IS NOT OLD.exception_type
      OR NEW.shift_template_id IS NOT OLD.shift_template_id
      OR NEW.enabled IS NOT OLD.enabled
      OR NEW.start_time IS NOT OLD.start_time
      OR NEW.end_time IS NOT OLD.end_time
      OR NEW.status IS NOT OLD.status
      OR NEW.created_at IS NOT OLD.created_at
)
AND ((OLD.status IN ('approved','active') AND (OLD.exception_type = 'off' OR OLD.enabled = 1)) OR (NEW.status IN ('approved','active') AND (NEW.exception_type = 'off' OR NEW.enabled = 1)))
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id AND ((OLD.status IN ('approved','active') AND (OLD.exception_type = 'off' OR OLD.enabled = 1)));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   ) AND ((OLD.status IN ('approved','active') AND (OLD.exception_type = 'off' OR OLD.enabled = 1)));

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id AND ((NEW.status IN ('approved','active') AND (NEW.exception_type = 'off' OR NEW.enabled = 1))
    AND (
      NOT (OLD.status IN ('approved','active') AND (OLD.exception_type = 'off' OR OLD.enabled = 1))
      OR NEW.salon_id IS NOT OLD.salon_id
    ));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   ) AND ((NEW.status IN ('approved','active') AND (NEW.exception_type = 'off' OR NEW.enabled = 1))
    AND (
      NOT (OLD.status IN ('approved','active') AND (OLD.exception_type = 'off' OR OLD.enabled = 1))
      OR NEW.salon_id IS NOT OLD.salon_id
    ));
END;

DROP TRIGGER "trg_avrev_hr_shift_assignments_delete";
CREATE TRIGGER trg_avrev_hr_shift_assignments_delete
AFTER DELETE ON hr_shift_assignments
WHEN (OLD.status = 'published')
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   );
END;

DROP TRIGGER "trg_avrev_hr_shift_assignments_insert";
CREATE TRIGGER trg_avrev_hr_shift_assignments_insert
AFTER INSERT ON hr_shift_assignments
WHEN (NEW.status = 'published')
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   );
END;

DROP TRIGGER "trg_avrev_hr_shift_assignments_update";
CREATE TRIGGER trg_avrev_hr_shift_assignments_update
AFTER UPDATE OF id, salon_id, employee_id, shift_template_id, effective_from, effective_to, status ON hr_shift_assignments
WHEN (
      NEW.id IS NOT OLD.id
      OR NEW.salon_id IS NOT OLD.salon_id
      OR NEW.employee_id IS NOT OLD.employee_id
      OR NEW.shift_template_id IS NOT OLD.shift_template_id
      OR NEW.effective_from IS NOT OLD.effective_from
      OR NEW.effective_to IS NOT OLD.effective_to
      OR NEW.status IS NOT OLD.status
)
AND ((OLD.status = 'published') OR (NEW.status = 'published'))
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id AND ((OLD.status = 'published'));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   ) AND ((OLD.status = 'published'));

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id AND ((NEW.status = 'published')
    AND (
      NOT (OLD.status = 'published')
      OR NEW.salon_id IS NOT OLD.salon_id
    ));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   ) AND ((NEW.status = 'published')
    AND (
      NOT (OLD.status = 'published')
      OR NEW.salon_id IS NOT OLD.salon_id
    ));
END;

DROP TRIGGER "trg_avrev_hr_shift_templates_delete";
CREATE TRIGGER trg_avrev_hr_shift_templates_delete
AFTER DELETE ON hr_shift_templates
WHEN (1)
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   );
END;

DROP TRIGGER "trg_avrev_hr_shift_templates_insert";
CREATE TRIGGER trg_avrev_hr_shift_templates_insert
AFTER INSERT ON hr_shift_templates
WHEN (1)
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   );
END;

DROP TRIGGER "trg_avrev_hr_shift_templates_update";
CREATE TRIGGER trg_avrev_hr_shift_templates_update
AFTER UPDATE OF id, salon_id, start_time, end_time, crosses_midnight, active ON hr_shift_templates
WHEN (
      NEW.id IS NOT OLD.id
      OR NEW.salon_id IS NOT OLD.salon_id
      OR NEW.start_time IS NOT OLD.start_time
      OR NEW.end_time IS NOT OLD.end_time
      OR NEW.crosses_midnight IS NOT OLD.crosses_midnight
      OR NEW.active IS NOT OLD.active
)
AND ((1) OR (1))
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id AND ((1));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   ) AND ((1));

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id AND ((1)
    AND (
      NOT (1)
      OR NEW.salon_id IS NOT OLD.salon_id
    ));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   ) AND ((1)
    AND (
      NOT (1)
      OR NEW.salon_id IS NOT OLD.salon_id
    ));
END;

DROP TRIGGER "trg_avrev_hr_work_schedules_delete";
CREATE TRIGGER trg_avrev_hr_work_schedules_delete
AFTER DELETE ON hr_work_schedules
WHEN (1)
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   );
END;

DROP TRIGGER "trg_avrev_hr_work_schedules_insert";
CREATE TRIGGER trg_avrev_hr_work_schedules_insert
AFTER INSERT ON hr_work_schedules
WHEN (1)
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   );
END;

DROP TRIGGER "trg_avrev_hr_work_schedules_update";
CREATE TRIGGER trg_avrev_hr_work_schedules_update
AFTER UPDATE OF id, salon_id, employee_id, weekday, start_time, end_time, active, effective_from, effective_to, shift_template_id, updated_at ON hr_work_schedules
WHEN (
      NEW.id IS NOT OLD.id
      OR NEW.salon_id IS NOT OLD.salon_id
      OR NEW.employee_id IS NOT OLD.employee_id
      OR NEW.weekday IS NOT OLD.weekday
      OR NEW.start_time IS NOT OLD.start_time
      OR NEW.end_time IS NOT OLD.end_time
      OR NEW.active IS NOT OLD.active
      OR NEW.effective_from IS NOT OLD.effective_from
      OR NEW.effective_to IS NOT OLD.effective_to
      OR NEW.shift_template_id IS NOT OLD.shift_template_id
      OR NEW.updated_at IS NOT OLD.updated_at
)
AND ((1) OR (1))
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id AND ((1));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   ) AND ((1));

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id AND ((1)
    AND (
      NOT (1)
      OR NEW.salon_id IS NOT OLD.salon_id
    ));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   ) AND ((1)
    AND (
      NOT (1)
      OR NEW.salon_id IS NOT OLD.salon_id
    ));
END;

DROP TRIGGER "trg_avrev_services_delete";
CREATE TRIGGER trg_avrev_services_delete
AFTER DELETE ON services
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   );
END;

DROP TRIGGER "trg_avrev_services_insert";
CREATE TRIGGER trg_avrev_services_insert
AFTER INSERT ON services
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   );
END;

DROP TRIGGER "trg_avrev_services_update";
CREATE TRIGGER trg_avrev_services_update
AFTER UPDATE OF id, salon_id, name, active, duration_minutes, price_halalas, season_price_halalas, sort_order ON services
WHEN (
  NEW.id IS NOT OLD.id
  OR NEW.salon_id IS NOT OLD.salon_id
  OR NEW.name IS NOT OLD.name
  OR NEW.active IS NOT OLD.active
  OR NEW.duration_minutes IS NOT OLD.duration_minutes
  OR NEW.price_halalas IS NOT OLD.price_halalas
  OR NEW.season_price_halalas IS NOT OLD.season_price_halalas
  OR NEW.sort_order IS NOT OLD.sort_order
)
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   );

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id AND (NEW.salon_id IS NOT OLD.salon_id);

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   ) AND (NEW.salon_id IS NOT OLD.salon_id);
END;

DROP TRIGGER "trg_avrev_staff_delete";
CREATE TRIGGER trg_avrev_staff_delete
AFTER DELETE ON staff
WHEN (1)
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   );
END;

DROP TRIGGER "trg_avrev_staff_insert";
CREATE TRIGGER trg_avrev_staff_insert
AFTER INSERT ON staff
WHEN (1)
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   );
END;

DROP TRIGGER "trg_avrev_staff_services_delete";
CREATE TRIGGER trg_avrev_staff_services_delete
AFTER DELETE ON staff_services
WHEN (OLD.active = 1)
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   );
END;

DROP TRIGGER "trg_avrev_staff_services_insert";
CREATE TRIGGER trg_avrev_staff_services_insert
AFTER INSERT ON staff_services
WHEN (NEW.active = 1)
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   );
END;

DROP TRIGGER "trg_avrev_staff_services_update";
CREATE TRIGGER trg_avrev_staff_services_update
AFTER UPDATE OF salon_id, staff_id, service_id, active ON staff_services
WHEN (
      NEW.salon_id IS NOT OLD.salon_id
      OR NEW.staff_id IS NOT OLD.staff_id
      OR NEW.service_id IS NOT OLD.service_id
      OR NEW.active IS NOT OLD.active
)
AND ((OLD.active = 1) OR (NEW.active = 1))
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id AND ((OLD.active = 1));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   ) AND ((OLD.active = 1));

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id AND ((NEW.active = 1)
    AND (
      NOT (OLD.active = 1)
      OR NEW.salon_id IS NOT OLD.salon_id
    ));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   ) AND ((NEW.active = 1)
    AND (
      NOT (OLD.active = 1)
      OR NEW.salon_id IS NOT OLD.salon_id
    ));
END;

DROP TRIGGER "trg_avrev_staff_update";
CREATE TRIGGER trg_avrev_staff_update
AFTER UPDATE OF id, salon_id, firebase_uid, active, employment_status, show_on_booking ON staff
WHEN (
      NEW.id IS NOT OLD.id
      OR NEW.salon_id IS NOT OLD.salon_id
      OR NEW.firebase_uid IS NOT OLD.firebase_uid
      OR NEW.active IS NOT OLD.active
      OR NEW.employment_status IS NOT OLD.employment_status
      OR NEW.show_on_booking IS NOT OLD.show_on_booking
)
AND ((1) OR (1))
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id AND ((1));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT OLD.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = OLD.salon_id
   ) AND ((1));

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id AND ((1)
    AND (
      NOT (1)
      OR NEW.salon_id IS NOT OLD.salon_id
    ));

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   ) AND ((1)
    AND (
      NOT (1)
      OR NEW.salon_id IS NOT OLD.salon_id
    ));
END;

DROP TRIGGER "trg_overtime_revocation_availability_revision";
CREATE TRIGGER trg_overtime_revocation_availability_revision
AFTER INSERT ON employee_overtime_booking_revocations
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id;

  INSERT INTO booking_availability_revisions (
    salon_id,
    revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   );
END;


CREATE TRIGGER trg_booking_availability_revision_no_replacement
BEFORE INSERT ON booking_availability_revisions
WHEN
  NEW.revision IS NOT 1
  OR EXISTS (
    SELECT 1
      FROM booking_availability_revisions
     WHERE salon_id = NEW.salon_id
        OR rowid = NEW.rowid
  )
BEGIN
  SELECT RAISE(
    ABORT,
    'invalid_booking_availability_revision_insert'
  );
END;

DROP TRIGGER trg_booking_availability_revision_monotonic;

CREATE TRIGGER trg_booking_availability_revision_monotonic
BEFORE UPDATE ON booking_availability_revisions
WHEN
  NEW.salon_id IS NOT OLD.salon_id
  OR NEW.rowid IS NOT OLD.rowid
  OR NEW.revision IS NOT (OLD.revision + 1)
BEGIN
  SELECT RAISE(
    ABORT,
    'invalid_booking_availability_revision'
  );
END;
