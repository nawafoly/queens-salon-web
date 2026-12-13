-- Serialize corrections even when the employee gains an account mid-reconciliation.
CREATE UNIQUE INDEX IF NOT EXISTS attendance_operations_core_pending
  ON attendance_operations(salon_id, employee_id)
  WHERE status <> 'completed' AND origin = 'admin';
