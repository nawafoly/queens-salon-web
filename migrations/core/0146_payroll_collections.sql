-- A plan extends a newly created payroll-only rule. No historical backfill.
CREATE TABLE payroll_collection_plans (
  rule_id TEXT PRIMARY KEY REFERENCES employee_recurring_deductions(id),
  salon_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  external_halalas INTEGER NOT NULL CHECK(typeof(external_halalas)='integer' AND external_halalas BETWEEN 1 AND 1000000000),
  agreement TEXT NOT NULL COLLATE NOCASE CHECK(length(trim(agreement)) BETWEEN 3 AND 120),
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(salon_id,agreement)
);
CREATE INDEX payroll_collection_employee ON payroll_collection_plans(salon_id,employee_id);

CREATE TRIGGER payroll_collection_new BEFORE INSERT ON payroll_collection_plans BEGIN
  SELECT RAISE(ABORT,'collection_conflict') WHERE NOT EXISTS (
    SELECT 1 FROM employee_recurring_deductions r
    WHERE r.id=NEW.rule_id AND r.salon_id=NEW.salon_id AND r.employee_id=NEW.employee_id
      AND r.status='active' AND r.end_payroll_month>=r.start_payroll_month
      AND length(trim(r.labor_deduction_class))>0
      AND NOT EXISTS (SELECT 1 FROM employee_recurring_deductions x
        WHERE x.salon_id=r.salon_id AND x.employee_id=r.employee_id AND x.id<>r.id
          AND x.status='active' AND x.start_payroll_month<=r.end_payroll_month
          AND coalesce(nullif(x.end_payroll_month,''),'9999-12')>=r.start_payroll_month)
      AND NOT EXISTS (SELECT 1 FROM payroll_entries e WHERE e.salon_id=r.salon_id
        AND e.employee_id=r.employee_id AND e.payroll_month BETWEEN r.start_payroll_month AND r.end_payroll_month)
      AND NOT EXISTS (SELECT 1 FROM employee_payroll_obligations o WHERE o.salon_id=r.salon_id
        AND o.employee_id=r.employee_id AND o.recurring_deduction_id IS NOT NULL
        AND o.status<>'cancelled' AND o.original_payroll_month BETWEEN r.start_payroll_month AND r.end_payroll_month)
  );
END;

CREATE TRIGGER payroll_collection_terms BEFORE UPDATE ON employee_recurring_deductions
WHEN EXISTS (SELECT 1 FROM payroll_collection_plans WHERE rule_id=OLD.id)
AND (NEW.amount_halalas IS NOT OLD.amount_halalas OR NEW.employee_id IS NOT OLD.employee_id
  OR NEW.salon_id IS NOT OLD.salon_id OR NEW.id IS NOT OLD.id
  OR NEW.start_payroll_month IS NOT OLD.start_payroll_month OR NEW.end_payroll_month IS NOT OLD.end_payroll_month)
BEGIN SELECT RAISE(ABORT,'collection_terms_locked'); END;

CREATE TABLE payroll_collection_receipts (
  id TEXT PRIMARY KEY,
  salon_id TEXT NOT NULL,
  rule_id TEXT NOT NULL REFERENCES payroll_collection_plans(rule_id),
  month TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(typeof(amount)='integer' AND amount>0),
  bank_ref TEXT NOT NULL COLLATE NOCASE CHECK(length(trim(bank_ref)) BETWEEN 3 AND 120),
  received TEXT NOT NULL,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL,
  void_reason TEXT,
  void_actor TEXT,
  void_at TEXT,
  CHECK((void_at IS NULL AND void_actor IS NULL AND void_reason IS NULL)
    OR (void_at IS NOT NULL AND void_actor IS NOT NULL AND void_reason IS NOT NULL AND length(trim(void_reason))>=3))
);
CREATE UNIQUE INDEX payroll_bank_reference ON payroll_collection_receipts(salon_id,bank_ref) WHERE void_at IS NULL;
CREATE INDEX payroll_collection_month ON payroll_collection_receipts(rule_id,month);
CREATE TRIGGER payroll_collection_limit BEFORE INSERT ON payroll_collection_receipts BEGIN
  SELECT RAISE(ABORT,'collection_invalid_receipt') WHERE NOT EXISTS (
    SELECT 1 FROM payroll_collection_plans p JOIN employee_recurring_deductions r ON r.id=p.rule_id
    WHERE p.rule_id=NEW.rule_id AND p.salon_id=NEW.salon_id AND r.status='active'
      AND NEW.month BETWEEN r.start_payroll_month AND r.end_payroll_month
      AND NEW.amount <= p.external_halalas - coalesce((SELECT sum(amount) FROM payroll_collection_receipts
        WHERE rule_id=p.rule_id AND month=NEW.month AND void_at IS NULL),0)
  );
END;
CREATE TRIGGER payroll_receipt_void_only BEFORE UPDATE ON payroll_collection_receipts
WHEN OLD.void_at IS NOT NULL OR NEW.void_at IS NULL OR NEW.id IS NOT OLD.id
 OR NEW.rule_id IS NOT OLD.rule_id OR NEW.month IS NOT OLD.month OR NEW.amount IS NOT OLD.amount
 OR NEW.received IS NOT OLD.received OR NEW.salon_id IS NOT OLD.salon_id
 OR NEW.bank_ref IS NOT OLD.bank_ref OR NEW.actor IS NOT OLD.actor OR NEW.created_at IS NOT OLD.created_at
BEGIN SELECT RAISE(ABORT,'collection_receipt_locked'); END;
CREATE TRIGGER payroll_receipt_keep BEFORE DELETE ON payroll_collection_receipts
BEGIN SELECT RAISE(ABORT,'collection_receipt_locked'); END;
CREATE TRIGGER payroll_plan_keep BEFORE DELETE ON payroll_collection_plans
BEGIN SELECT RAISE(ABORT,'collection_terms_locked'); END;
CREATE TRIGGER payroll_plan_lock BEFORE UPDATE ON payroll_collection_plans
BEGIN SELECT RAISE(ABORT,'collection_terms_locked'); END;

-- A paused legacy rule cannot be switched back on over a replacement plan.
CREATE TRIGGER payroll_collection_resume BEFORE UPDATE ON employee_recurring_deductions
WHEN OLD.status<>'active' AND NEW.status='active' AND EXISTS (
  SELECT 1 FROM employee_recurring_deductions r
  WHERE r.salon_id=NEW.salon_id AND r.employee_id=NEW.employee_id AND r.id<>NEW.id
    AND r.status='active' AND r.start_payroll_month<=coalesce(nullif(NEW.end_payroll_month,''),'9999-12')
    AND coalesce(nullif(r.end_payroll_month,''),'9999-12')>=NEW.start_payroll_month
    AND EXISTS (SELECT 1 FROM payroll_collection_plans WHERE rule_id IN (r.id,NEW.id))
)
BEGIN SELECT RAISE(ABORT,'collection_conflict'); END;
