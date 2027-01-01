-- Preserve original employee/account pairs even after explicit unlink.
-- A reviewed identity split requires a separate audited migration.
CREATE TRIGGER payroll_link_pair_immutable
BEFORE UPDATE OF id,salon_id,user_id,employee_id ON user_employee_links
WHEN NEW.id IS NOT OLD.id OR NEW.salon_id IS NOT OLD.salon_id
 OR NEW.user_id IS NOT OLD.user_id OR NEW.employee_id IS NOT OLD.employee_id
BEGIN
  SELECT RAISE(ABORT,'payroll_identity_link_conflict');
END;

CREATE TRIGGER payroll_link_keep_history BEFORE DELETE ON user_employee_links
WHEN EXISTS (SELECT 1 FROM payroll_entries WHERE salon_id=OLD.salon_id AND employee_id=OLD.employee_id)
BEGIN
  SELECT RAISE(ABORT,'payroll_identity_link_conflict');
END;

CREATE TRIGGER payroll_link_status_guard BEFORE UPDATE OF link_status ON user_employee_links
WHEN NEW.link_status='pending' AND OLD.link_status IN ('active','unlinked')
 AND EXISTS (SELECT 1 FROM payroll_entries WHERE salon_id=OLD.salon_id AND employee_id=OLD.employee_id)
BEGIN
  SELECT RAISE(ABORT,'payroll_identity_link_conflict');
END;

CREATE TRIGGER payroll_account_uid_guard BEFORE UPDATE OF firebase_uid ON app_users
WHEN OLD.firebase_uid IS NOT NEW.firebase_uid AND NULLIF(OLD.firebase_uid,'') IS NOT NULL
 AND EXISTS (
   SELECT 1 FROM payroll_entries p WHERE p.salon_id=OLD.salon_id AND (
     EXISTS (SELECT 1 FROM user_employee_links l WHERE l.salon_id=p.salon_id
       AND l.employee_id=p.employee_id AND l.user_id=OLD.id AND l.link_status IN ('active','unlinked'))
     OR EXISTS (SELECT 1 FROM employee_profiles e WHERE e.salon_id=p.salon_id
       AND e.id=p.employee_id AND e.firebase_uid=OLD.firebase_uid)
   )
 )
BEGIN
  SELECT RAISE(ABORT,'payroll_identity_link_conflict');
END;

CREATE TRIGGER payroll_link_insert BEFORE INSERT ON user_employee_links
WHEN NEW.link_status='active' AND (
EXISTS (
  SELECT 1 FROM user_employee_links prior
  WHERE prior.salon_id=NEW.salon_id AND prior.link_status IN ('active','unlinked')
    AND ((prior.user_id=NEW.user_id AND prior.employee_id<>NEW.employee_id)
      OR (prior.employee_id=NEW.employee_id AND prior.user_id<>NEW.user_id))
    AND EXISTS (SELECT 1 FROM payroll_entries p WHERE p.salon_id=NEW.salon_id
      AND p.employee_id IN (prior.employee_id, NEW.employee_id))
) OR EXISTS (
  SELECT 1 FROM employee_profiles e JOIN app_users a ON a.salon_id=e.salon_id
  WHERE e.salon_id=NEW.salon_id AND a.id=NEW.user_id
    AND NULLIF(e.firebase_uid,'') IS NOT NULL
    AND ((e.id=NEW.employee_id AND e.firebase_uid IS NOT a.firebase_uid)
      OR (e.id<>NEW.employee_id AND e.firebase_uid=a.firebase_uid))
    AND EXISTS (SELECT 1 FROM payroll_entries p WHERE p.salon_id=e.salon_id
      AND p.employee_id IN (e.id,NEW.employee_id))
)
)
BEGIN
  SELECT RAISE(ABORT,'payroll_identity_link_conflict');
END;

CREATE TRIGGER payroll_link_activate BEFORE UPDATE OF link_status ON user_employee_links
WHEN NEW.link_status='active' AND (
EXISTS (
  SELECT 1 FROM user_employee_links prior
  WHERE prior.salon_id=NEW.salon_id AND prior.link_status IN ('active','unlinked')
    AND ((prior.user_id=NEW.user_id AND prior.employee_id<>NEW.employee_id)
      OR (prior.employee_id=NEW.employee_id AND prior.user_id<>NEW.user_id))
    AND EXISTS (SELECT 1 FROM payroll_entries p WHERE p.salon_id=NEW.salon_id
      AND p.employee_id IN (prior.employee_id, NEW.employee_id))
) OR EXISTS (
  SELECT 1 FROM employee_profiles e JOIN app_users a ON a.salon_id=e.salon_id
  WHERE e.salon_id=NEW.salon_id AND a.id=NEW.user_id
    AND NULLIF(e.firebase_uid,'') IS NOT NULL
    AND ((e.id=NEW.employee_id AND e.firebase_uid IS NOT a.firebase_uid)
      OR (e.id<>NEW.employee_id AND e.firebase_uid=a.firebase_uid))
    AND EXISTS (SELECT 1 FROM payroll_entries p WHERE p.salon_id=e.salon_id
      AND p.employee_id IN (e.id,NEW.employee_id))
)
)
BEGIN
  SELECT RAISE(ABORT,'payroll_identity_link_conflict');
END;

CREATE TRIGGER payroll_link_id_guard BEFORE INSERT ON user_employee_links
WHEN EXISTS (SELECT 1 FROM user_employee_links l WHERE l.id=NEW.id AND
 (l.salon_id<>NEW.salon_id OR l.user_id<>NEW.user_id OR l.employee_id<>NEW.employee_id))
BEGIN
  SELECT RAISE(ABORT,'payroll_identity_link_conflict');
END;

CREATE TRIGGER payroll_profile_relink_guard BEFORE UPDATE OF firebase_uid ON employee_profiles
WHEN OLD.firebase_uid IS NOT NEW.firebase_uid AND NULLIF(NEW.firebase_uid,'') IS NOT NULL
 AND EXISTS (SELECT 1 FROM payroll_entries WHERE salon_id=OLD.salon_id AND employee_id=OLD.id)
 AND EXISTS (SELECT 1 FROM user_employee_links l LEFT JOIN app_users a
   ON a.id=l.user_id AND a.salon_id=l.salon_id WHERE l.salon_id=OLD.salon_id
   AND l.employee_id=OLD.id AND l.link_status IN ('active','unlinked')
   AND a.firebase_uid IS NOT NEW.firebase_uid)
BEGIN
  SELECT RAISE(ABORT,'payroll_identity_link_conflict');
END;
