import { calculatePayrollAccrualView } from '../../../src/helpers/hr/payrollAccrualAuthority.ts';

const number = value => Number.isFinite(Number(value ?? 0)) ? Number(value ?? 0) : 0;
function read(value, fallback) {
  try { return JSON.parse(value) ?? fallback; } catch { return fallback; }
}

// Read-only shadow projection. No persisted financial fields are changed.
export function projectPayrollAccrual(row, now = new Date()) {
  const schedule = read(row.schedule_snapshot_json, {});
  const attendance = read(row.attendance_summary_json, {});
  const exempt = attendance.attendancePayrollMode === 'exempt';
  const missing = Array.isArray(schedule.payrollSetupMissing) ? schedule.payrollSetupMissing.filter(k => ['employeeId','baseSalary','workDays','monthlyHours','overtimeMultiplier','gosiConfiguration','previewUnavailable'].includes(k) && !(exempt && k === 'monthlyHours')) : [];
  const complete = missing.length === 0 && Boolean(String(row.employee_id || '').trim()) && Math.round(number(row.base_salary_halalas)) > 0 && Math.round(number(row.work_days)*100)>0 && (exempt || Math.round(number(row.monthly_hours)*100)>0 || Math.round(number(schedule.dailyScheduledHours ?? schedule.daily_scheduled_hours)*100)>0);
  const setup = !exempt && typeof schedule.payrollSetupComplete === 'boolean' ? schedule.payrollSetupComplete : complete;
  const deductions = read(row.deductions_json, []);
  const legacy = (Array.isArray(deductions) ? deductions : []).filter(item => String(item?.id || '').startsWith('attendance_penalty_carryover') || String(item?.note || '').includes('attendance_penalty_carryover') || String(item?.reason || '').includes('attendance_penalty_carryover')).reduce((sum,item)=>sum+number(item.amountHalalas),0);
  const audit = read(row.audit_log_json, []);
  const approval = (Array.isArray(audit) ? [...audit].reverse() : []).find(e => ['approved','late_approval_recorded','reopened'].includes(String(e?.action)));
  const approvedNet = approval?.approvedNetHalalas;
  const locked = ['approved','paid'].includes(row.status);
  const lateNet = locked && approval?.action === 'late_approval_recorded' && Number.isSafeInteger(approvedNet) && approvedNet >= 0 ? approvedNet : null;
  const overtime = !exempt && setup && number(row.detected_extra_hours)>0 && [true,1,'1','true'].includes(row.overtime_enabled) ? number(row.overtime_value_halalas ?? row.overtime_bonus_halalas) : 0;
  return calculatePayrollAccrualView({payrollMonth:row.payroll_month,status:row.status,payrollSetupComplete:setup,attendanceSummary:attendance,baseSalaryHalalas:number(row.base_salary_halalas),allowancesHalalas:number(row.allowances_halalas),grossSalaryHalalas:number(row.gross_salary_halalas),manualAdditionsHalalas:number(row.manual_additions_halalas),overtimeValueHalalas:overtime,totalDeductionsHalalas:Math.max(0,number(row.total_deductions_halalas)-legacy),netSalaryHalalas:lateNet ?? (number(row.net_salary_halalas ?? row.final_salary_halalas)+legacy)},now);
}

export function withPayrollAccrualProjection(result, salonId, now = new Date()) {
  const project = row => {
    if (!row?.employee_id || !row.payroll_month || row.salon_id !== salonId) return row;
    try { return {...row, accrual_shadow: projectPayrollAccrual(row,now)}; }
    catch { return row; } // A projection failure must never invalidate a committed payment.
  };
  return Array.isArray(result) ? result.map(project) : project(result);
}
