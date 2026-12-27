CREATE TRIGGER payroll_historical_wage_approval_guard
BEFORE UPDATE OF status ON payroll_entries
WHEN OLD.status IN ('draft', 'reviewed')
 AND NEW.status IN ('approved', 'paid')
 AND (
   EXISTS (
     SELECT 1
       FROM payroll_historical_settings h
      WHERE h.salon_id = NEW.salon_id
        AND h.employee_id = NEW.employee_id
        AND h.payroll_month = NEW.payroll_month
   )
   OR COALESCE(NEW.wage_source_updated_at, '')
      LIKE '["historical-wage-v1",%'
 )
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1
      FROM payroll_historical_settings h
      JOIN employee_employment e
        ON e.salon_id = h.salon_id
       AND e.employee_id = h.employee_id
     WHERE h.salon_id = NEW.salon_id
       AND h.employee_id = NEW.employee_id
       AND h.payroll_month = NEW.payroll_month
       AND e.updated_at IS NOT NULL
       AND length(trim(e.updated_at)) > 0
       AND NEW.wage_source_updated_at = json_array(
         'historical-wage-v1',
         h.payroll_month,
         h.revision,
         trim(e.updated_at)
       )
  )
  THEN RAISE(ABORT, 'payroll_historical_revision_invalid')
  END;
END;

CREATE TRIGGER payroll_historical_wage_insert_guard
BEFORE INSERT ON payroll_entries
WHEN NEW.status IN ('approved', 'paid')
 AND (
   EXISTS (
     SELECT 1
       FROM payroll_historical_settings h
      WHERE h.salon_id = NEW.salon_id
        AND h.employee_id = NEW.employee_id
        AND h.payroll_month = NEW.payroll_month
   )
   OR COALESCE(NEW.wage_source_updated_at, '')
      LIKE '["historical-wage-v1",%'
 )
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1
      FROM payroll_historical_settings h
      JOIN employee_employment e
        ON e.salon_id = h.salon_id
       AND e.employee_id = h.employee_id
     WHERE h.salon_id = NEW.salon_id
       AND h.employee_id = NEW.employee_id
       AND h.payroll_month = NEW.payroll_month
       AND e.updated_at IS NOT NULL
       AND length(trim(e.updated_at)) > 0
       AND NEW.wage_source_updated_at = json_array(
         'historical-wage-v1',
         h.payroll_month,
         h.revision,
         trim(e.updated_at)
       )
  )
  THEN RAISE(ABORT, 'payroll_historical_revision_invalid')
  END;
END;