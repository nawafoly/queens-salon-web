import test from 'node:test';
import assert from 'node:assert/strict';
import { listPayrollEntries } from './core/repositories/payroll.js';

const rows = [
  {id:'admin-draft', employee_id:'admin', status:'draft', payroll_month:'2026-11'},
  {id:'admin-approved', employee_id:'admin', status:'approved', payroll_month:'2026-10'},
  {id:'admin-paid', employee_id:'admin', status:'paid', payroll_month:'2026-09'},
  {id:'exempt-salaried', employee_id:'manager', status:'draft', payroll_month:'2026-11'},
  {id:'incomplete', employee_id:'employee', status:'draft', payroll_month:'2026-11'},
];
const employment = [
  {employee_id:'admin', payroll_eligible:0, base_salary_halalas:0},
  {employee_id:'manager', payroll_eligible:1, attendance_payroll_mode:'exempt', base_salary_halalas:400000},
  {employee_id:'employee', payroll_eligible:1, base_salary_halalas:0},
];
const db = {prepare(sql) {return {bind(...params) {assert.equal(params[0], 'main'); return {async all(){return {results:sql.includes('FROM employee_employment') ? employment : rows};}};}};}};
test('excluded drafts are hidden while locked history and eligible zero-salary employees remain', async () => {
  const result = await listPayrollEntries(db,'main');
  assert.deepEqual(result.map(r=>r.id), ['admin-approved','admin-paid','exempt-salaried','incomplete']);
});
test('employee and month filters cannot restore excluded drafts', async () => {
  assert.deepEqual(await listPayrollEntries(db,'main',{employeeId:'admin',payrollMonth:'2026-11'}), []);
});
