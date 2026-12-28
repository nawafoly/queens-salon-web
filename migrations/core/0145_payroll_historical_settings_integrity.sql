-- Historical payroll settings integrity.
-- Preserve revision evidence and reject unsafe financial values.

CREATE TRIGGER payroll_historical_settings_audit_insert_guard
BEFORE INSERT ON payroll_historical_settings_audit
BEGIN
    SELECT CASE WHEN EXISTS (
        SELECT 1
        FROM payroll_historical_settings_audit a
        WHERE (
            a.salon_id = NEW.salon_id
            AND a.employee_id = NEW.employee_id
            AND a.payroll_month = NEW.payroll_month
            AND a.revision = NEW.revision
        )
        OR a.rowid = NEW.rowid
    )
    THEN RAISE(ABORT, 'payroll_historical_audit_immutable')
    END;

    SELECT CASE WHEN NOT EXISTS (
        SELECT 1
        FROM payroll_historical_settings h
        WHERE h.salon_id = NEW.salon_id
          AND h.employee_id = NEW.employee_id
          AND h.payroll_month = NEW.payroll_month
          AND h.revision = NEW.revision
          AND h.base_salary_halalas = NEW.base_salary_halalas
          AND h.housing_allowance_halalas = NEW.housing_allowance_halalas
          AND h.transportation_allowance_halalas = NEW.transportation_allowance_halalas
          AND h.other_allowances_halalas = NEW.other_allowances_halalas
          AND h.correction_reason = NEW.correction_reason
          AND (
              (
                  h.revision = 1
                  AND NEW.operation = 'created'
                  AND NEW.actor_uid = h.created_by_uid
                  AND NEW.recorded_at = h.created_at
              )
              OR (
                  h.revision > 1
                  AND NEW.operation = 'updated'
                  AND NEW.actor_uid = h.updated_by_uid
                  AND NEW.recorded_at = h.updated_at
              )
          )
    )
    THEN RAISE(ABORT, 'payroll_historical_audit_immutable')
    END;
END;

CREATE TRIGGER payroll_historical_settings_insert_integrity
BEFORE INSERT ON payroll_historical_settings
BEGIN
    SELECT CASE WHEN
        substr(NEW.payroll_month, 1, 4) = '0000'
        OR length(trim(NEW.correction_reason)) > 1000
        OR NEW.base_salary_halalas > 9007199254740991
        OR NEW.housing_allowance_halalas > 9007199254740991
        OR NEW.transportation_allowance_halalas > 9007199254740991
        OR NEW.other_allowances_halalas > 9007199254740991
        OR (
            NEW.base_salary_halalas
            + NEW.housing_allowance_halalas
            + NEW.transportation_allowance_halalas
            + NEW.other_allowances_halalas
        ) > 9007199254740991
    THEN RAISE(ABORT, 'payroll_historical_settings_invalid')
    END;
END;

CREATE TRIGGER payroll_historical_settings_update_integrity
BEFORE UPDATE ON payroll_historical_settings
BEGIN
    SELECT CASE WHEN
        substr(NEW.payroll_month, 1, 4) = '0000'
        OR length(trim(NEW.correction_reason)) > 1000
        OR NEW.revision > 9007199254740991
        OR NEW.base_salary_halalas > 9007199254740991
        OR NEW.housing_allowance_halalas > 9007199254740991
        OR NEW.transportation_allowance_halalas > 9007199254740991
        OR NEW.other_allowances_halalas > 9007199254740991
        OR (
            NEW.base_salary_halalas
            + NEW.housing_allowance_halalas
            + NEW.transportation_allowance_halalas
            + NEW.other_allowances_halalas
        ) > 9007199254740991
    THEN RAISE(ABORT, 'payroll_historical_settings_invalid')
    END;
END;
