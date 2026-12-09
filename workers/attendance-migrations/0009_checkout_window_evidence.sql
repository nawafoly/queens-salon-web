ALTER TABLE attendance_records ADD COLUMN shift_end_at TEXT;
ALTER TABLE attendance_records ADD COLUMN checkout_deadline_at TEXT;

CREATE INDEX IF NOT EXISTS idx_attendance_checkout_evidence ON attendance_records(shift_end_at, employee_uid, work_date) WHERE type = 'check_in' AND result = 'allowed';

CREATE TRIGGER IF NOT EXISTS trg_attendance_checkout_window_evidence AFTER UPDATE OF result ON attendance_records WHEN NEW.type = 'check_in' AND NEW.result = 'allowed' AND OLD.result <> 'allowed' BEGIN
  UPDATE attendance_records SET shift_end_at = (SELECT shift_end_at FROM attendance_state WHERE employee_uid = NEW.employee_uid AND last_record_id = NEW.id), checkout_deadline_at = (SELECT checkout_deadline_at FROM attendance_state WHERE employee_uid = NEW.employee_uid AND last_record_id = NEW.id) WHERE id = NEW.id AND EXISTS (SELECT 1 FROM attendance_state WHERE employee_uid = NEW.employee_uid AND last_record_id = NEW.id AND shift_end_at IS NOT NULL AND checkout_deadline_at IS NOT NULL);
END;
