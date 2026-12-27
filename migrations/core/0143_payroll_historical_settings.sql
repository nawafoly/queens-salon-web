-- MALIKAT V7.7-A2
-- Month-specific historical payroll settings.
-- Does not modify employee employment master data.

CREATE TABLE payroll_historical_settings (
    salon_id TEXT NOT NULL,
    employee_id TEXT NOT NULL,
    payroll_month TEXT NOT NULL,

    base_salary_halalas INTEGER NOT NULL
        CHECK (
            typeof(base_salary_halalas) = 'integer'
            AND base_salary_halalas > 0
        ),

    housing_allowance_halalas INTEGER NOT NULL DEFAULT 0
        CHECK (
            typeof(housing_allowance_halalas) = 'integer'
            AND housing_allowance_halalas >= 0
        ),

    transportation_allowance_halalas INTEGER NOT NULL DEFAULT 0
        CHECK (
            typeof(transportation_allowance_halalas) = 'integer'
            AND transportation_allowance_halalas >= 0
        ),

    other_allowances_halalas INTEGER NOT NULL DEFAULT 0
        CHECK (
            typeof(other_allowances_halalas) = 'integer'
            AND other_allowances_halalas >= 0
        ),

    correction_reason TEXT NOT NULL
        CHECK (length(trim(correction_reason)) >= 5),

    revision INTEGER NOT NULL DEFAULT 1
        CHECK (
            typeof(revision) = 'integer'
            AND revision >= 1
        ),

    created_by_uid TEXT NOT NULL,
    updated_by_uid TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,

    PRIMARY KEY (
        salon_id,
        employee_id,
        payroll_month
    ),

    CHECK (
        length(payroll_month) = 7
        AND payroll_month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'
        AND substr(payroll_month, 6, 2) BETWEEN '01' AND '12'
    )
);

CREATE TRIGGER payroll_historical_settings_insert_guard
BEFORE INSERT ON payroll_historical_settings
BEGIN
    SELECT CASE WHEN NOT EXISTS (
        SELECT 1
        FROM employee_employment e
        WHERE e.salon_id = NEW.salon_id
          AND e.employee_id = NEW.employee_id
    )
    THEN RAISE(ABORT, 'payroll_historical_employee_missing')
    END;

    SELECT CASE WHEN EXISTS (
        SELECT 1
        FROM payroll_entries p
        WHERE p.salon_id = NEW.salon_id
          AND p.employee_id = NEW.employee_id
          AND p.payroll_month = NEW.payroll_month
          AND p.status NOT IN ('draft', 'reviewed')
    )
    THEN RAISE(ABORT, 'payroll_historical_settings_locked')
    END;

    SELECT CASE WHEN NEW.revision <> 1
    THEN RAISE(ABORT, 'payroll_historical_revision_invalid')
    END;
END;

CREATE TRIGGER payroll_historical_settings_update_guard
BEFORE UPDATE ON payroll_historical_settings
BEGIN
    SELECT CASE WHEN
        NEW.salon_id <> OLD.salon_id
        OR NEW.employee_id <> OLD.employee_id
        OR NEW.payroll_month <> OLD.payroll_month
        OR NEW.created_at <> OLD.created_at
        OR NEW.created_by_uid <> OLD.created_by_uid
    THEN RAISE(ABORT, 'payroll_historical_identity_immutable')
    END;

    SELECT CASE WHEN EXISTS (
        SELECT 1
        FROM payroll_entries p
        WHERE p.salon_id = OLD.salon_id
          AND p.employee_id = OLD.employee_id
          AND p.payroll_month = OLD.payroll_month
          AND p.status NOT IN ('draft', 'reviewed')
    )
    THEN RAISE(ABORT, 'payroll_historical_settings_locked')
    END;

    SELECT CASE WHEN NEW.revision <> OLD.revision + 1
    THEN RAISE(ABORT, 'payroll_historical_revision_invalid')
    END;
END;

CREATE TRIGGER payroll_historical_settings_delete_guard
BEFORE DELETE ON payroll_historical_settings
BEGIN
    SELECT RAISE(
        ABORT,
        'payroll_historical_settings_delete_forbidden'
    );
END;

-- Immutable historical payroll settings revision ledger.

CREATE TABLE payroll_historical_settings_audit (
    salon_id TEXT NOT NULL,
    employee_id TEXT NOT NULL,
    payroll_month TEXT NOT NULL,
    revision INTEGER NOT NULL,
    operation TEXT NOT NULL
        CHECK (operation IN ('created', 'updated')),

    base_salary_halalas INTEGER NOT NULL,
    housing_allowance_halalas INTEGER NOT NULL,
    transportation_allowance_halalas INTEGER NOT NULL,
    other_allowances_halalas INTEGER NOT NULL,

    correction_reason TEXT NOT NULL,
    actor_uid TEXT NOT NULL,
    recorded_at TEXT NOT NULL,

    PRIMARY KEY (
        salon_id,
        employee_id,
        payroll_month,
        revision
    )
);

CREATE TRIGGER payroll_historical_settings_audit_insert
AFTER INSERT ON payroll_historical_settings
BEGIN
    INSERT INTO payroll_historical_settings_audit (
        salon_id,
        employee_id,
        payroll_month,
        revision,
        operation,
        base_salary_halalas,
        housing_allowance_halalas,
        transportation_allowance_halalas,
        other_allowances_halalas,
        correction_reason,
        actor_uid,
        recorded_at
    ) VALUES (
        NEW.salon_id,
        NEW.employee_id,
        NEW.payroll_month,
        NEW.revision,
        'created',
        NEW.base_salary_halalas,
        NEW.housing_allowance_halalas,
        NEW.transportation_allowance_halalas,
        NEW.other_allowances_halalas,
        NEW.correction_reason,
        NEW.created_by_uid,
        NEW.created_at
    );
END;

CREATE TRIGGER payroll_historical_settings_audit_update
AFTER UPDATE ON payroll_historical_settings
BEGIN
    INSERT INTO payroll_historical_settings_audit (
        salon_id,
        employee_id,
        payroll_month,
        revision,
        operation,
        base_salary_halalas,
        housing_allowance_halalas,
        transportation_allowance_halalas,
        other_allowances_halalas,
        correction_reason,
        actor_uid,
        recorded_at
    ) VALUES (
        NEW.salon_id,
        NEW.employee_id,
        NEW.payroll_month,
        NEW.revision,
        'updated',
        NEW.base_salary_halalas,
        NEW.housing_allowance_halalas,
        NEW.transportation_allowance_halalas,
        NEW.other_allowances_halalas,
        NEW.correction_reason,
        NEW.updated_by_uid,
        NEW.updated_at
    );
END;

CREATE TRIGGER payroll_historical_settings_audit_no_update
BEFORE UPDATE ON payroll_historical_settings_audit
BEGIN
    SELECT RAISE(ABORT, 'payroll_historical_audit_immutable');
END;

CREATE TRIGGER payroll_historical_settings_audit_no_delete
BEFORE DELETE ON payroll_historical_settings_audit
BEGIN
    SELECT RAISE(ABORT, 'payroll_historical_audit_immutable');
END;
