-- No automatic assignments. Only reviewed, locked history can be attributed.
CREATE TABLE payroll_attributions (
  salon_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  recorded_employee_id TEXT NOT NULL,
  beneficiary_id TEXT NOT NULL,
  payroll_month TEXT NOT NULL,
  snapshot_id TEXT NOT NULL,
  actor_uid TEXT NOT NULL CHECK(length(trim(actor_uid))>0),
  evidence_ref TEXT NOT NULL CHECK(length(trim(evidence_ref)) BETWEEN 3 AND 160),
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 5 AND 500),
  recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(salon_id, entry_id),
  UNIQUE(salon_id, beneficiary_id, payroll_month),
  CHECK(recorded_employee_id <> beneficiary_id AND length(trim(beneficiary_id))>0)
);

CREATE TRIGGER payroll_attribution_validate BEFORE INSERT ON payroll_attributions
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM payroll_entries p
    JOIN employee_profiles src ON src.salon_id=p.salon_id AND src.id=p.employee_id
    JOIN employee_profiles dst ON dst.salon_id=p.salon_id AND dst.id=NEW.beneficiary_id
    JOIN payroll_approval_snapshots s ON s.salon_id=p.salon_id AND s.payroll_entry_id=p.id
      AND s.employee_id=p.employee_id AND s.payroll_month=p.payroll_month
    WHERE p.id=NEW.entry_id AND p.salon_id=NEW.salon_id AND p.employee_id<>NEW.beneficiary_id
      AND p.employee_id=NEW.recorded_employee_id AND p.payroll_month=NEW.payroll_month
      AND p.status IN ('approved','paid') AND s.id=NEW.snapshot_id
      AND s.approved_net_halalas=p.net_salary_halalas
      AND s.approval_version=(SELECT MAX(approval_version) FROM payroll_approval_snapshots
        WHERE salon_id=p.salon_id AND payroll_entry_id=p.id)
      AND trim(dst.name)<>''
  ) THEN RAISE(ABORT,'payroll_attribution_invalid') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM payroll_entries WHERE salon_id=NEW.salon_id
      AND employee_id=NEW.beneficiary_id AND payroll_month=NEW.payroll_month
  ) OR EXISTS (
    SELECT 1 FROM payroll_attributions WHERE salon_id=NEW.salon_id AND
      (entry_id=NEW.entry_id OR (beneficiary_id=NEW.beneficiary_id AND payroll_month=NEW.payroll_month))
  ) THEN RAISE(ABORT,'payroll_attribution_conflict') END;
END;
CREATE TRIGGER payroll_attribution_keep BEFORE DELETE ON payroll_attributions
BEGIN SELECT RAISE(ABORT,'payroll_attribution_locked'); END;
CREATE TRIGGER payroll_attribution_lock BEFORE UPDATE ON payroll_attributions
BEGIN SELECT RAISE(ABORT,'payroll_attribution_locked'); END;

-- Protect both the original row and the beneficiary month, including REPLACE.
CREATE TRIGGER payroll_attribution_insert BEFORE INSERT ON payroll_entries
WHEN EXISTS (SELECT 1 FROM payroll_attributions WHERE entry_id=NEW.id OR
  (salon_id=NEW.salon_id AND payroll_month=NEW.payroll_month
   AND NEW.employee_id IN (recorded_employee_id,beneficiary_id)))
BEGIN SELECT RAISE(ABORT,'payroll_attribution_conflict'); END;
CREATE TRIGGER payroll_attribution_change BEFORE UPDATE ON payroll_entries
WHEN EXISTS (SELECT 1 FROM payroll_attributions WHERE entry_id IN (OLD.id,NEW.id) OR
  (salon_id=NEW.salon_id AND payroll_month=NEW.payroll_month
   AND NEW.employee_id IN (recorded_employee_id,beneficiary_id)))
BEGIN SELECT RAISE(ABORT,'payroll_attribution_locked'); END;
CREATE TRIGGER payroll_attribution_delete BEFORE DELETE ON payroll_entries
WHEN EXISTS (SELECT 1 FROM payroll_attributions WHERE entry_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'payroll_attribution_locked'); END;
CREATE TRIGGER payroll_attribution_snapshot BEFORE INSERT ON payroll_approval_snapshots
WHEN EXISTS (SELECT 1 FROM payroll_attributions WHERE entry_id=NEW.payroll_entry_id OR snapshot_id=NEW.id)
BEGIN SELECT RAISE(ABORT,'payroll_attribution_locked'); END;
CREATE TRIGGER payroll_attribution_profile BEFORE UPDATE OF id,salon_id,firebase_uid ON employee_profiles
WHEN (NEW.id IS NOT OLD.id OR NEW.salon_id IS NOT OLD.salon_id OR
  (nullif(OLD.firebase_uid,'') IS NOT NULL AND NEW.firebase_uid IS NOT OLD.firebase_uid))
  AND EXISTS (SELECT 1 FROM payroll_attributions WHERE salon_id=OLD.salon_id AND beneficiary_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'payroll_attribution_locked'); END;
CREATE TRIGGER payroll_attribution_profile_keep BEFORE DELETE ON employee_profiles
WHEN EXISTS (SELECT 1 FROM payroll_attributions WHERE salon_id=OLD.salon_id AND beneficiary_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'payroll_attribution_locked'); END;

-- Mirror the historical link guards for profiles with attributed payroll only.
CREATE VIEW payroll_attributed_employees AS
SELECT salon_id,beneficiary_id AS employee_id FROM payroll_attributions;

CREATE TRIGGER attributed_link_keep_history BEFORE DELETE ON user_employee_links
WHEN EXISTS (SELECT 1 FROM payroll_attributed_employees WHERE salon_id=OLD.salon_id AND employee_id=OLD.employee_id)
BEGIN
  SELECT RAISE(ABORT,'payroll_identity_link_conflict');
END;

CREATE TRIGGER attributed_link_status_guard BEFORE UPDATE OF link_status ON user_employee_links
WHEN NEW.link_status='pending' AND OLD.link_status IN ('active','unlinked')
 AND EXISTS (SELECT 1 FROM payroll_attributed_employees WHERE salon_id=OLD.salon_id AND employee_id=OLD.employee_id)
BEGIN
  SELECT RAISE(ABORT,'payroll_identity_link_conflict');
END;

CREATE TRIGGER attributed_account_uid_guard BEFORE UPDATE OF firebase_uid ON app_users
WHEN OLD.firebase_uid IS NOT NEW.firebase_uid AND NULLIF(OLD.firebase_uid,'') IS NOT NULL
 AND EXISTS (
   SELECT 1 FROM payroll_attributed_employees p WHERE p.salon_id=OLD.salon_id AND (
     EXISTS (SELECT 1 FROM user_employee_links l WHERE l.salon_id=p.salon_id
       AND l.employee_id=p.employee_id AND l.user_id=OLD.id AND l.link_status IN ('active','unlinked'))
     OR EXISTS (SELECT 1 FROM employee_profiles e WHERE e.salon_id=p.salon_id
       AND e.id=p.employee_id AND e.firebase_uid=OLD.firebase_uid)
   )
 )
BEGIN
  SELECT RAISE(ABORT,'payroll_identity_link_conflict');
END;

CREATE TRIGGER attributed_link_insert BEFORE INSERT ON user_employee_links
WHEN NEW.link_status='active' AND (
EXISTS (
  SELECT 1 FROM user_employee_links prior
  WHERE prior.salon_id=NEW.salon_id AND prior.link_status IN ('active','unlinked')
    AND ((prior.user_id=NEW.user_id AND prior.employee_id<>NEW.employee_id)
      OR (prior.employee_id=NEW.employee_id AND prior.user_id<>NEW.user_id))
    AND EXISTS (SELECT 1 FROM payroll_attributed_employees p WHERE p.salon_id=NEW.salon_id
      AND p.employee_id IN (prior.employee_id, NEW.employee_id))
) OR EXISTS (
  SELECT 1 FROM employee_profiles e JOIN app_users a ON a.salon_id=e.salon_id
  WHERE e.salon_id=NEW.salon_id AND a.id=NEW.user_id
    AND NULLIF(e.firebase_uid,'') IS NOT NULL
    AND ((e.id=NEW.employee_id AND e.firebase_uid IS NOT a.firebase_uid)
      OR (e.id<>NEW.employee_id AND e.firebase_uid=a.firebase_uid))
    AND EXISTS (SELECT 1 FROM payroll_attributed_employees p WHERE p.salon_id=e.salon_id
      AND p.employee_id IN (e.id,NEW.employee_id))
)
)
BEGIN
  SELECT RAISE(ABORT,'payroll_identity_link_conflict');
END;

CREATE TRIGGER attributed_link_activate BEFORE UPDATE OF link_status ON user_employee_links
WHEN NEW.link_status='active' AND (
EXISTS (
  SELECT 1 FROM user_employee_links prior
  WHERE prior.salon_id=NEW.salon_id AND prior.link_status IN ('active','unlinked')
    AND ((prior.user_id=NEW.user_id AND prior.employee_id<>NEW.employee_id)
      OR (prior.employee_id=NEW.employee_id AND prior.user_id<>NEW.user_id))
    AND EXISTS (SELECT 1 FROM payroll_attributed_employees p WHERE p.salon_id=NEW.salon_id
      AND p.employee_id IN (prior.employee_id, NEW.employee_id))
) OR EXISTS (
  SELECT 1 FROM employee_profiles e JOIN app_users a ON a.salon_id=e.salon_id
  WHERE e.salon_id=NEW.salon_id AND a.id=NEW.user_id
    AND NULLIF(e.firebase_uid,'') IS NOT NULL
    AND ((e.id=NEW.employee_id AND e.firebase_uid IS NOT a.firebase_uid)
      OR (e.id<>NEW.employee_id AND e.firebase_uid=a.firebase_uid))
    AND EXISTS (SELECT 1 FROM payroll_attributed_employees p WHERE p.salon_id=e.salon_id
      AND p.employee_id IN (e.id,NEW.employee_id))
)
)
BEGIN
  SELECT RAISE(ABORT,'payroll_identity_link_conflict');
END;

CREATE TRIGGER attributed_profile_relink_guard BEFORE UPDATE OF firebase_uid ON employee_profiles
WHEN OLD.firebase_uid IS NOT NEW.firebase_uid AND NULLIF(NEW.firebase_uid,'') IS NOT NULL
 AND EXISTS (SELECT 1 FROM payroll_attributed_employees WHERE salon_id=OLD.salon_id AND employee_id=OLD.id)
 AND EXISTS (SELECT 1 FROM user_employee_links l LEFT JOIN app_users a
   ON a.id=l.user_id AND a.salon_id=l.salon_id WHERE l.salon_id=OLD.salon_id
   AND l.employee_id=OLD.id AND l.link_status IN ('active','unlinked')
   AND a.firebase_uid IS NOT NEW.firebase_uid)
BEGIN
  SELECT RAISE(ABORT,'payroll_identity_link_conflict');
END;

-- Apply the documented correction rule even before the beneficiary has a new payroll.
CREATE TRIGGER attributed_profile_name BEFORE UPDATE OF name ON employee_profiles
WHEN NEW.name IS NOT OLD.name AND EXISTS (
  SELECT 1 FROM payroll_attributions WHERE salon_id=OLD.salon_id AND beneficiary_id=OLD.id
) AND (NEW.firebase_uid IS NOT OLD.firebase_uid OR NOT EXISTS (
  SELECT 1 FROM employee_identity_corrections WHERE salon_id=OLD.salon_id
    AND employee_id=OLD.id AND old_revision=OLD.updated_at AND new_revision=NEW.updated_at
    AND old_name=OLD.name AND new_name=NEW.name
))
BEGIN SELECT RAISE(ABORT,'employee_identity_correction_required'); END;
