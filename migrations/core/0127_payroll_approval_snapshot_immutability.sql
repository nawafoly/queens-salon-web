-- Preserve historical payroll approval evidence.
CREATE TRIGGER trg_payroll_approval_snapshot_no_update
BEFORE UPDATE ON payroll_approval_snapshots
BEGIN
  SELECT RAISE(ABORT, 'payroll_approval_snapshot_immutable');
END;

CREATE TRIGGER trg_payroll_approval_snapshot_no_delete
BEFORE DELETE ON payroll_approval_snapshots
BEGIN
  SELECT RAISE(ABORT, 'payroll_approval_snapshot_immutable');
END;

CREATE TRIGGER trg_payroll_approval_snapshot_no_replace
BEFORE INSERT ON payroll_approval_snapshots
WHEN EXISTS (
  SELECT 1 FROM payroll_approval_snapshots s
  WHERE s.id = NEW.id OR (
    s.salon_id = NEW.salon_id
    AND s.payroll_entry_id = NEW.payroll_entry_id
    AND s.approval_version = NEW.approval_version
  )
 )
BEGIN
  SELECT RAISE(ABORT, 'payroll_approval_snapshot_duplicate');
END;
