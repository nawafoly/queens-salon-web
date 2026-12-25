ALTER TABLE employee_employment ADD COLUMN payroll_eligible INTEGER NOT NULL DEFAULT 1 CHECK (payroll_eligible IN (0, 1));
