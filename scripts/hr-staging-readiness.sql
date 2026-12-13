-- Read-only. Run exclusively against malikat-staging-attendance.
SELECT
  (SELECT COUNT(*) FROM pragma_table_info('attendance_operations') WHERE name IN ('salon_id','employee_id','status','origin') AND type='TEXT' AND [notnull]=1) AS compatible_columns,
  (SELECT COUNT(*) FROM sqlite_schema WHERE type='index' AND name='attendance_operations_core_pending') AS index_present,
  (SELECT COUNT(*) FROM (
    SELECT salon_id,employee_id FROM attendance_operations WHERE origin='admin' AND status<>'completed'
    GROUP BY salon_id,employee_id HAVING COUNT(*)>1)) AS duplicate_groups,
  (SELECT COUNT(*) FROM attendance_operations WHERE status<>'completed' AND origin='admin') AS pending_admin,
  (SELECT COUNT(*) FROM attendance_operations WHERE salon_id<>'staging') AS unexpected_tenant,
  (SELECT COUNT(*) FROM (
    SELECT employee_doc_id, COALESCE(work_date,date(server_time,'+3 hours')),type FROM attendance_records WHERE result='allowed'
    GROUP BY employee_doc_id,COALESCE(work_date,date(server_time,'+3 hours')),type HAVING COUNT(*)>1)) AS repeated_punch_groups;
