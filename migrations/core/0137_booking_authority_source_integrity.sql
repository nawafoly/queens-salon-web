-- ARC-113: protect booking authority from source replacement.
-- Preserve legitimate source UPSERT operations.


CREATE TRIGGER trg_avsrc_employee_absences_insert_guard
BEFORE INSERT ON "employee_absences"
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "employee_absences" existing
      WHERE existing.salon_id IS NOT NEW.salon_id
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."date_key" = NEW."date_key")
       OR (existing."id" = NEW."id"))
   );

  

  
END;


CREATE TRIGGER trg_avsrc_employee_absences_update_guard
BEFORE UPDATE ON "employee_absences"
WHEN (
  NEW."rowid" IS NOT OLD."rowid"
 OR NEW."salon_id" IS NOT OLD."salon_id"
 OR NEW."employee_id" IS NOT OLD."employee_id"
 OR NEW."date_key" IS NOT OLD."date_key"
 OR NEW."id" IS NOT OLD."id"
)
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "employee_absences" existing
      WHERE existing.rowid <> OLD.rowid
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."date_key" = NEW."date_key")
       OR (existing."id" = NEW."id"))
   );
END;


CREATE TRIGGER trg_avsrc_employee_employment_insert_guard
BEFORE INSERT ON "employee_employment"
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "employee_employment" existing
      WHERE existing.salon_id IS NOT NEW.salon_id
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id"))
   );

  

  
END;


CREATE TRIGGER trg_avsrc_employee_employment_update_guard
BEFORE UPDATE ON "employee_employment"
WHEN (
  NEW."rowid" IS NOT OLD."rowid"
 OR NEW."salon_id" IS NOT OLD."salon_id"
 OR NEW."employee_id" IS NOT OLD."employee_id"
)
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "employee_employment" existing
      WHERE existing.rowid <> OLD.rowid
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id"))
   );
END;


CREATE TRIGGER trg_avsrc_employee_leave_recalls_insert_guard
BEFORE INSERT ON "employee_leave_recalls"
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "employee_leave_recalls" existing
      WHERE existing.salon_id IS NOT NEW.salon_id
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."leave_id" = NEW."leave_id" AND existing."recall_date" = NEW."recall_date" AND (existing.status = 'active') AND (NEW.status = 'active'))
       OR (existing."id" = NEW."id"))
   );

  

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id
     AND 
    NOT COALESCE(((NEW.status = 'active')), 0)
    AND EXISTS (
      SELECT 1
        FROM "employee_leave_recalls" existing
       WHERE existing.salon_id = NEW.salon_id
         AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."leave_id" = NEW."leave_id" AND existing."recall_date" = NEW."recall_date" AND (existing.status = 'active') AND (NEW.status = 'active'))
       OR (existing."id" = NEW."id"))
         AND COALESCE(((existing.status = 'active')), 0)
    );

  INSERT INTO booking_availability_revisions (
    salon_id, revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   )
     AND 
    NOT COALESCE(((NEW.status = 'active')), 0)
    AND EXISTS (
      SELECT 1
        FROM "employee_leave_recalls" existing
       WHERE existing.salon_id = NEW.salon_id
         AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."leave_id" = NEW."leave_id" AND existing."recall_date" = NEW."recall_date" AND (existing.status = 'active') AND (NEW.status = 'active'))
       OR (existing."id" = NEW."id"))
         AND COALESCE(((existing.status = 'active')), 0)
    );
  
END;


CREATE TRIGGER trg_avsrc_employee_leave_recalls_update_guard
BEFORE UPDATE ON "employee_leave_recalls"
WHEN (
  NEW."rowid" IS NOT OLD."rowid"
 OR NEW."salon_id" IS NOT OLD."salon_id"
 OR NEW."leave_id" IS NOT OLD."leave_id"
 OR NEW."recall_date" IS NOT OLD."recall_date"
 OR NEW."status" IS NOT OLD."status"
 OR NEW."id" IS NOT OLD."id"
)
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "employee_leave_recalls" existing
      WHERE existing.rowid <> OLD.rowid
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."leave_id" = NEW."leave_id" AND existing."recall_date" = NEW."recall_date" AND (existing.status = 'active') AND (NEW.status = 'active'))
       OR (existing."id" = NEW."id"))
   );
END;


CREATE TRIGGER trg_avsrc_employee_leaves_insert_guard
BEFORE INSERT ON "employee_leaves"
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "employee_leaves" existing
      WHERE existing.salon_id IS NOT NEW.salon_id
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."registration_operation_id" = NEW."registration_operation_id" AND (existing.registration_operation_id IS NOT NULL) AND (NEW.registration_operation_id IS NOT NULL))
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."statutory_linked_leave_id" = NEW."statutory_linked_leave_id" AND (existing.leave_type = 'child_medical_care' AND existing.status = 'approved' AND existing.statutory_linked_leave_id IS NOT NULL) AND (NEW.leave_type = 'child_medical_care' AND NEW.status = 'approved' AND NEW.statutory_linked_leave_id IS NOT NULL))
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."statutory_linked_leave_id" = NEW."statutory_linked_leave_id" AND existing."statutory_validation_code" = NEW."statutory_validation_code" AND (existing.statutory_linked_leave_id IS NOT NULL AND existing.statutory_validation_code IS NOT NULL) AND (NEW.statutory_linked_leave_id IS NOT NULL AND NEW.statutory_validation_code IS NOT NULL))
       OR (existing."salon_id" = NEW."salon_id" AND existing."entitlement_ledger_entry_id" = NEW."entitlement_ledger_entry_id" AND (existing.entitlement_ledger_entry_id IS NOT NULL) AND (NEW.entitlement_ledger_entry_id IS NOT NULL))
       OR (existing."salon_id" = NEW."salon_id" AND existing."request_id" = NEW."request_id" AND (existing.request_id IS NOT NULL) AND (NEW.request_id IS NOT NULL))
       OR (existing."salon_id" = NEW."salon_id" AND existing."request_id" = NEW."request_id" AND (existing.request_id IS NOT NULL) AND (NEW.request_id IS NOT NULL))
       OR (existing."id" = NEW."id"))
   );

  

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id
     AND 
    NOT COALESCE(((LOWER(NEW.status) = 'approved')), 0)
    AND EXISTS (
      SELECT 1
        FROM "employee_leaves" existing
       WHERE existing.salon_id = NEW.salon_id
         AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."registration_operation_id" = NEW."registration_operation_id" AND (existing.registration_operation_id IS NOT NULL) AND (NEW.registration_operation_id IS NOT NULL))
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."statutory_linked_leave_id" = NEW."statutory_linked_leave_id" AND (existing.leave_type = 'child_medical_care' AND existing.status = 'approved' AND existing.statutory_linked_leave_id IS NOT NULL) AND (NEW.leave_type = 'child_medical_care' AND NEW.status = 'approved' AND NEW.statutory_linked_leave_id IS NOT NULL))
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."statutory_linked_leave_id" = NEW."statutory_linked_leave_id" AND existing."statutory_validation_code" = NEW."statutory_validation_code" AND (existing.statutory_linked_leave_id IS NOT NULL AND existing.statutory_validation_code IS NOT NULL) AND (NEW.statutory_linked_leave_id IS NOT NULL AND NEW.statutory_validation_code IS NOT NULL))
       OR (existing."salon_id" = NEW."salon_id" AND existing."entitlement_ledger_entry_id" = NEW."entitlement_ledger_entry_id" AND (existing.entitlement_ledger_entry_id IS NOT NULL) AND (NEW.entitlement_ledger_entry_id IS NOT NULL))
       OR (existing."salon_id" = NEW."salon_id" AND existing."request_id" = NEW."request_id" AND (existing.request_id IS NOT NULL) AND (NEW.request_id IS NOT NULL))
       OR (existing."salon_id" = NEW."salon_id" AND existing."request_id" = NEW."request_id" AND (existing.request_id IS NOT NULL) AND (NEW.request_id IS NOT NULL))
       OR (existing."id" = NEW."id"))
         AND COALESCE(((LOWER(existing.status) = 'approved')), 0)
    );

  INSERT INTO booking_availability_revisions (
    salon_id, revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   )
     AND 
    NOT COALESCE(((LOWER(NEW.status) = 'approved')), 0)
    AND EXISTS (
      SELECT 1
        FROM "employee_leaves" existing
       WHERE existing.salon_id = NEW.salon_id
         AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."registration_operation_id" = NEW."registration_operation_id" AND (existing.registration_operation_id IS NOT NULL) AND (NEW.registration_operation_id IS NOT NULL))
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."statutory_linked_leave_id" = NEW."statutory_linked_leave_id" AND (existing.leave_type = 'child_medical_care' AND existing.status = 'approved' AND existing.statutory_linked_leave_id IS NOT NULL) AND (NEW.leave_type = 'child_medical_care' AND NEW.status = 'approved' AND NEW.statutory_linked_leave_id IS NOT NULL))
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."statutory_linked_leave_id" = NEW."statutory_linked_leave_id" AND existing."statutory_validation_code" = NEW."statutory_validation_code" AND (existing.statutory_linked_leave_id IS NOT NULL AND existing.statutory_validation_code IS NOT NULL) AND (NEW.statutory_linked_leave_id IS NOT NULL AND NEW.statutory_validation_code IS NOT NULL))
       OR (existing."salon_id" = NEW."salon_id" AND existing."entitlement_ledger_entry_id" = NEW."entitlement_ledger_entry_id" AND (existing.entitlement_ledger_entry_id IS NOT NULL) AND (NEW.entitlement_ledger_entry_id IS NOT NULL))
       OR (existing."salon_id" = NEW."salon_id" AND existing."request_id" = NEW."request_id" AND (existing.request_id IS NOT NULL) AND (NEW.request_id IS NOT NULL))
       OR (existing."salon_id" = NEW."salon_id" AND existing."request_id" = NEW."request_id" AND (existing.request_id IS NOT NULL) AND (NEW.request_id IS NOT NULL))
       OR (existing."id" = NEW."id"))
         AND COALESCE(((LOWER(existing.status) = 'approved')), 0)
    );
  
END;


CREATE TRIGGER trg_avsrc_employee_leaves_update_guard
BEFORE UPDATE ON "employee_leaves"
WHEN (
  NEW."rowid" IS NOT OLD."rowid"
 OR NEW."salon_id" IS NOT OLD."salon_id"
 OR NEW."registration_operation_id" IS NOT OLD."registration_operation_id"
 OR NEW."employee_id" IS NOT OLD."employee_id"
 OR NEW."statutory_linked_leave_id" IS NOT OLD."statutory_linked_leave_id"
 OR NEW."leave_type" IS NOT OLD."leave_type"
 OR NEW."status" IS NOT OLD."status"
 OR NEW."statutory_validation_code" IS NOT OLD."statutory_validation_code"
 OR NEW."entitlement_ledger_entry_id" IS NOT OLD."entitlement_ledger_entry_id"
 OR NEW."request_id" IS NOT OLD."request_id"
 OR NEW."id" IS NOT OLD."id"
)
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "employee_leaves" existing
      WHERE existing.rowid <> OLD.rowid
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."registration_operation_id" = NEW."registration_operation_id" AND (existing.registration_operation_id IS NOT NULL) AND (NEW.registration_operation_id IS NOT NULL))
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."statutory_linked_leave_id" = NEW."statutory_linked_leave_id" AND (existing.leave_type = 'child_medical_care' AND existing.status = 'approved' AND existing.statutory_linked_leave_id IS NOT NULL) AND (NEW.leave_type = 'child_medical_care' AND NEW.status = 'approved' AND NEW.statutory_linked_leave_id IS NOT NULL))
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."statutory_linked_leave_id" = NEW."statutory_linked_leave_id" AND existing."statutory_validation_code" = NEW."statutory_validation_code" AND (existing.statutory_linked_leave_id IS NOT NULL AND existing.statutory_validation_code IS NOT NULL) AND (NEW.statutory_linked_leave_id IS NOT NULL AND NEW.statutory_validation_code IS NOT NULL))
       OR (existing."salon_id" = NEW."salon_id" AND existing."entitlement_ledger_entry_id" = NEW."entitlement_ledger_entry_id" AND (existing.entitlement_ledger_entry_id IS NOT NULL) AND (NEW.entitlement_ledger_entry_id IS NOT NULL))
       OR (existing."salon_id" = NEW."salon_id" AND existing."request_id" = NEW."request_id" AND (existing.request_id IS NOT NULL) AND (NEW.request_id IS NOT NULL))
       OR (existing."salon_id" = NEW."salon_id" AND existing."request_id" = NEW."request_id" AND (existing.request_id IS NOT NULL) AND (NEW.request_id IS NOT NULL))
       OR (existing."id" = NEW."id"))
   );
END;


CREATE TRIGGER trg_avsrc_employee_overtime_records_insert_guard
BEFORE INSERT ON "employee_overtime_records"
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "employee_overtime_records" existing
      WHERE existing.salon_id IS NOT NEW.salon_id
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."request_id" = NEW."request_id")
       OR (existing."id" = NEW."id"))
   );

  
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1 FROM "employee_overtime_records" existing
      WHERE existing.rowid = NEW.rowid
   );


  
END;


CREATE TRIGGER trg_avsrc_employee_overtime_records_update_guard
BEFORE UPDATE ON "employee_overtime_records"
WHEN (
  NEW."rowid" IS NOT OLD."rowid"
 OR NEW."salon_id" IS NOT OLD."salon_id"
 OR NEW."request_id" IS NOT OLD."request_id"
 OR NEW."id" IS NOT OLD."id"
)
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "employee_overtime_records" existing
      WHERE existing.rowid <> OLD.rowid
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."request_id" = NEW."request_id")
       OR (existing."id" = NEW."id"))
   );
END;


CREATE TRIGGER trg_avsrc_employee_profiles_insert_guard
BEFORE INSERT ON "employee_profiles"
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "employee_profiles" existing
      WHERE existing.salon_id IS NOT NEW.salon_id
        AND (existing.rowid = NEW.rowid
       OR (existing."id" = NEW."id"))
   );

  

  
END;


CREATE TRIGGER trg_avsrc_employee_profiles_update_guard
BEFORE UPDATE ON "employee_profiles"
WHEN (
  NEW."rowid" IS NOT OLD."rowid"
 OR NEW."id" IS NOT OLD."id"
)
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "employee_profiles" existing
      WHERE existing.rowid <> OLD.rowid
        AND (existing.rowid = NEW.rowid
       OR (existing."id" = NEW."id"))
   );
END;


CREATE TRIGGER trg_avsrc_employee_requests_insert_guard
BEFORE INSERT ON "employee_requests"
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "employee_requests" existing
      WHERE existing.salon_id IS NOT NEW.salon_id
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."idempotency_key" = NEW."idempotency_key")
       OR (existing."request_number" = NEW."request_number")
       OR (existing."id" = NEW."id"))
   );

  

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id
     AND 
    NOT COALESCE(((NEW.request_type = 'overtime' AND NEW.status = 'completed' AND NEW.execution_status = 'completed' AND NEW.source_reference_type = 'overtime' AND NEW.source_reference_id IS NOT NULL)), 0)
    AND EXISTS (
      SELECT 1
        FROM "employee_requests" existing
       WHERE existing.salon_id = NEW.salon_id
         AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."idempotency_key" = NEW."idempotency_key")
       OR (existing."request_number" = NEW."request_number")
       OR (existing."id" = NEW."id"))
         AND COALESCE(((existing.request_type = 'overtime' AND existing.status = 'completed' AND existing.execution_status = 'completed' AND existing.source_reference_type = 'overtime' AND existing.source_reference_id IS NOT NULL)), 0)
    );

  INSERT INTO booking_availability_revisions (
    salon_id, revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   )
     AND 
    NOT COALESCE(((NEW.request_type = 'overtime' AND NEW.status = 'completed' AND NEW.execution_status = 'completed' AND NEW.source_reference_type = 'overtime' AND NEW.source_reference_id IS NOT NULL)), 0)
    AND EXISTS (
      SELECT 1
        FROM "employee_requests" existing
       WHERE existing.salon_id = NEW.salon_id
         AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."idempotency_key" = NEW."idempotency_key")
       OR (existing."request_number" = NEW."request_number")
       OR (existing."id" = NEW."id"))
         AND COALESCE(((existing.request_type = 'overtime' AND existing.status = 'completed' AND existing.execution_status = 'completed' AND existing.source_reference_type = 'overtime' AND existing.source_reference_id IS NOT NULL)), 0)
    );
  
END;


CREATE TRIGGER trg_avsrc_employee_requests_update_guard
BEFORE UPDATE ON "employee_requests"
WHEN (
  NEW."rowid" IS NOT OLD."rowid"
 OR NEW."salon_id" IS NOT OLD."salon_id"
 OR NEW."idempotency_key" IS NOT OLD."idempotency_key"
 OR NEW."request_number" IS NOT OLD."request_number"
 OR NEW."id" IS NOT OLD."id"
)
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "employee_requests" existing
      WHERE existing.rowid <> OLD.rowid
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."idempotency_key" = NEW."idempotency_key")
       OR (existing."request_number" = NEW."request_number")
       OR (existing."id" = NEW."id"))
   );
END;


CREATE TRIGGER trg_avsrc_employee_weekly_rest_rescheduling_insert_guard
BEFORE INSERT ON "employee_weekly_rest_rescheduling"
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "employee_weekly_rest_rescheduling" existing
      WHERE existing.salon_id IS NOT NEW.salon_id
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."replacement_rest_date" = NEW."replacement_rest_date" AND (existing.status = 'active') AND (NEW.status = 'active'))
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."original_rest_date" = NEW."original_rest_date" AND (existing.status = 'active') AND (NEW.status = 'active'))
       OR (existing."rest_exception_id" = NEW."rest_exception_id")
       OR (existing."work_exception_id" = NEW."work_exception_id")
       OR (existing."id" = NEW."id"))
   );

  

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id
     AND 
    NOT COALESCE(((NEW.status = 'active')), 0)
    AND EXISTS (
      SELECT 1
        FROM "employee_weekly_rest_rescheduling" existing
       WHERE existing.salon_id = NEW.salon_id
         AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."replacement_rest_date" = NEW."replacement_rest_date" AND (existing.status = 'active') AND (NEW.status = 'active'))
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."original_rest_date" = NEW."original_rest_date" AND (existing.status = 'active') AND (NEW.status = 'active'))
       OR (existing."rest_exception_id" = NEW."rest_exception_id")
       OR (existing."work_exception_id" = NEW."work_exception_id")
       OR (existing."id" = NEW."id"))
         AND COALESCE(((existing.status = 'active')), 0)
    );

  INSERT INTO booking_availability_revisions (
    salon_id, revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   )
     AND 
    NOT COALESCE(((NEW.status = 'active')), 0)
    AND EXISTS (
      SELECT 1
        FROM "employee_weekly_rest_rescheduling" existing
       WHERE existing.salon_id = NEW.salon_id
         AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."replacement_rest_date" = NEW."replacement_rest_date" AND (existing.status = 'active') AND (NEW.status = 'active'))
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."original_rest_date" = NEW."original_rest_date" AND (existing.status = 'active') AND (NEW.status = 'active'))
       OR (existing."rest_exception_id" = NEW."rest_exception_id")
       OR (existing."work_exception_id" = NEW."work_exception_id")
       OR (existing."id" = NEW."id"))
         AND COALESCE(((existing.status = 'active')), 0)
    );
  
END;


CREATE TRIGGER trg_avsrc_employee_weekly_rest_rescheduling_update_guard
BEFORE UPDATE ON "employee_weekly_rest_rescheduling"
WHEN (
  NEW."rowid" IS NOT OLD."rowid"
 OR NEW."salon_id" IS NOT OLD."salon_id"
 OR NEW."employee_id" IS NOT OLD."employee_id"
 OR NEW."replacement_rest_date" IS NOT OLD."replacement_rest_date"
 OR NEW."status" IS NOT OLD."status"
 OR NEW."original_rest_date" IS NOT OLD."original_rest_date"
 OR NEW."rest_exception_id" IS NOT OLD."rest_exception_id"
 OR NEW."work_exception_id" IS NOT OLD."work_exception_id"
 OR NEW."id" IS NOT OLD."id"
)
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "employee_weekly_rest_rescheduling" existing
      WHERE existing.rowid <> OLD.rowid
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."replacement_rest_date" = NEW."replacement_rest_date" AND (existing.status = 'active') AND (NEW.status = 'active'))
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."original_rest_date" = NEW."original_rest_date" AND (existing.status = 'active') AND (NEW.status = 'active'))
       OR (existing."rest_exception_id" = NEW."rest_exception_id")
       OR (existing."work_exception_id" = NEW."work_exception_id")
       OR (existing."id" = NEW."id"))
   );
END;


CREATE TRIGGER trg_avsrc_employee_weekly_rest_work_assignments_insert_guard
BEFORE INSERT ON "employee_weekly_rest_work_assignments"
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "employee_weekly_rest_work_assignments" existing
      WHERE existing.salon_id IS NOT NEW.salon_id
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."rest_date" = NEW."rest_date" AND (existing.status IN ('assigned','completed')) AND (NEW.status IN ('assigned','completed')))
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."rest_date" = NEW."rest_date" AND (existing.status = 'assigned') AND (NEW.status = 'assigned'))
       OR (existing."id" = NEW."id"))
   );

  

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id
     AND 
    NOT COALESCE(((NEW.status IN ('assigned','completed'))), 0)
    AND EXISTS (
      SELECT 1
        FROM "employee_weekly_rest_work_assignments" existing
       WHERE existing.salon_id = NEW.salon_id
         AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."rest_date" = NEW."rest_date" AND (existing.status IN ('assigned','completed')) AND (NEW.status IN ('assigned','completed')))
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."rest_date" = NEW."rest_date" AND (existing.status = 'assigned') AND (NEW.status = 'assigned'))
       OR (existing."id" = NEW."id"))
         AND COALESCE(((existing.status IN ('assigned','completed'))), 0)
    );

  INSERT INTO booking_availability_revisions (
    salon_id, revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   )
     AND 
    NOT COALESCE(((NEW.status IN ('assigned','completed'))), 0)
    AND EXISTS (
      SELECT 1
        FROM "employee_weekly_rest_work_assignments" existing
       WHERE existing.salon_id = NEW.salon_id
         AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."rest_date" = NEW."rest_date" AND (existing.status IN ('assigned','completed')) AND (NEW.status IN ('assigned','completed')))
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."rest_date" = NEW."rest_date" AND (existing.status = 'assigned') AND (NEW.status = 'assigned'))
       OR (existing."id" = NEW."id"))
         AND COALESCE(((existing.status IN ('assigned','completed'))), 0)
    );
  
END;


CREATE TRIGGER trg_avsrc_employee_weekly_rest_work_assignments_update_guard
BEFORE UPDATE ON "employee_weekly_rest_work_assignments"
WHEN (
  NEW."rowid" IS NOT OLD."rowid"
 OR NEW."salon_id" IS NOT OLD."salon_id"
 OR NEW."employee_id" IS NOT OLD."employee_id"
 OR NEW."rest_date" IS NOT OLD."rest_date"
 OR NEW."status" IS NOT OLD."status"
 OR NEW."id" IS NOT OLD."id"
)
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "employee_weekly_rest_work_assignments" existing
      WHERE existing.rowid <> OLD.rowid
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."rest_date" = NEW."rest_date" AND (existing.status IN ('assigned','completed')) AND (NEW.status IN ('assigned','completed')))
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."rest_date" = NEW."rest_date" AND (existing.status = 'assigned') AND (NEW.status = 'assigned'))
       OR (existing."id" = NEW."id"))
   );
END;


CREATE TRIGGER trg_avsrc_hr_schedule_exceptions_insert_guard
BEFORE INSERT ON "hr_schedule_exceptions"
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "hr_schedule_exceptions" existing
      WHERE existing.salon_id IS NOT NEW.salon_id
        AND (existing.rowid = NEW.rowid
       OR (existing."id" = NEW."id"))
   );

  

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id
     AND 
    NOT COALESCE(((NEW.status IN ('approved','active') AND (NEW.exception_type = 'off' OR NEW.enabled = 1))), 0)
    AND EXISTS (
      SELECT 1
        FROM "hr_schedule_exceptions" existing
       WHERE existing.salon_id = NEW.salon_id
         AND (existing.rowid = NEW.rowid
       OR (existing."id" = NEW."id"))
         AND COALESCE(((existing.status IN ('approved','active') AND (existing.exception_type = 'off' OR existing.enabled = 1))), 0)
    );

  INSERT INTO booking_availability_revisions (
    salon_id, revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   )
     AND 
    NOT COALESCE(((NEW.status IN ('approved','active') AND (NEW.exception_type = 'off' OR NEW.enabled = 1))), 0)
    AND EXISTS (
      SELECT 1
        FROM "hr_schedule_exceptions" existing
       WHERE existing.salon_id = NEW.salon_id
         AND (existing.rowid = NEW.rowid
       OR (existing."id" = NEW."id"))
         AND COALESCE(((existing.status IN ('approved','active') AND (existing.exception_type = 'off' OR existing.enabled = 1))), 0)
    );
  
END;


CREATE TRIGGER trg_avsrc_hr_schedule_exceptions_update_guard
BEFORE UPDATE ON "hr_schedule_exceptions"
WHEN (
  NEW."rowid" IS NOT OLD."rowid"
 OR NEW."id" IS NOT OLD."id"
)
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "hr_schedule_exceptions" existing
      WHERE existing.rowid <> OLD.rowid
        AND (existing.rowid = NEW.rowid
       OR (existing."id" = NEW."id"))
   );
END;


CREATE TRIGGER trg_avsrc_hr_shift_assignments_insert_guard
BEFORE INSERT ON "hr_shift_assignments"
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "hr_shift_assignments" existing
      WHERE existing.salon_id IS NOT NEW.salon_id
        AND (existing.rowid = NEW.rowid
       OR (existing."id" = NEW."id"))
   );

  

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id
     AND 
    NOT COALESCE(((NEW.status = 'published')), 0)
    AND EXISTS (
      SELECT 1
        FROM "hr_shift_assignments" existing
       WHERE existing.salon_id = NEW.salon_id
         AND (existing.rowid = NEW.rowid
       OR (existing."id" = NEW."id"))
         AND COALESCE(((existing.status = 'published')), 0)
    );

  INSERT INTO booking_availability_revisions (
    salon_id, revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   )
     AND 
    NOT COALESCE(((NEW.status = 'published')), 0)
    AND EXISTS (
      SELECT 1
        FROM "hr_shift_assignments" existing
       WHERE existing.salon_id = NEW.salon_id
         AND (existing.rowid = NEW.rowid
       OR (existing."id" = NEW."id"))
         AND COALESCE(((existing.status = 'published')), 0)
    );
  
END;


CREATE TRIGGER trg_avsrc_hr_shift_assignments_update_guard
BEFORE UPDATE ON "hr_shift_assignments"
WHEN (
  NEW."rowid" IS NOT OLD."rowid"
 OR NEW."id" IS NOT OLD."id"
)
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "hr_shift_assignments" existing
      WHERE existing.rowid <> OLD.rowid
        AND (existing.rowid = NEW.rowid
       OR (existing."id" = NEW."id"))
   );
END;


CREATE TRIGGER trg_avsrc_hr_shift_templates_insert_guard
BEFORE INSERT ON "hr_shift_templates"
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "hr_shift_templates" existing
      WHERE existing.salon_id IS NOT NEW.salon_id
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."code" = NEW."code" AND (existing.code IS NOT NULL) AND (NEW.code IS NOT NULL))
       OR (existing."id" = NEW."id"))
   );

  

  
END;


CREATE TRIGGER trg_avsrc_hr_shift_templates_update_guard
BEFORE UPDATE ON "hr_shift_templates"
WHEN (
  NEW."rowid" IS NOT OLD."rowid"
 OR NEW."salon_id" IS NOT OLD."salon_id"
 OR NEW."code" IS NOT OLD."code"
 OR NEW."id" IS NOT OLD."id"
)
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "hr_shift_templates" existing
      WHERE existing.rowid <> OLD.rowid
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."code" = NEW."code" AND (existing.code IS NOT NULL) AND (NEW.code IS NOT NULL))
       OR (existing."id" = NEW."id"))
   );
END;


CREATE TRIGGER trg_avsrc_hr_work_schedules_insert_guard
BEFORE INSERT ON "hr_work_schedules"
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "hr_work_schedules" existing
      WHERE existing.salon_id IS NOT NEW.salon_id
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."weekday" = NEW."weekday" AND COALESCE(existing."start_time", '') = COALESCE(NEW."start_time", '') AND COALESCE(existing."end_time", '') = COALESCE(NEW."end_time", '') AND COALESCE(existing."effective_from", '') = COALESCE(NEW."effective_from", ''))
       OR (existing."id" = NEW."id"))
   );

  

  
END;


CREATE TRIGGER trg_avsrc_hr_work_schedules_update_guard
BEFORE UPDATE ON "hr_work_schedules"
WHEN (
  NEW."rowid" IS NOT OLD."rowid"
 OR NEW."salon_id" IS NOT OLD."salon_id"
 OR NEW."employee_id" IS NOT OLD."employee_id"
 OR NEW."weekday" IS NOT OLD."weekday"
 OR NEW."start_time" IS NOT OLD."start_time"
 OR NEW."end_time" IS NOT OLD."end_time"
 OR NEW."effective_from" IS NOT OLD."effective_from"
 OR NEW."id" IS NOT OLD."id"
)
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "hr_work_schedules" existing
      WHERE existing.rowid <> OLD.rowid
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."employee_id" = NEW."employee_id" AND existing."weekday" = NEW."weekday" AND COALESCE(existing."start_time", '') = COALESCE(NEW."start_time", '') AND COALESCE(existing."end_time", '') = COALESCE(NEW."end_time", '') AND COALESCE(existing."effective_from", '') = COALESCE(NEW."effective_from", ''))
       OR (existing."id" = NEW."id"))
   );
END;


CREATE TRIGGER trg_avsrc_services_insert_guard
BEFORE INSERT ON "services"
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "services" existing
      WHERE existing.salon_id IS NOT NEW.salon_id
        AND (existing.rowid = NEW.rowid
       OR (existing."id" = NEW."id"))
   );

  

  
END;


CREATE TRIGGER trg_avsrc_services_update_guard
BEFORE UPDATE ON "services"
WHEN (
  NEW."rowid" IS NOT OLD."rowid"
 OR NEW."id" IS NOT OLD."id"
)
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "services" existing
      WHERE existing.rowid <> OLD.rowid
        AND (existing.rowid = NEW.rowid
       OR (existing."id" = NEW."id"))
   );
END;


CREATE TRIGGER trg_avsrc_staff_insert_guard
BEFORE INSERT ON "staff"
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "staff" existing
      WHERE existing.salon_id IS NOT NEW.salon_id
        AND (existing.rowid = NEW.rowid
       OR (existing."id" = NEW."id"))
   );

  

  
END;


CREATE TRIGGER trg_avsrc_staff_update_guard
BEFORE UPDATE ON "staff"
WHEN (
  NEW."rowid" IS NOT OLD."rowid"
 OR NEW."id" IS NOT OLD."id"
)
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "staff" existing
      WHERE existing.rowid <> OLD.rowid
        AND (existing.rowid = NEW.rowid
       OR (existing."id" = NEW."id"))
   );
END;


CREATE TRIGGER trg_avsrc_staff_services_insert_guard
BEFORE INSERT ON "staff_services"
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "staff_services" existing
      WHERE existing.salon_id IS NOT NEW.salon_id
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."staff_id" = NEW."staff_id" AND existing."service_id" = NEW."service_id"))
   );

  

  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id
     AND 
    NOT COALESCE(((NEW.active = 1)), 0)
    AND EXISTS (
      SELECT 1
        FROM "staff_services" existing
       WHERE existing.salon_id = NEW.salon_id
         AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."staff_id" = NEW."staff_id" AND existing."service_id" = NEW."service_id"))
         AND COALESCE(((existing.active = 1)), 0)
    );

  INSERT INTO booking_availability_revisions (
    salon_id, revision
  )
  SELECT NEW.salon_id, 1
   WHERE NOT EXISTS (
     SELECT 1
       FROM booking_availability_revisions
      WHERE salon_id = NEW.salon_id
   )
     AND 
    NOT COALESCE(((NEW.active = 1)), 0)
    AND EXISTS (
      SELECT 1
        FROM "staff_services" existing
       WHERE existing.salon_id = NEW.salon_id
         AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."staff_id" = NEW."staff_id" AND existing."service_id" = NEW."service_id"))
         AND COALESCE(((existing.active = 1)), 0)
    );
  
END;


CREATE TRIGGER trg_avsrc_staff_services_update_guard
BEFORE UPDATE ON "staff_services"
WHEN (
  NEW."rowid" IS NOT OLD."rowid"
 OR NEW."salon_id" IS NOT OLD."salon_id"
 OR NEW."staff_id" IS NOT OLD."staff_id"
 OR NEW."service_id" IS NOT OLD."service_id"
)
BEGIN
  SELECT RAISE(ABORT, 'booking_authority_source_conflict')
   WHERE EXISTS (
     SELECT 1
       FROM "staff_services" existing
      WHERE existing.rowid <> OLD.rowid
        AND (existing.rowid = NEW.rowid
       OR (existing."salon_id" = NEW."salon_id" AND existing."staff_id" = NEW."staff_id" AND existing."service_id" = NEW."service_id"))
   );
END;


CREATE TRIGGER trg_avsrc_overtime_revocation_no_replacement
BEFORE INSERT ON employee_overtime_booking_revocations
WHEN EXISTS (
  SELECT 1
    FROM employee_overtime_booking_revocations existing
   WHERE existing.rowid = NEW.rowid
      OR (
        existing.salon_id = NEW.salon_id
        AND existing.overtime_record_id = NEW.overtime_record_id
      )
)
BEGIN
  SELECT RAISE(
    ABORT,
    'overtime_booking_revocation_is_immutable'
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
      NOT COALESCE((OLD.request_type = 'overtime' AND OLD.status = 'completed' AND OLD.execution_status = 'completed' AND OLD.source_reference_type = 'overtime' AND OLD.source_reference_id IS NOT NULL), 0)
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
      NOT COALESCE((OLD.request_type = 'overtime' AND OLD.status = 'completed' AND OLD.execution_status = 'completed' AND OLD.source_reference_type = 'overtime' AND OLD.source_reference_id IS NOT NULL), 0)
      OR NEW.salon_id IS NOT OLD.salon_id
    ));
END;
