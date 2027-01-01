import { canonicalizePayrollEntryRows, cleanText, dbAll, dbFirst, normalizeId, requiredId } from '../d1.js';
import { AppError } from '../errors.js';

// Project in one statement. Never fall back to the original owner on a read failure.
const select = `SELECT p.*, a.beneficiary_id AS resolved_id, e.name AS resolved_name
  FROM payroll_entries p
  LEFT JOIN payroll_attributions a ON a.salon_id=p.salon_id AND a.entry_id=p.id
  LEFT JOIN employee_profiles e ON e.salon_id=a.salon_id AND e.id=a.beneficiary_id
  WHERE p.salon_id=?`;

function project({resolved_id, resolved_name, ...row}) {
  if (resolved_id == null) return row;
  if (!cleanText(resolved_name) || !normalizeId(resolved_id)) {
    throw new AppError(409,'core_payroll:attribution_invalid');
  }
  return {...row, employee_id:normalizeId(resolved_id), employee_name:resolved_name,
    historical_attribution: true};
}

// Do not send prior identity, embedded JSON, audit actors or notes to the new employee.
const summaryFields = new Set([
  'id','salon_id','period_id','payroll_month','employee_id','employee_name',
  'status','approved_at','paid_at','historical_attribution','base_salary_halalas',
  'allowances_halalas','gross_salary_halalas','total_deductions_halalas',
  'net_salary_halalas','final_salary_halalas','manual_additions_halalas',
  'manual_deductions_halalas','advances_halalas','overtime_bonus_halalas',
  'absence_deduction_halalas','delay_deduction_halalas','insurance_deduction_halalas',
  'other_deductions_halalas','missing_hours_deduction_halalas'
]);

export async function listPayrollEntries(db, salonId, query = {}) {
  const raw = await dbAll(db,select+' ORDER BY p.payroll_month DESC, p.employee_id LIMIT 2000',[salonId]);
  const rows = canonicalizePayrollEntryRows(raw.map(project));
  const employment = await dbAll(db,'SELECT * FROM employee_employment WHERE salon_id = ?',[salonId]);
  const excluded = new Set(employment.filter(r=>r.payroll_eligible===0).map(r=>normalizeId(r.employee_id)));
  const employee = normalizeId(query.employeeId || query.employee_id);
  const month = cleanText(query.payrollMonth || query.payroll_month);
  const status = cleanText(query.status);
  return rows.filter(r =>
    (['approved','paid'].includes(cleanText(r.status)) || !excluded.has(r.employee_id)) &&
    (!employee || r.employee_id===employee) && (!month || r.payroll_month===month) &&
    (!status || cleanText(r.status || 'draft')===status));
}

export async function listOwnPayroll(db,salonId,employeeId) {
  const employee = requiredId(employeeId,'employeeId');
  const rows = await listPayrollEntries(db,salonId,{employeeId:employee});
  return rows.filter(r=>r.employee_id===employee && ['approved','paid'].includes(r.status))
    .map(r=>r.historical_attribution
      ? Object.fromEntries(Object.entries(r).filter(([key])=>summaryFields.has(key))) : r);
}

// Only for the authorized GET route. Mutations continue using the recorded identity.
export async function readPayrollEntry(db,salonId,id) {
  const row=await dbFirst(db,select+' AND p.id=? LIMIT 1',[salonId,requiredId(id,'payrollEntryId')]);
  if (!row) throw new AppError(404,'core_payroll:not_found');
  return project(row);
}
