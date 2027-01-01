CREATE TABLE employee_identity_corrections (
  salon_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  old_name TEXT NOT NULL,
  new_name TEXT NOT NULL CHECK (new_name <> old_name),
  old_revision TEXT NOT NULL,
  new_revision TEXT NOT NULL CHECK (new_revision <> old_revision),
  actor_uid TEXT NOT NULL CHECK(length(trim(actor_uid)) > 0),
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 5 AND 500),
  evidence_ref TEXT NOT NULL CHECK(length(trim(evidence_ref)) BETWEEN 3 AND 120),
  PRIMARY KEY(salon_id, employee_id, old_revision)
);

CREATE TRIGGER employee_correction_current BEFORE INSERT ON employee_identity_corrections
WHEN NOT EXISTS (
  SELECT 1 FROM employee_profiles WHERE salon_id=NEW.salon_id AND id=NEW.employee_id
  AND updated_at=NEW.old_revision AND name=NEW.old_name
)
BEGIN
  SELECT RAISE(ABORT,'employee_changed');
END;

CREATE TRIGGER employee_correction_no_update BEFORE UPDATE ON employee_identity_corrections
BEGIN
  SELECT RAISE(ABORT,'immutable_identity_history');
END;

CREATE TRIGGER employee_correction_no_delete BEFORE DELETE ON employee_identity_corrections
BEGIN
  SELECT RAISE(ABORT,'immutable_identity_history');
END;

CREATE TRIGGER employee_payroll_identity_guard
BEFORE UPDATE OF name, firebase_uid ON employee_profiles
WHEN (NEW.name IS NOT OLD.name OR NEW.firebase_uid IS NOT OLD.firebase_uid)
 AND EXISTS (SELECT 1 FROM payroll_entries WHERE salon_id=OLD.salon_id AND employee_id=OLD.id)
BEGIN
  SELECT CASE WHEN length(trim(coalesce(OLD.firebase_uid,'')))>0
    AND length(trim(coalesce(NEW.firebase_uid,'')))>0 AND OLD.firebase_uid IS NOT NEW.firebase_uid
    THEN RAISE(ABORT,'employee_account_replacement_blocked') END;
  SELECT CASE WHEN OLD.name IS NOT NEW.name AND (
    OLD.firebase_uid IS NOT NEW.firebase_uid OR NOT EXISTS (
      SELECT 1 FROM employee_identity_corrections WHERE salon_id=OLD.salon_id AND employee_id=OLD.id
       AND old_revision=OLD.updated_at AND new_revision=NEW.updated_at
       AND old_name=OLD.name AND new_name=NEW.name
    )
  ) THEN RAISE(ABORT,'employee_identity_correction_required') END;
END;
