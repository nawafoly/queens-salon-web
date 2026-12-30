import { normalizeError as normalizePayrollTestError } from "./core/errors.js";
import test from 'node:test';
import assert from 'node:assert/strict';
import { migratedD1 } from './test-support/sqlite-d1.mjs';
import { processAttendanceOperation } from './attendance-operations.js';
import { adjustAttendanceRecords, recoverPendingAttendanceOperations, handleAttendanceRequest } from './attendance-worker.js';
import { previewPayrollEntry, upsertPayrollEntry, upsertPayrollPeriod, approvePayrollEntry, voidPayrollHistoricalSettlement, recordPayrollHistoricalSettlement, reopenPayrollEntry, recordLatePayrollApproval, markPayrollEntryPaid } from './core/repositories/payroll.js';
import { saveShiftTemplate } from './core/repositories/shift-control.js';
import { replaceHrSchedules } from './core/repositories/hr-employees.js';
import { createLeave, decideLeave } from './core/repositories/leaves.js';
import { registerAdminDirectLeave } from './core/repositories/admin-direct-leaves.js';
import { createPermissionRequest } from './core/repositories/permissions.js';
import { recoverHrPayrollOperations } from './core/repositories/hr-payroll-operations.js';
import { setAnnualLeaveOpeningBalance } from './core/repositories/annual-leave.js';

const actor = {uid:'test-admin',email:'admin@example.invalid',runtime:{isActive:true,role:'owner',permissionsAllow:[
  'attendance.records.create','attendance.records.update','attendance.records.delete',
]}};
const date = '2026-08-10';
const body = (extra={}) => ({employeeUid:'test-uid',employeeDocId:'test-employee',date,...extra});
const request = value => new Request('https://test.invalid/attendance/admin-adjustment',{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value),
});
const adjust = (attendance,core,value) => adjustAttendanceRecords(request(body(value)),attendance,core,'main',actor);
const due = attendance => attendance.prepare("UPDATE attendance_operations SET next_attempt_at='2000-01-01',lease_until=NULL WHERE status<>'completed'").run();

async function lockedFixture(t,status='paid',coreOnly=false) {
  const {attendance,core} = await fixture(t);
  if (coreOnly) await core.prepare("UPDATE employee_profiles SET firebase_uid=NULL WHERE id='test-employee'").run();
  const seed = await adjust(attendance,core,{employeeUid:coreOnly ? undefined : 'test-uid',checkInTime:'09:00',checkOutTime:'16:00',operationId:'seed'});
  assert.equal(seed.status,200);
  const options = {externalAttendanceDb:attendance};
  const entry = await upsertPayrollEntry(core,'main',{id:'test-payroll',employeeId:'test-employee',payrollMonth:'2026-08',skipTargetBonus:true},actor,options);
  await approvePayrollEntry(core,'main',entry.id,actor,options);
  if (status === 'paid') await markPayrollEntryPaid(core,'main',entry.id,actor);
  return {attendance,core,entry:await core.prepare('SELECT * FROM payroll_entries WHERE id=?').bind(entry.id).first()};
}

async function fixture(t,status='draft') {
  const attendance = migratedD1('../attendance-migrations/');
  const core = migratedD1('../../migrations/core/');
  t.after(() => {attendance.database.close();core.database.close();});
  await core.prepare(`INSERT INTO employee_profiles(id,salon_id,firebase_uid,name,status,created_at,updated_at)
    VALUES('test-employee','main','test-uid','Isolated employee','active','2026-01-01','2026-01-01')`).run();
  await core.prepare(`INSERT INTO employee_employment
    (salon_id,employee_id,base_salary_halalas,expected_work_days,expected_work_hours,daily_scheduled_hours,
    attendance_payroll_mode,social_insurance_category,social_insurance_effective_from,gosi_wage_mode,created_at,updated_at)
    VALUES('main','test-employee',300000,30,240,8,'required','non_saudi','2026-01-01','derived','2026-01-01','2026-01-01')`).run();
  await upsertPayrollPeriod(core,'main',{id:'period',payrollMonth:'2026-08',monthStart:'2026-08-01',monthEnd:'2026-08-31'},actor);
  await saveShiftTemplate(core,'main',{id:'test-shift',name:'Test shift',startTime:'08:00',endTime:'16:00'},actor);
  await replaceHrSchedules(core,'main','test-employee',[
    {id:'test-schedule',weekday:1,shiftTemplateId:'test-shift',active:true,effectiveFrom:date,effectiveTo:date},
  ]);
  return {attendance,core};
}

test('Core-only paid correction remains serialized and settles once after linking', async t => {
  const {attendance,core,entry} = await lockedFixture(t,'paid',true);
  const offline = {...core, prepare(sql) {
    if (sql.includes('FROM payroll_entries')) throw new Error('ISOLATED_CORE_OFFLINE');
    return core.prepare(sql);
  }};
  const correction = {employeeUid:undefined,checkInTime:'08:00',operationId:'before-link'};
  assert.equal((await adjust(attendance,offline,correction)).status,202);
  await core.prepare("UPDATE employee_profiles SET firebase_uid='test-uid' WHERE id='test-employee'").run();
  const competing = await adjust(attendance,core,{checkInTime:'07:30',operationId:'after-link'});
  assert.equal(competing.status,409);
  assert.equal((await competing.json()).message,'attendance_employee_reconciliation_pending');
  await due(attendance);
  await recoverPendingAttendanceOperations(attendance,core);
  assert.equal((await adjust(attendance,core,correction)).status,200);
  assert.equal((await attendance.prepare("SELECT count(*) n FROM attendance_records").first()).n,2);
  const adjustments = await core.prepare("SELECT amount_halalas FROM payroll_carryover_adjustments WHERE status='pending'").all();
  assert.deepEqual(adjustments.results.map(row => row.amount_halalas),[1250]);
  assert.deepEqual(await core.prepare('SELECT * FROM payroll_entries WHERE id=?').bind(entry.id).first(),entry);
});

test('real migrations support durable attendance operations and canonical payroll', async t => {
  const {attendance,core} = await fixture(t);
  const response = await adjustAttendanceRecords(request(body({checkInTime:'08:00',checkOutTime:'16:00',operationId:'test-create'})),attendance,core,'main',actor);
  assert.equal(response.status,200,await response.clone().text());
  assert.equal((await response.json()).fullyCompleted,true);
  assert.equal((await attendance.prepare('SELECT * FROM attendance_operations').first()).status,'completed');
});

test('Core failure after the punch commit returns pending, survives retry and preserves paid payroll',async t => {
  const {attendance,core,entry} = await lockedFixture(t);
  const failedCore = {...core,prepare(sql) {
    if (sql.includes('FROM payroll_entries')) throw new Error('ISOLATED_CORE_OFFLINE');
    return core.prepare(sql);
  }};
  const response = await adjust(attendance,failedCore,{checkInTime:'08:00',operationId:'offline'});
  assert.equal(response.status,202);
  const payload = await response.json();
  assert.equal(payload.attendanceApplied,true);
  assert.equal(payload.fullyCompleted,false);
  assert.equal(payload.operation.status,'pending');
  assert.equal((await attendance.prepare("SELECT server_time FROM attendance_records WHERE type='check_in'").first()).server_time,`${date}T05:00:00.000Z`);
  assert.equal((await attendance.prepare("SELECT last_error FROM attendance_operations WHERE id='offline'").first()).last_error,'ISOLATED_CORE_OFFLINE');
  await due(attendance);
  await recoverPendingAttendanceOperations(attendance,core);
  assert.equal((await attendance.prepare("SELECT status FROM attendance_operations WHERE id='offline'").first()).status,'completed');
  assert.equal((await core.prepare("SELECT amount_halalas FROM payroll_carryover_adjustments WHERE status='pending'").first()).amount_halalas,1250);
  assert.deepEqual(await core.prepare('SELECT * FROM payroll_entries WHERE id=?').bind(entry.id).first(),entry);
});

test('lost Core batch acknowledgement retries without duplicating a financial carryover',async t => {
  const {attendance,core} = await lockedFixture(t);
  const failedCore = {...core,async batch(statements) {
    await core.batch(statements);
    throw new Error('CORE_ACK_LOST_AFTER_COMMIT');
  }};
  const response = await adjust(attendance,failedCore,{checkInTime:'08:00',operationId:'lost-core-ack'});
  assert.equal(response.status,202);
  assert.equal((await core.prepare('SELECT COUNT(*) n FROM payroll_carryover_adjustments').first()).n,1);
  await due(attendance);
  await recoverPendingAttendanceOperations(attendance,core);
  assert.equal((await attendance.prepare("SELECT status FROM attendance_operations WHERE id='lost-core-ack'").first()).status,'completed');
  assert.equal((await core.prepare("SELECT COUNT(*) n FROM payroll_carryover_adjustments WHERE status<>'void'").first()).n,1);
});

test('lost attendance batch acknowledgement reports the committed operation and replay preserves its audit',async t => {
  const {attendance,core} = await fixture(t);
  const failedAttendance = {...attendance,async batch(statements) {
    await attendance.batch(statements);
    throw new Error('ATTENDANCE_ACK_LOST_AFTER_COMMIT');
  }};
  const value = {checkInTime:'08:00',checkOutTime:'16:00',operationId:'lost-attendance-ack',note:'isolated correction'};
  const first = await adjust(failedAttendance,core,value);
  assert.equal(first.status,200);
  const replay = await adjust(attendance,core,value);
  assert.equal(replay.status,200);
  assert.deepEqual(await replay.json(),await first.json());
  assert.equal((await attendance.prepare('SELECT COUNT(*) n FROM attendance_records').first()).n,2);
  const op = await attendance.prepare('SELECT * FROM attendance_operations').first();
  assert.deepEqual(JSON.parse(op.before_records),[]);
  assert.equal(JSON.parse(op.after_records).length,2);
  assert.equal(op.reason,value.note);
  assert.throws(() => attendance.database.exec("UPDATE attendance_operations SET before_records='[]x'"),/audit_immutable/);
  assert.throws(() => attendance.database.exec('DELETE FROM attendance_operation_events'),/audit_immutable/);
  assert.throws(() => attendance.database.exec('DELETE FROM attendance_operations'),/audit_immutable/);
  assert.equal((await adjust(attendance,core,{...value,checkInTime:'10:00'})).status,409);
});

test('attendance write failure rolls back punches, outbox and audit together',async t => {
  const {attendance,core} = await fixture(t);
  attendance.database.exec(`CREATE TRIGGER fail_punch BEFORE INSERT ON attendance_records BEGIN SELECT RAISE(ABORT,'ISOLATED_WRITE_FAILURE'); END;`);
  const response = await adjust(attendance,core,{checkInTime:'08:00',operationId:'failed-write'});
  assert.equal(response.status,500);
  for (const table of ['attendance_records','attendance_operations','attendance_operation_events']) {
    assert.equal((await attendance.prepare(`SELECT COUNT(*) n FROM ${table}`).first()).n,0);
  }
});

test('concurrent employee edits cannot overwrite each other or run competing pending reconciliations',async t => {
  const {attendance,core} = await fixture(t);
  let arrived=0,release;
  const barrier=new Promise(resolve => {release=resolve;});
  const racing = {...attendance,prepare(sql) {
    const statement=attendance.prepare(sql);
    if (!sql.startsWith('SELECT json_group_array')) return statement;
    return {bind(...params) {return {async first() {
      const snapshot=await statement.bind(...params).first();
      if (++arrived === 2) release();
      await barrier;
      return snapshot;
    }}}};
  }};
  const responses = await Promise.all([
    adjust(racing,core,{checkInTime:'08:00',operationId:'concurrent-1'}),
    adjust(racing,core,{checkInTime:'09:00',operationId:'concurrent-2'}),
  ]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  assert.equal((await attendance.prepare('SELECT COUNT(*) n FROM attendance_records').first()).n,1);
  assert.equal((await attendance.prepare('SELECT COUNT(*) n FROM attendance_operations').first()).n,1);
});

test('bounded retries retain a recoverable needs_attention operation and block later edits',async t => {
  const {attendance,core} = await fixture(t);
  const offline = {...core,prepare(sql) { if (sql.includes('FROM payroll_entries')) throw new Error('OFFLINE'); return core.prepare(sql); }};
  await adjust(attendance,offline,{checkInTime:'08:00',operationId:'retry-limit'});
  for (let n=1;n<8;n++) {await due(attendance); await recoverPendingAttendanceOperations(attendance,offline);}
  const op = await attendance.prepare('SELECT * FROM attendance_operations').first();
  assert.equal(op.status,'needs_attention');
  assert.equal(op.attempts,8);
  assert.equal((await adjust(attendance,core,{checkInTime:'09:00',operationId:'blocked'})).status,409);
  await recoverPendingAttendanceOperations(attendance,core);
  assert.equal((await attendance.prepare('SELECT attempts FROM attendance_operations').first()).attempts,8);
});

test('successive paid-month edits reconcile positive, zero and negative residuals, skipping closed target months',async t => {
  const {attendance,core,entry} = await lockedFixture(t);
  await upsertPayrollPeriod(core,'main',{id:'closed-next',payrollMonth:'2026-09',monthStart:'2026-09-01',monthEnd:'2026-09-30'},actor);
  await core.prepare("UPDATE payroll_periods SET status='closed' WHERE id='closed-next'").run();
  const correction = async (time,id) => {
    const response = await adjust(attendance,core,{checkInTime:time,operationId:id});
    assert.equal(response.status,200,await response.clone().text());
    return (await core.prepare("SELECT * FROM payroll_carryover_adjustments WHERE status='pending'").all()).results;
  };
  let rows = await correction('08:00','positive');
  assert.equal(rows.length,1);
  assert.equal(rows[0].amount_halalas,1250);
  assert.equal(rows[0].target_payroll_month,'2026-10');
  rows = await correction('09:00','zero');
  assert.equal(rows.length,0);
  rows = await correction('10:00','negative');
  assert.equal(rows.length,1);
  assert.equal(rows[0].direction,'deduction');
  assert.equal(rows[0].amount_halalas,1250);
  rows = await correction('11:00','changed-negative');
  assert.equal(rows.length,1);
  assert.equal(rows[0].amount_halalas,2500);
  assert.deepEqual(await core.prepare('SELECT * FROM payroll_entries WHERE id=?').bind(entry.id).first(),entry);
});

test('deleting only the paid-day checkout preserves check-in, is retryable, and never mutates the paid entry',async t => {
  const {attendance,core,entry} = await lockedFixture(t);
  const record = await attendance.prepare("SELECT id FROM attendance_records WHERE type='check_out'").first();
  const value = {action:'clear',recordIds:[record.id],operationId:'clear-checkout'};
  const first = await adjust(attendance,core,value);
  assert.equal(first.status,200);
  assert.equal((await first.json()).clearedRecords,1);
  assert.equal((await attendance.prepare("SELECT COUNT(*) n FROM attendance_records WHERE type='check_in'").first()).n,1);
  assert.equal((await attendance.prepare("SELECT COUNT(*) n FROM attendance_records WHERE type='check_out'").first()).n,0);
  const replay = await adjust(attendance,core,value);
  assert.equal((await replay.json()).clearedRecords,1,'replay returns original result without re-deleting');
  assert.deepEqual(await core.prepare('SELECT * FROM payroll_entries WHERE id=?').bind(entry.id).first(),entry);
});

test('canonical identity mismatch and revoked replay permission cannot write attendance or outbox',async t => {
  const {attendance,core} = await fixture(t);
  await core.prepare(`INSERT INTO employee_profiles(id,salon_id,firebase_uid,name,status,created_at,updated_at)
    VALUES('other-employee','main','some-other-uid','Other isolated employee','active','2026-01-01','2026-01-01')`).run();
  const mismatch = await adjustAttendanceRecords(request({...body({checkInTime:'08:00'}),employeeUid:'some-other-uid'}),attendance,core,'main',actor);
  assert.equal(mismatch.status,400);
  await adjust(attendance,core,{checkInTime:'08:00',operationId:'permission-replay'});
  const denied = await adjustAttendanceRecords(request(body({checkInTime:'08:00',operationId:'permission-replay'})),attendance,core,'main',{
    uid:actor.uid,runtime:{isActive:true,role:'staff',permissionsAllow:['attendance.own.view']},
  });
  assert.equal(denied.status,403);
  assert.equal((await attendance.prepare('SELECT COUNT(*) n FROM attendance_records').first()).n,1);
});

test('overnight work_date keeps both sides in the original payroll month and audit',async t => {
  const {attendance,core} = await fixture(t);
  const response = await adjust(attendance,core,{date:'2026-08-31',checkInTime:'22:00',checkOutTime:'06:00',operationId:'overnight'});
  assert.equal(response.status,200);
  const checkout = await attendance.prepare("SELECT server_time,work_date FROM attendance_records WHERE type='check_out'").first();
  assert.equal(checkout.work_date,'2026-08-31');
  assert.equal(checkout.server_time,'2026-09-01T03:00:00.000Z');
  const cleared = await adjust(attendance,core,{date:'2026-08-31',action:'clear',operationId:'clear-overnight'});
  assert.equal(cleared.status,200);
  assert.equal((await cleared.json()).clearedRecords,2);
});

test('self-service check-in and checkout use atomic recovery records, preserve shift state, and replay safely',async t => {
  const {attendance,core} = await fixture(t);
  t.mock.timers.enable({apis:['Date'],now:new Date(`${date}T05:00:00.000Z`)});
  await core.prepare(`UPDATE employee_employment SET allowed_zone_ids_json='["test-zone"]'`).run();
  await attendance.prepare(`INSERT INTO work_zones(id,name,type,center_lat,center_lng,radius_meters,active,created_at,updated_at,created_by_uid,updated_by_uid)
    VALUES('test-zone','Isolated zone','radius',24.7,46.6,1000,1,'2026-01-01','2026-01-01','test-admin','test-admin')`).run();
  const record = async (type,operationId,linkedEmployeeId='test-employee') => {
    const req=new Request('https://test.invalid/attendance/record',{method:'POST',body:JSON.stringify({
      type,operationId,employeeId:'test-employee',location:{lat:24.7,lng:46.6,accuracy:10},deviceInfo:{},
    })});
    return handleAttendanceRequest({request:req,url:new URL(req.url),db:attendance,directoryDb:core,salonId:'main',
      resolveRequesterContext:async()=>({ok:true,uid:'test-uid',email:'staff@example.invalid',
        userData:{linkedEmployeeId},runtime:{isActive:true,role:'staff',permissionsAllow:['attendance.own.view']}}),
      // Canonical attendance requires no Firestore dependency.
    });
  };
  const denied=await record('check_in','missing-link','');
  assert.equal(denied.status,403);
  assert.equal(
    (await denied.json()).message,
    'attendance_employee_link_required'
  );
  assert.equal(
    (await attendance.prepare('SELECT COUNT(*) n FROM attendance_records').first()).n,
    0
  );

  const mismatched=await record('check_in','wrong-link','another-employee');
  assert.equal(mismatched.status,403);
  assert.equal(
    (await mismatched.json()).message,
    'attendance_employee_mismatch'
  );
  assert.equal(
    (await attendance.prepare('SELECT COUNT(*) n FROM attendance_records').first()).n,
    0
  );
  assert.equal(
    (await attendance.prepare('SELECT COUNT(*) n FROM attendance_operations').first()).n,
    0
  );

  const first=await record('check_in','self-in');
  assert.equal(first.status,200,await first.clone().text());
  assert.equal((await first.json()).result,'allowed');
  const state=await attendance.prepare('SELECT * FROM attendance_state').first();
  assert.equal(state.work_date,date);
  assert.ok(state.checkout_deadline_at,'normal recovery must preserve the shift window');
  const replay=await record('check_in','self-in');
  assert.equal((await replay.json()).result,'allowed');
  t.mock.timers.tick(8*3600000);
  const out=await record('check_out','self-out');
  assert.equal((await out.json()).result,'allowed');
  assert.equal((await attendance.prepare('SELECT COUNT(*) n FROM attendance_records').first()).n,2);
  assert.equal((await attendance.prepare("SELECT COUNT(*) n FROM attendance_operations WHERE status='completed'").first()).n,2);
});

test('retroactive paid leave survives a Core financial failure and recovers from a trigger-created outbox',async t => {
  const {attendance,core,entry} = await lockedLeaveFixture(t);
  const options={externalAttendanceDb:attendance};
  await setAnnualLeaveOpeningBalance(core,"main","test-employee",{days:20,effectiveDate:"2026-08-01",operationId:"retroactive-recovery-opening",reason:"Historical recovery fixture"},actor);
  const leave=await createLeave(core,"main",{id:"retroactive-paid",employeeId:"test-employee",leaveType:"annual",startDate:historicalLeaveDate,endDate:historicalLeaveDate},actor);
  const offline={...core,prepare(sql) {if (sql.includes('FROM payroll_entries')) throw new Error('ISOLATED_PAYROLL_OFFLINE');return core.prepare(sql);}};
  const result=await decideLeave(offline,'main',leave.id,{status:'approved',entitlementAsOfDate:historicalLeaveDate},actor,options);
  assert.equal(result.status,'approved');
  assert.equal(result.payrollReconciliation.fullyCompleted,false);
  const pending=(await core.prepare("SELECT * FROM hr_payroll_operations WHERE status='pending' AND json_extract(response_json,'$.sourceType')='employee_leave'").all()).results;
  assert.equal(pending.length,1);
  assert.equal(JSON.parse(pending[0].before_records).status,'pending');
  assert.equal(JSON.parse(pending[0].after_records).status,'approved');
  await core.prepare("UPDATE hr_payroll_operations SET next_attempt_at='1970-01-01'").run();
  await recoverHrPayrollOperations(core,options);
  assert.equal((await core.prepare('SELECT status FROM hr_payroll_operations WHERE id=?').bind(pending[0].id).first()).status,'completed');
  assert.deepEqual(await core.prepare('SELECT * FROM payroll_entries WHERE id=?').bind(entry.id).first(),entry);
  const rows=(await core.prepare("SELECT * FROM payroll_carryover_adjustments WHERE status='pending'").all()).results;
  assert.equal(rows.length,1);
  assert.equal(rows[0].direction,'addition');
  assert.equal(rows[0].amount_halalas,10000);
  const again=await decideLeave(core,'main',leave.id,{status:'approved',entitlementAsOfDate:historicalLeaveDate},actor,options);
  assert.equal(again.idempotent,true);
  assert.equal((await core.prepare("SELECT COUNT(*) n FROM payroll_carryover_adjustments WHERE status='pending'").first()).n,1);
});

test('retroactive unpaid permission remains saved with pending finance, then recovers exactly once',async t => {
  const {attendance,core,entry}=await lockedFixture(t);
  const offline={...core,prepare(sql) {if (sql.includes('FROM payroll_entries')) throw new Error('ISOLATED_PAYROLL_OFFLINE');return core.prepare(sql);}};
  const permission=await createPermissionRequest(offline,'main',{
    id:'isolated-permission',employeeId:'test-employee',source:'admin_direct',date,
    startTime:'11:00',expectedReturnTime:'12:00',reason:'Isolated retroactive permission',financialEffect:'unpaid',
  },actor,{externalAttendanceDb:attendance});
  assert.equal(permission.status,'returned');
  assert.equal(permission.payrollReconciliation.fullyCompleted,false);
  await core.prepare("UPDATE hr_payroll_operations SET next_attempt_at='1970-01-01'").run();
  await recoverHrPayrollOperations(core,{externalAttendanceDb:attendance});
  const job=await core.prepare("SELECT * FROM hr_payroll_operations WHERE json_extract(response_json,'$.sourceId')='isolated-permission'").first();
  assert.equal(job.status,'completed',job.last_error);
  assert.ok(job.reconciliation_json);
  assert.deepEqual(await core.prepare('SELECT * FROM payroll_entries WHERE id=?').bind(entry.id).first(),entry);
  const before=await core.prepare("SELECT COUNT(*) n FROM payroll_carryover_adjustments WHERE status='pending'").first();
  assert.equal(before.n,1,'an unpaid permission booking mirror must never refund existing late-time deductions');
  const adjustment=await core.prepare("SELECT * FROM payroll_carryover_adjustments WHERE status='pending'").first();
  assert.equal(adjustment.direction,'deduction');
  assert.equal(adjustment.amount_halalas,1250);
  await recoverHrPayrollOperations(core,{externalAttendanceDb:attendance});
  assert.deepEqual(await core.prepare("SELECT COUNT(*) n FROM payroll_carryover_adjustments WHERE status='pending'").first(),before);
});

for (const [start,end,expected] of [['08:00','09:00',0],['08:30','09:30',625],['11:00','12:00',1250],['17:00','18:00',0]]) {
  test(`unpaid permission ${start}-${end} clips to the shift and does not charge missing attendance twice`,async t=>{
    const {attendance,core,entry}=await lockedFixture(t);
    const result=await createPermissionRequest(core,'main',{
      id:'clipped-permission',employeeId:'test-employee',source:'admin_direct',date,
      startTime:start,expectedReturnTime:end,reason:'Isolated overlap policy',financialEffect:'unpaid',
    },actor,{externalAttendanceDb:attendance});
    assert.equal(result.payrollReconciliation.fullyCompleted,true);
    const rows=(await core.prepare("SELECT * FROM payroll_carryover_adjustments WHERE status='pending'").all()).results;
    assert.equal(rows.length,expected ? 1 : 0);
    if (expected) {assert.equal(rows[0].direction,'deduction');assert.equal(rows[0].amount_halalas,expected);}
    assert.deepEqual(await core.prepare('SELECT * FROM payroll_entries WHERE id=?').bind(entry.id).first(),entry);
  });
}

test('changing retroactive leave type through cancellation and canonical re-registration reverses the old financial effect',async t=>{
  const {attendance,core,entry}=await lockedLeaveFixture(t);
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-08-28T12:00:00.000Z')});
  const options={externalAttendanceDb:attendance};
  const unpaid=await createLeave(core,'main',{id:'type-unpaid',employeeId:'test-employee',leaveType:'unpaid',startDate:historicalLeaveDate,endDate:historicalLeaveDate},actor);
  await decideLeave(core,'main',unpaid.id,{status:'approved'},actor,options);
  let adjustment=await core.prepare("SELECT * FROM payroll_carryover_adjustments WHERE status='pending'").first();
  assert.equal(adjustment,null,"Already deducted absence must not be charged twice");
  await decideLeave(core,'main',unpaid.id,{status:'rejected'},actor,options);
  await core.prepare("UPDATE employee_employment SET start_date='2026-01-01'").run();
  await setAnnualLeaveOpeningBalance(core,'main','test-employee',{
    days:20,effectiveDate:'2026-08-01',operationId:'isolated-opening',reason:'Isolated leave type change',
  },actor);
  const annual=await createLeave(core,'main',{id:'type-annual',employeeId:'test-employee',leaveType:'annual',startDate:historicalLeaveDate,endDate:historicalLeaveDate},actor);
  const result=await decideLeave(core,'main',annual.id,{status:'approved',entitlementAsOfDate:historicalLeaveDate},actor,options);
  assert.equal(result.payrollReconciliation.fullyCompleted,true);
  adjustment=await core.prepare("SELECT * FROM payroll_carryover_adjustments WHERE status='pending'").first();
  assert.equal(adjustment.direction,'addition');
  assert.equal(adjustment.amount_halalas,10000);
  assert.equal((await core.prepare("SELECT COUNT(*) n FROM payroll_carryover_adjustments WHERE status='pending'").first()).n,1);
  assert.deepEqual(await core.prepare('SELECT * FROM payroll_entries WHERE id=?').bind(entry.id).first(),entry);
  const cancellation=await decideLeave(core,"main",annual.id,{status:"rejected",hrNote:"Cancel historical paid leave"},actor,options);
  assert.equal(cancellation.status,"rejected");
  assert.equal(cancellation.payrollReconciliation.fullyCompleted,true);
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_carryover_adjustments WHERE status<>'void'").first()).n,0);
});

test('historical punch correction remains reconcilable after employment ends',async t=>{
  const {attendance,core,entry}=await lockedFixture(t);
  await core.prepare("UPDATE employee_profiles SET status='inactive'").run();
  await core.prepare("UPDATE employee_employment SET employment_status='inactive',end_date='2026-08-31'").run();
  const response=await adjust(attendance,core,{checkInTime:'08:00',operationId:'former-employee'});
  assert.equal(response.status,200,await response.clone().text());
  assert.equal((await core.prepare("SELECT amount_halalas FROM payroll_carryover_adjustments WHERE status='pending'").first()).amount_halalas,1250);
  assert.deepEqual(await core.prepare('SELECT * FROM payroll_entries WHERE id=?').bind(entry.id).first(),entry);
});

for (const status of ['draft','approved','paid']) test(`${status}: real attendance correction preserves locked money and reconciles the canonical difference`,async t => {
  const {attendance,core} = await fixture(t);
  const options = {externalAttendanceDb:attendance};
  const seed = await adjustAttendanceRecords(request(body({checkInTime:'09:00',checkOutTime:'16:00',operationId:'seed'})),attendance,core,'main',actor);
  assert.equal(seed.status,200);
  const initial = await upsertPayrollEntry(core,'main',{
    id:'test-payroll',employeeId:'test-employee',payrollMonth:'2026-08',skipTargetBonus:true,
  },actor,options);
  if (status !== 'draft') await approvePayrollEntry(core,'main',initial.id,actor,options);
  if (status === 'paid') await markPayrollEntryPaid(core,'main',initial.id,actor,options);
  const before = await core.prepare('SELECT * FROM payroll_entries WHERE id=?').bind(initial.id).first();
  const response = await adjustAttendanceRecords(request(body({checkInTime:'08:00',checkOutTime:'16:00',operationId:`op-${status}`})),attendance,core,'main',actor);
  assert.equal(response.status,200,await response.clone().text());
  const after = await core.prepare('SELECT * FROM payroll_entries WHERE id=?').bind(initial.id).first();
  const rows = (await core.prepare("SELECT * FROM payroll_carryover_adjustments WHERE status<>'void'").all()).results;
  if (status === 'draft') {
    assert.equal(rows.length,0);
    const refreshed = await upsertPayrollEntry(core,'main',{id:initial.id,employeeId:'test-employee',payrollMonth:'2026-08',skipTargetBonus:true},actor,options);
    assert.ok(refreshed.net_salary_halalas > before.net_salary_halalas,JSON.stringify({before,refreshed}));
  } else {
    assert.deepEqual(after,before,'approved / paid source entry is immutable');
    assert.equal(rows.length,1);
    assert.equal(rows[0].direction,'addition');
    assert.equal(rows[0].amount_halalas,1250);
    assert.equal(rows[0].target_payroll_month,'2026-09');
  }
});

async function seedAdminDirectLeaveAuthority(core) {
  const now = '2026-01-01T00:00:00.000Z';

  for (const [id, uid, email] of [
    ['direct-finance-owner', 'direct-finance-owner-uid', 'owner@example.invalid'],
    ['direct-finance-assigner', 'direct-finance-assigner-uid', 'assigner@example.invalid'],
  ]) {
    await core.prepare(`
      INSERT INTO app_users (
        id, firebase_uid, salon_id,
        email, display_name, primary_role,
        status, email_verified, created_at, updated_at
      )
      VALUES (?, ?, 'main', ?, 'Finance test owner',
              'owner', 'active', 1, ?, ?)
    `).bind(id, uid, email, now, now).run();
  }

  await core.prepare(`
    INSERT INTO approval_authorities (
      salon_id, authority_key,
      approver_user_id, assigned_by_user_id,
      assigned_at, updated_at
    )
    VALUES (
      'main', 'hr.leave.final',
      'direct-finance-owner',
      'direct-finance-assigner',
      ?, ?
    )
  `).bind(now, now).run();

  await core.prepare(`
    UPDATE employee_employment
    SET start_date = '2026-01-01',
        employment_status = 'active',
        leave_balance = 10
    WHERE salon_id = 'main'
      AND employee_id = 'test-employee'
  `).run();

  return {
    ...actor,
    userId: 'direct-finance-owner',
    uid: 'direct-finance-owner-uid',
    email: 'owner@example.invalid',
    name: 'Finance test owner',
    role: 'owner',
    employeeId: '',
  };
}

for (const lockedStatus of ['approved', 'paid']) {
  test(`HR06P: administrative leave reconciles ${lockedStatus} payroll without modifying locked money`, async t => {
    const { attendance, core, entry } =
      await lockedLeaveFixture(t, lockedStatus);

    const directActor =
      await seedAdminDirectLeaveAuthority(core);

    const options = {
      externalAttendanceDb: attendance,
    };

    const data = {
      operationId: `direct-finance-${lockedStatus}`,
      employeeId: 'test-employee',
      leaveType: 'other',
      startDate: historicalLeaveDate,
      endDate: historicalLeaveDate,
      durationKind: 'full_day',
      reason: 'Isolated administrative unpaid leave',
      manualLeavePolicy: {
        deductFromBalance: false,
        affectsPayroll: true,
      },
    };

    const readLockedEntry = () =>
      core.prepare(`
        SELECT *
        FROM payroll_entries
        WHERE salon_id = 'main'
          AND id = ?
      `).bind(entry.id).first();

    const readPendingCarryovers = async () =>
      (await core.prepare(`
        SELECT *
        FROM payroll_carryover_adjustments
        WHERE status = 'pending'
      `).all()).results;

    assert.equal(entry.status, lockedStatus);

    const result = await registerAdminDirectLeave(
      core, 'main', data, directActor, options
    );

    assert.equal(result.status, 'approved');
    assert.equal(result.registration_source, 'admin_direct');
    assert.equal(result.request_id, null);

    assert.equal(
      result.payrollReconciliation.fullyCompleted,
      true
    );

    assert.deepEqual(await readLockedEntry(), entry);

    let carryovers = await readPendingCarryovers();

    assert.equal(carryovers.length, 0, "Existing absence deduction must not be duplicated");

    console.log(
      `PASS: ${lockedStatus} administrative leave prevents duplicate absence deduction`
    );

    const replay = await registerAdminDirectLeave(
      core, 'main', data, directActor, options
    );

    assert.equal(replay.id, result.id);

    carryovers = await readPendingCarryovers();

    assert.equal(carryovers.length, 0);

    assert.deepEqual(await readLockedEntry(), entry);

    console.log(
      `PASS: ${lockedStatus} financial replay remains idempotent`
    );

    const cancellation = await decideLeave(
      core,
      'main',
      result.id,
      {
        status: 'rejected',
        hrNote: 'Isolated administrative cancellation',
      },
      directActor,
      options
    );

    assert.equal(cancellation.status, 'rejected');

    assert.equal(
      cancellation.payrollReconciliation.fullyCompleted,
      true
    );

    assert.equal(
      (await readPendingCarryovers()).length,
      0
    );

    assert.deepEqual(await readLockedEntry(), entry);

    const balance = await core.prepare(`
      SELECT leave_balance
      FROM employee_employment
      WHERE salon_id = 'main'
        AND employee_id = 'test-employee'
    `).first();

    assert.equal(Number(balance.leave_balance), 10);

    console.log(
      `PASS: ${lockedStatus} cancellation reverses carryover without changing original payroll`
    );
  });
}

for (const [name,checkInTime,checkOutTime,missing] of [
  ["normal","08:00","16:00",0],
  ["early-arrival-early-departure","07:30","15:30",625],
  ["compensated-lateness","08:30","16:30",0],
  ["compensated-with-extra","08:30","17:00",0],
  ["uncompensated-lateness","09:00","16:00",1250],
]) test(`B03-D12 direct financial attendance policy: ${name}`,async t=>{
  const {attendance,core}=await fixture(t);
  const options={externalAttendanceDb:attendance};
  const response=await adjust(attendance,core,{checkInTime,checkOutTime,operationId:"policy-"+name});
  assert.equal(response.status,200,await response.clone().text());
  const data={employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true};
  const actual=await previewPayrollEntry(core,"main",data,actor,options);
  const baselineResponse=await adjust(attendance,core,{checkInTime:"08:00",checkOutTime:"16:00",operationId:"baseline-"+name});
  assert.equal(baselineResponse.status,200,await baselineResponse.clone().text());
  const baseline=await previewPayrollEntry(core,"main",data,actor,options);
  assert.equal(baseline.net_salary_halalas-actual.net_salary_halalas,missing,JSON.stringify({actual,baseline}));
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_entries").first()).n,0);
});

for (const scenario of ["duplicate","reversed","equal","excessive","late-checkout","missing"]) test(`B03-D13 invalid attendance evidence: ${scenario}`,async t=>{
  const {attendance,core}=await fixture(t);
  const options={externalAttendanceDb:attendance};
  const seed=await adjust(attendance,core,{checkInTime:"08:00",checkOutTime:"16:00",operationId:"seed-"+scenario});
  assert.equal(seed.status,200,await seed.clone().text());
  if(scenario==="duplicate"){
    await attendance.prepare("INSERT INTO attendance_records(id,employee_uid,employee_doc_id,type,server_time,location_lat,location_lng,location_accuracy,result,accuracy_accepted,created_by_uid,created_by_role,created_at,updated_at,work_date) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind("duplicate-in","test-uid","test-employee","check_in",`${date}T05:01:00.000Z`,0,0,1,"allowed",1,"test-admin","owner",`${date}T05:01:00.000Z`,`${date}T05:01:00.000Z`,date).run();
  }else if(scenario==="missing"){
    const checkout=await attendance.prepare("SELECT id FROM attendance_records WHERE type=?").bind("check_out").first();
    assert.ok(checkout?.id);
    const cleared=await adjust(attendance,core,{action:"clear",recordIds:[checkout.id],operationId:"clear-missing-checkout"});
    assert.equal(cleared.status,200,await cleared.clone().text());
    assert.equal((await attendance.prepare("SELECT COUNT(*) AS n FROM attendance_records WHERE type=?").bind("check_out").first()).n,0);
    assert.equal((await attendance.prepare("SELECT COUNT(*) AS n FROM attendance_records WHERE type=?").bind("check_in").first()).n,1);
  }else{
    const time=scenario==="reversed"?`${date}T04:00:00.000Z`:scenario==="equal"?`${date}T05:00:00.000Z`:scenario==="late-checkout"?`${date}T17:00:00.000Z`:"2026-08-11T06:00:00.000Z";
    await attendance.prepare("UPDATE attendance_records SET server_time=? WHERE type=?").bind(time,"check_out").run();
  }
  const entry=await upsertPayrollEntry(core,"main",{id:"invalid-payroll",employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true},actor,options);
  const diagnostic = await core.prepare("SELECT attendance_summary_json FROM payroll_entries WHERE id=?").bind(entry.id).first();
  const notes = JSON.parse(diagnostic.attendance_summary_json).attendanceNotes;
  assert.ok(notes.some(note => note.startsWith(date + ': ')), JSON.stringify(notes));
  if (scenario === 'duplicate') assert.ok(notes.some(note => note.includes('تعدد البصمات')));
  await assert.rejects(()=>approvePayrollEntry(core,"main",entry.id,actor,options),/payroll_attendance_incomplete/);
  const saved=await core.prepare("SELECT status FROM payroll_entries WHERE id=?").bind(entry.id).first();
  assert.equal(saved.status,"draft");
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_approval_snapshots").first()).n,0);
  console.log("VERIFIED_INVALID_ATTENDANCE_APPROVAL_BLOCK:",scenario);
});

test("B03-D26 monthly HTTP authorization and identity conflict",async t=>{
  const {attendance,core}=await fixture(t);
  const seed=await adjust(attendance,core,{checkInTime:"08:00",checkOutTime:"16:00",operationId:"monthly-http-seed"});
  assert.equal(seed.status,200,await seed.clone().text());
  const requestMonthly=async(method,uid,permissions,linkedEmployeeId="test-employee",requesterUid="test-uid",role="staff")=>{
    const url=method==="GET"?`https://test.invalid/attendance/monthly-summaries?employeeUid=${encodeURIComponent(uid)}&fromMonth=2026-08&toMonth=2026-08`:"https://test.invalid/attendance/monthly-summary/generate";
    const request=new Request(url,{method,headers:{"Content-Type":"application/json"},...(method==="POST"?{body:JSON.stringify({employeeUid:uid,yearMonth:"2026-08"})}:{})});
    return handleAttendanceRequest({request,url:new URL(url),db:attendance,directoryDb:core,salonId:"main",resolveRequesterContext:async()=>({ok:true,uid:requesterUid,email:"synthetic@example.invalid",userData:{linkedEmployeeId},runtime:{isActive:true,role,permissionsAllow:permissions}})});
  };
  const deniedGenerate=await requestMonthly("POST","test-uid",["attendance.own.view"]);
  assert.equal(deniedGenerate.status,403);
  assert.equal((await attendance.prepare("SELECT COUNT(*) AS n FROM attendance_monthly_summaries").first()).n,0);
  const deniedRead=await requestMonthly("GET","test-uid",["attendance.own.view"],"other-employee","other-uid");
  assert.equal(deniedRead.status,403);
  const wrongLink=await requestMonthly("GET","test-uid",["attendance.own.view"],"other-employee");
  assert.equal(wrongLink.status,403);
  const invalid=await requestMonthly("POST","unknown-employee",["attendance.export"]);
  assert.equal(invalid.status,400);
  const generated=await requestMonthly("POST","test-uid",["attendance.export","attendance.view"]);
  assert.equal(generated.status,200,await generated.clone().text());
  const payload=await generated.json();
  assert.equal(payload.summary.employeeDocId,"test-employee");
  assert.equal(payload.summary.workedMinutes,480);
  const own=await requestMonthly("GET","test-uid",["attendance.own.view"]);
  assert.equal(own.status,200,await own.clone().text());
  assert.equal((await own.json()).summaries[0].workedMinutes,480);
  await attendance.prepare("UPDATE attendance_monthly_summaries SET employee_doc_id=? WHERE employee_uid=? AND year_month=?").bind("conflicting-employee","test-uid","2026-08").run();
  const hidden=await requestMonthly("GET","test-uid",["attendance.own.view"]);
  assert.equal(hidden.status,200);
  assert.equal((await hidden.json()).summaries.length,0);
  const conflict=await requestMonthly("POST","test-uid",["attendance.export","attendance.view"]);
  assert.equal(conflict.status,409,await conflict.clone().text());
  assert.equal((await conflict.json()).message,"attendance_monthly_summary_identity_conflict");
  const preserved=await attendance.prepare("SELECT employee_doc_id,worked_minutes FROM attendance_monthly_summaries WHERE employee_uid=? AND year_month=?").bind("test-uid","2026-08").first();
  assert.equal(preserved.employee_doc_id,"conflicting-employee");
  assert.equal(preserved.worked_minutes,480);
  console.log("VERIFIED_MONTHLY_HTTP_PERMISSION_BOUNDARY");
  console.log("VERIFIED_MONTHLY_HTTP_OWN_READ");
  console.log("VERIFIED_MONTHLY_HTTP_409_CONFLICT");
  console.log("VERIFIED_MONTHLY_HTTP_SOURCE_PRESERVED");
});

for (const [name,checkInTime,checkOutTime,startTime,expectedReturnTime,financialEffect,expectedMinutes] of [
  ["unrelated-paid-permission","09:00","16:00","11:00","12:00","paid",60],
  ["partially-covered-lateness","09:00","16:00","08:00","08:30","paid",30],
  ["paid-permission-outside-shift","09:00","16:00","17:00","18:00","paid",60],
  ["early-arrival-with-unpaid-permission","07:30","15:30","11:00","11:30","unpaid",60],
  ["ordinary-unpaid-permission","08:00","16:00","11:00","12:00","unpaid",60],
]) test(`B03-E02 financial interval: ${name}`,async t=>{
  const {attendance,core}=await fixture(t);
  const options={externalAttendanceDb:attendance};
  const data={employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true};
  const seed=await adjust(attendance,core,{checkInTime:"08:00",checkOutTime:"16:00",operationId:"baseline-"+name});
  assert.equal(seed.status,200,await seed.clone().text());
  const baseline=await previewPayrollEntry(core,"main",data,actor,options);
  const punches=await adjust(attendance,core,{checkInTime,checkOutTime,operationId:"punches-"+name});
  assert.equal(punches.status,200,await punches.clone().text());
  const permission=await createPermissionRequest(core,"main",{id:"permission-"+name,employeeId:"test-employee",source:"admin_direct",date,startTime,expectedReturnTime,reason:"Isolated financial interval test",financialEffect},actor,options);
  assert.equal(permission.status,"returned");
  const before=await attendance.prepare("SELECT * FROM attendance_records ORDER BY id").all();
  const actual=await previewPayrollEntry(core,"main",data,actor,options);
  const summary=JSON.parse(actual.attendance_summary_json);
  const actualMinutes=Math.round(Number(summary.totalMissingHours)*60);
  const actualDeduction=baseline.net_salary_halalas-actual.net_salary_halalas;
  const expectedDeduction=Math.round(expectedMinutes*1250/60);
  console.log("FINANCIAL_INTERVAL_RESULT:",JSON.stringify({name,expectedMinutes,actualMinutes,expectedDeduction,actualDeduction}));
  assert.deepEqual(await attendance.prepare("SELECT * FROM attendance_records ORDER BY id").all(),before);
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_entries").first()).n,0);
  assert.equal(actualMinutes,expectedMinutes,name+" missing minutes");
  assert.equal(actualDeduction,expectedDeduction,name+" financial deduction");
});

for (const [name,checkInTime,checkOutTime,startTime,endTime,leaveType,expectedMinutes] of [
  ["paid-covers-lateness","12:00","16:00","08:00","12:00","emergency",0],
  ["paid-unrelated-to-lateness","09:00","16:00","12:00","16:00","emergency",60],
  ["paid-covers-early-departure","08:00","12:00","12:00","16:00","emergency",0],
  ["unpaid-inside-presence","08:00","16:00","11:00","12:00","unpaid",60],
  ["unpaid-overlaps-lateness","09:00","16:00","08:00","09:00","unpaid",60],
  ["unpaid-independent-of-lateness","09:00","16:00","11:00","12:00","unpaid",120],
]) test(`B03-E08 partial leave finance: ${name}`,async t=>{
  const {attendance,core}=await fixture(t);
  const options={externalAttendanceDb:attendance};
  await core.prepare("UPDATE employee_employment SET start_date=?,leave_balance=? WHERE employee_id=?").bind("2026-01-01",20,"test-employee").run();
  await setAnnualLeaveOpeningBalance(core,"main","test-employee",{days:20,effectiveDate:"2026-08-01",operationId:"opening-"+name,reason:"Isolated partial leave finance"},actor);
  const data={employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true};
  const seed=await adjust(attendance,core,{checkInTime:"08:00",checkOutTime:"16:00",operationId:"baseline-"+name});
  assert.equal(seed.status,200,await seed.clone().text());
  const baseline=await previewPayrollEntry(core,"main",data,actor,options);
  const punches=await adjust(attendance,core,{checkInTime,checkOutTime,operationId:"punches-"+name});
  assert.equal(punches.status,200,await punches.clone().text());
  const leave=await createLeave(core,"main",{id:"partial-"+name,requestId:"request-"+name,employeeId:"test-employee",leaveType,startDate:date,endDate:date,durationKind:"partial",partialStartTime:startTime,partialEndTime:endTime,daysCount:leaveType==="emergency"?0.5:0.125},actor,{registration:{source:"employee_request"}});
  const approved=await decideLeave(core,"main",leave.id,{status:"approved",entitlementAsOfDate:date},actor,options);
  assert.equal(approved.status,"approved");
  const actual=await previewPayrollEntry(core,"main",data,actor,options);
  const summary=JSON.parse(actual.attendance_summary_json);
  const expectedDeduction=Math.round(expectedMinutes*1250/60);
  const actualDeduction=baseline.net_salary_halalas-actual.net_salary_halalas;
  console.log("PARTIAL_LEAVE_FINANCE_RESULT:",JSON.stringify({name,expectedMinutes,expectedDeduction,actualDeduction,missingHours:summary.totalMissingHours,absenceOverlap:summary.absenceDeductionOverlapHours}));
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_entries").first()).n,0);
  assert.equal(actualDeduction,expectedDeduction,name+" financial deduction");
});

for (const [name,checkInTime,checkOutTime,startTime,endTime,effect,expectedMinutes] of [
  ["neutral-covers-lateness","09:00","16:00","08:00","09:00","none",0],
  ["neutral-unrelated-to-lateness","09:00","16:00","11:00","12:00","none",60],
  ["neutral-outside-shift","09:00","16:00","17:00","18:00","none",60],
  ["paid-with-compensation","09:00","16:30","08:00","08:30","paid",0],
  ["unpaid-with-compensation","09:00","17:00","08:00","09:00","unpaid",60],
  ["unpaid-inside-with-compensation","09:00","17:00","11:00","12:00","unpaid",60],
  ["paid-partial-early-departure","08:00","15:00","15:30","16:00","paid",30],
  ["paid-outside-early-departure","08:00","15:00","13:00","14:00","paid",60],
]) test(`B03-E12 combined financial intervals: ${name}`,async t=>{
  const {attendance,core}=await fixture(t);
  const options={externalAttendanceDb:attendance};
  const data={employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true};
  const seed=await adjust(attendance,core,{checkInTime:"08:00",checkOutTime:"16:00",operationId:"baseline-"+name});
  assert.equal(seed.status,200,await seed.clone().text());
  const baseline=await previewPayrollEntry(core,"main",data,actor,options);
  const punches=await adjust(attendance,core,{checkInTime,checkOutTime,operationId:"punches-"+name});
  assert.equal(punches.status,200,await punches.clone().text());
  const permission=await createPermissionRequest(core,"main",{id:"combined-"+name,employeeId:"test-employee",source:"admin_direct",date,startTime,expectedReturnTime:endTime,reason:"Combined financial interval test",financialEffect:effect},actor,options);
  assert.equal(permission.status,"returned");
  const before=await attendance.prepare("SELECT * FROM attendance_records ORDER BY id").all();
  const actual=await previewPayrollEntry(core,"main",data,actor,options);
  const summary=JSON.parse(actual.attendance_summary_json);
  const expectedDeduction=Math.round(expectedMinutes*1250/60);
  const actualDeduction=baseline.net_salary_halalas-actual.net_salary_halalas;
  console.log("COMBINED_FINANCIAL_RESULT:",JSON.stringify({name,expectedMinutes,expectedDeduction,actualDeduction,summary}));
  assert.deepEqual(await attendance.prepare("SELECT * FROM attendance_records ORDER BY id").all(),before);
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_entries").first()).n,0);
  assert.equal(actualDeduction,expectedDeduction,name+" financial deduction");
});


for(const minutes of [1,5,11,17,29,59]) test(`B03-E14 exact minute finance: ${minutes}`,async t=>{
  const {attendance,core}=await fixture(t);
  const options={externalAttendanceDb:attendance};
  const data={employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true};
  const seed=await adjust(attendance,core,{checkInTime:"08:00",checkOutTime:"16:00",operationId:"precision-baseline-"+minutes});
  assert.equal(seed.status,200,await seed.clone().text());
  const baseline=await previewPayrollEntry(core,"main",data,actor,options);
  const result=await adjust(attendance,core,{checkInTime:"08:"+String(minutes).padStart(2,"0"),checkOutTime:"16:00",operationId:"precision-"+minutes});
  assert.equal(result.status,200,await result.clone().text());
  const actual=await previewPayrollEntry(core,"main",data,actor,options);
  const summary=JSON.parse(actual.attendance_summary_json);
  const expected=Math.round(minutes*1250/60);
  const deduction=baseline.net_salary_halalas-actual.net_salary_halalas;
  console.log("EXACT_MINUTE_RESULT:",JSON.stringify({minutes,expected,actual:deduction,missingHours:summary.totalMissingHours}));
  assert.equal(deduction,expected,"Exact minute financial deduction");
});


for(const mode of ["missing-entry-version","unknown-entry-version","missing-snapshot-version","unknown-snapshot-version","missing-snapshot"]) test(`B03-E16 historical calculation guard: ${mode}`,async t=>{
  const {attendance,core,entry}=await lockedFixture(t);
  const original=JSON.parse(entry.attendance_summary_json);
  const snapshot=await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=?").bind(entry.id).first();
  assert.equal(original.attendanceCalculationVersion,"interval_minutes_v1");
  const approved=JSON.parse(snapshot.attendance_summary_json);
  assert.equal(approved.attendanceCalculationVersion,"interval_minutes_v1");
  if(mode==="missing-entry-version") delete original.attendanceCalculationVersion;
  if(mode==="unknown-entry-version") original.attendanceCalculationVersion="unsupported_version";
  if(mode==="missing-snapshot-version") delete approved.attendanceCalculationVersion;
  if(mode==="unknown-snapshot-version") approved.attendanceCalculationVersion="unsupported_version";
  let runtimeCore=core;
  if(mode.endsWith("entry-version")) {
    runtimeCore={...core,prepare(sql){
      const statement=core.prepare(sql);
      if(!/FROM\s+payroll_entries\b/i.test(sql)) return statement;
      const transform=row=>row && row.id===entry.id ? {...row,attendance_summary_json:JSON.stringify(original)} : row;
      const wrap=s=>({...s,bind(...args){return wrap(s.bind(...args));},async first(...args){return transform(await s.first(...args));},async all(...args){const result=await s.all(...args);return {...result,results:(result.results||[]).map(transform)};}});
      return wrap(statement);
    }};
  }
  if(mode.endsWith("snapshot-version") || mode==="missing-snapshot"){
    runtimeCore={...core,prepare(sql){
      const statement=core.prepare(sql);
      if(!/FROM\s+payroll_approval_snapshots\b/i.test(sql)) return statement;
      const transform=row=>row && row.id===snapshot.id ? (mode==="missing-snapshot"?null:{...row,attendance_summary_json:JSON.stringify(approved)}) : row;
      const wrap=s=>({...s,bind(...args){return wrap(s.bind(...args));},async first(...args){return transform(await s.first(...args));},async all(...args){const result=await s.all(...args);return {...result,results:(result.results||[]).map(transform).filter(Boolean)};}});
      return wrap(statement);
    }};
  }

  const before=await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(entry.id).first();
  const response=await adjust(attendance,runtimeCore,{checkInTime:"08:00",operationId:"historical-guard-"+mode});
  assert.equal(response.status,202,await response.clone().text());
  const payload=await response.json();
  assert.equal(payload.attendanceApplied,true);
  assert.equal(payload.fullyCompleted,false);
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_carryover_adjustments").first()).n,0);
  assert.deepEqual(await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(entry.id).first(),before);
  console.log("HISTORICAL_VERSION_GUARD_PASS:",mode);
});

for(const status of ["approved","paid"]) test(`B03-E16 historical exact minute finance: ${status}`,async t=>{
  const {attendance,core,entry}=await lockedFixture(t,status);
  const response=await adjust(attendance,core,{checkInTime:"08:01",operationId:"historical-precision-"+status});
  assert.equal(response.status,200,await response.clone().text());
  const adjustment=await core.prepare("SELECT * FROM payroll_carryover_adjustments WHERE status=?").bind("pending").first();
  assert.equal(adjustment.direction,"addition");
  assert.equal(adjustment.amount_halalas,1229);
  assert.deepEqual(await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(entry.id).first(),entry);
  console.log("HISTORICAL_PRECISION_PASS:",status,adjustment.amount_halalas);
});


test("B03-E20 immutable approval snapshot",async t=>{
  const {core,entry}=await lockedFixture(t);
  const snapshot=await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=?").bind(entry.id).first();
  assert.ok(snapshot);
  await assert.rejects(async()=>core.prepare("UPDATE payroll_approval_snapshots SET approved_net_halalas=0 WHERE id=?").bind(snapshot.id).run(),/payroll_approval_snapshot_immutable/);
  await assert.rejects(async()=>core.prepare("DELETE FROM payroll_approval_snapshots WHERE id=?").bind(snapshot.id).run(),/payroll_approval_snapshot_immutable/);
  await assert.rejects(async()=>core.prepare("INSERT OR REPLACE INTO payroll_approval_snapshots SELECT * FROM payroll_approval_snapshots WHERE id=?").bind(snapshot.id).run(),/payroll_approval_snapshot_duplicate/);
  assert.deepEqual(await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE id=?").bind(snapshot.id).first(),snapshot);
  assert.deepEqual(await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(entry.id).first(),entry);
  console.log("APPROVAL_SNAPSHOT_IMMUTABILITY_PASS");
});


import { createAbsence } from "./core/repositories/absences.js";

for(const [name,absenceType,firstIn,firstOut,secondIn,permissionEnd,expectedAbsence,expectedMissing] of [
  ["full-absence",null,null,null,"08:00",null,10000,0],
  ["absence-and-next-day-lateness",null,null,null,"09:00",null,10000,1250],
  ["recorded-absence-cannot-cover-next-day","full_day","08:00","16:00","09:00",null,10000,1250],
  ["half-day-same-day-overlap","half_day","12:00","16:00","08:00",null,5000,0],
  ["absent-with-paid-hour",null,null,null,"08:00","09:00",8750,0],
  ["absent-with-paid-half-shift",null,null,null,"08:00","12:00",5000,0],
]) test(`B03-E24 daily absence finance: ${name}`,async t=>{
  const {attendance,core}=await fixture(t);
  const options={externalAttendanceDb:attendance};
  const secondDate="2026-08-11";
  await replaceHrSchedules(core,"main","test-employee",[
    {id:"test-schedule",weekday:1,shiftTemplateId:"test-shift",active:true,effectiveFrom:date,effectiveTo:secondDate},
    {id:"second-schedule",weekday:2,shiftTemplateId:"test-shift",active:true,effectiveFrom:date,effectiveTo:secondDate},
  ]);
  if(firstIn){const response=await adjust(attendance,core,{checkInTime:firstIn,checkOutTime:firstOut,operationId:"absence-first-"+name});assert.equal(response.status,200,await response.clone().text());}
  const response=await adjust(attendance,core,{date:secondDate,checkInTime:secondIn,checkOutTime:"16:00",operationId:"absence-second-"+name});
  assert.equal(response.status,200,await response.clone().text());
  if(absenceType) await createAbsence(core,"main",{id:"absence-"+name,employeeId:"test-employee",date,type:absenceType},actor,options);
  if(permissionEnd) await createPermissionRequest(core,"main",{id:"absence-permission-"+name,employeeId:"test-employee",source:"admin_direct",date,startTime:"08:00",expectedReturnTime:permissionEnd,reason:"Isolated absence finance test",financialEffect:"paid"},actor,options);
  const actual=await previewPayrollEntry(core,"main",{employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true},actor,options);
  const summary=JSON.parse(actual.attendance_summary_json);
  const absence=Number(actual.absence_deduction_halalas);
  const missing=Number(actual.missing_hours_deduction_halalas);
  console.log("DAILY_ABSENCE_RESULT:",JSON.stringify({name,expectedAbsence,expectedMissing,absence,missing,approvedAbsenceDays:summary.approvedAbsenceDays,scheduledHours:summary.totalScheduledHours,missingMinutes:summary.totalMissingMinutes,overlapMinutes:summary.absenceDeductionOverlapMinutes}));
  assert.equal(summary.totalScheduledHours,16);
  assert.equal(absence,expectedAbsence,"Absence financial deduction");
  assert.equal(missing,expectedMissing,"Missing-hours financial deduction");
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_entries").first()).n,0);
});


for(const absenceType of ["full_day","half_day"]) test(`B03-E26 duplicate absence finance: ${absenceType}`,async t=>{
  const {attendance,core}=await fixture(t);
  const options={externalAttendanceDb:attendance};
  await core.prepare("UPDATE employee_employment SET start_date=? WHERE employee_id=?").bind("2026-01-01","test-employee").run();
  const leave=await createLeave(core,"main",{id:"duplicate-leave-"+absenceType,requestId:"duplicate-request-"+absenceType,employeeId:"test-employee",leaveType:"unpaid",startDate:date,endDate:date,durationKind:"full_day",daysCount:1},actor,{registration:{source:"employee_request"}});
  const approved=await decideLeave(core,"main",leave.id,{status:"approved",entitlementAsOfDate:date},actor,options);
  assert.equal(approved.status,"approved");
  const data={employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true};
  const baseline=await previewPayrollEntry(core,"main",data,actor,options);
  assert.equal(Number(baseline.absence_deduction_halalas),10000);
  await createAbsence(core,"main",{id:"duplicate-absence-"+absenceType,employeeId:"test-employee",date,type:absenceType},actor,options);
  const actual=await previewPayrollEntry(core,"main",data,actor,options);
  const summary=JSON.parse(actual.attendance_summary_json);
  console.log("DUPLICATE_ABSENCE_RESULT:",JSON.stringify({absenceType,expected:10000,actual:actual.absence_deduction_halalas,approvedAbsenceDays:summary.approvedAbsenceDays}));
  assert.equal(Number(actual.absence_deduction_halalas),10000);
  assert.equal(Number(actual.missing_hours_deduction_halalas),0);
  assert.equal(actual.net_salary_halalas,baseline.net_salary_halalas);
});


for(const [name,absenceType,unpaidLeave,expectedCode] of [
  ["full-absence-with-presence","full_day",false,"absence_presence_conflict"],
  ["half-absence-with-full-presence","half_day",false,"absence_presence_conflict"],
  ["unpaid-leave-with-presence",null,true,"unpaid_leave_presence_conflict"],
  ["clean-presence",null,false,null],
]) test(`B03-F04 financial evidence detection: ${name}`,async t=>{
  const {attendance,core}=await fixture(t);
  const options={externalAttendanceDb:attendance};
  const response=await adjust(attendance,core,{checkInTime:"08:00",checkOutTime:"16:00",operationId:"conflict-"+name});
  assert.equal(response.status,200,await response.clone().text());
  if(absenceType) await createAbsence(core,"main",{id:"conflict-absence-"+name,employeeId:"test-employee",date,type:absenceType},actor,options);
  if(unpaidLeave){
    await core.prepare("UPDATE employee_employment SET start_date=? WHERE employee_id=?").bind("2026-01-01","test-employee").run();
    const leave=await createLeave(core,"main",{id:"conflict-leave",requestId:"conflict-request",employeeId:"test-employee",leaveType:"unpaid",startDate:date,endDate:date,durationKind:"full_day",daysCount:1},actor,{registration:{source:"employee_request"}});
    const approved=await decideLeave(core,"main",leave.id,{status:"approved",entitlementAsOfDate:date},actor,options);
    assert.equal(approved.status,"approved");
  }
  const actual=await previewPayrollEntry(core,"main",{employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true},actor,options);
  const summary=JSON.parse(actual.attendance_summary_json);
  console.log("FINANCIAL_EVIDENCE_RESULT:",JSON.stringify({name,expectedCode,conflicts:summary.financialEvidenceConflicts??null}));
  assert.ok(Array.isArray(summary.financialEvidenceConflicts),"Canonical conflict evidence must be present");
  if(expectedCode){assert.ok(summary.financialEvidenceConflicts.some(item=>item.code===expectedCode&&item.date===date),"Expected dated financial conflict");}
  else assert.deepEqual(summary.financialEvidenceConflicts,[]);
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_entries").first()).n,0);
});


for(const [name,paidStart,paidEnd,unpaidStart,unpaidEnd,expectedMinutes] of [
  ["partial-overlap","08:00","09:00","08:30","09:30",30],
  ["complete-overlap","08:00","10:00","08:00","10:00",120],
  ["adjacent","08:00","09:00","09:00","10:00",0],
  ["separate","08:00","09:00","11:00","12:00",0],
  ["outside-shift","17:00","18:00","17:30","18:30",0],
  ["clipped-to-shift","07:00","09:00","07:30","08:30",30],
]) test(`B03-F04-E permission overlap: ${name}`,async t=>{
  const {attendance,core}=await fixture(t);
  const options={externalAttendanceDb:attendance};
  const response=await adjust(attendance,core,{checkInTime:"08:00",checkOutTime:"16:00",operationId:"overlap-"+name});
  assert.equal(response.status,200,await response.clone().text());
  await createPermissionRequest(core,"main",{id:"paid-"+name,employeeId:"test-employee",source:"admin_direct",date,startTime:paidStart,expectedReturnTime:paidEnd,reason:"Paid fixture",financialEffect:"paid"},actor,options);
  await createPermissionRequest(core,"main",{id:"unpaid-"+name,employeeId:"test-employee",source:"admin_direct",date,startTime:"20:00",expectedReturnTime:"21:00",reason:"Unpaid fixture",financialEffect:"unpaid"},actor,options);
  const update=await core.prepare("UPDATE employee_permission_requests SET requested_exit_time=?,expected_return_time=?,actual_exit_time=?,actual_return_time=? WHERE salon_id=? AND employee_id=? AND id=?").bind(unpaidStart,unpaidEnd,unpaidStart,unpaidEnd,"main","test-employee","unpaid-"+name).run();
  assert.equal(update.meta.changes,1);
  const data={employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true};
  const actual=await previewPayrollEntry(core,"main",data,actor,options);
  const summary=JSON.parse(actual.attendance_summary_json);
  const conflicts=summary.financialEvidenceConflicts.filter(item=>item.code==="paid_unpaid_overlap");
  console.log("PERMISSION_OVERLAP_RESULT:",JSON.stringify({name,expectedMinutes,conflicts}));
  assert.deepEqual(conflicts,expectedMinutes?[{date,code:"paid_unpaid_overlap",minutes:expectedMinutes}]:[]);
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_entries").first()).n,0);
});


for(const [name,absenceType,expectedBlocked] of [["full-absence","full_day",true],["half-absence","half_day",true],["clean",null,false]]) test(`B03-F04-F conflict approval: ${name}`,async t=>{
  const {attendance,core}=await fixture(t);
  const options={externalAttendanceDb:attendance};
  const response=await adjust(attendance,core,{checkInTime:"08:00",checkOutTime:"16:00",operationId:"approval-conflict-"+name});
  assert.equal(response.status,200,await response.clone().text());
  if(absenceType) await createAbsence(core,"main",{id:"approval-absence-"+name,employeeId:"test-employee",date,type:absenceType},actor,options);
  const entry=await upsertPayrollEntry(core,"main",{id:"test-payroll",employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true},actor,options);
  const before=await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(entry.id).first();
  if(expectedBlocked){
    await assert.rejects(()=>approvePayrollEntry(core,"main",entry.id,actor,options),/core_payroll:payroll_financial_evidence_conflict/);
    assert.deepEqual(await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(entry.id).first(),before);
    assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_approval_snapshots WHERE payroll_entry_id=?").bind(entry.id).first()).n,0);
  }else{
    await approvePayrollEntry(core,"main",entry.id,actor,options);
    assert.equal((await core.prepare("SELECT status FROM payroll_entries WHERE id=?").bind(entry.id).first()).status,"approved");
    assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_approval_snapshots WHERE payroll_entry_id=?").bind(entry.id).first()).n,1);
  }
  console.log("FINANCIAL_APPROVAL_BOUNDARY_PASS:",name);
});


for(const lockedStatus of ["approved","paid"]) test(`B03-F05-R3 historical conflict boundary: ${lockedStatus}`,async t=>{
  const {attendance,core,entry}=await lockedFixture(t,lockedStatus);
  const options={externalAttendanceDb:attendance};
  const beforeSnapshots=(await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=? ORDER BY id").bind(entry.id).all()).results;
  const leave=await createLeave(core,"main",{id:"historical-conflict-"+lockedStatus,employeeId:"test-employee",leaveType:"unpaid",startDate:date,endDate:date},actor);
  const result=await decideLeave(core,"main",leave.id,{status:"approved"},actor,options);
  assert.equal(result.status,"approved");
  assert.equal(result.payrollReconciliation.fullyCompleted,false);
  const job=await core.prepare("SELECT * FROM hr_payroll_operations WHERE json_extract(response_json,'$.sourceId')=? ORDER BY created_at DESC LIMIT 1").bind(leave.id).first();
  assert.ok(job,"Conflict must retain a recoverable operation");
  assert.match(String(job.last_error),/payroll_financial_evidence_conflict/);
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_carryover_adjustments").first()).n,0);
  assert.deepEqual(await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(entry.id).first(),entry);
  assert.deepEqual((await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=? ORDER BY id").bind(entry.id).all()).results,beforeSnapshots);
  console.log("HISTORICAL_CONFLICT_BOUNDARY_PASS:",lockedStatus);
});


for(const lockedStatus of ["approved","paid"]) test(`B03-F05-R4 historical conflict recovery: ${lockedStatus}`,async t=>{
  const {attendance,core,entry}=await lockedFixture(t,lockedStatus);
  const options={externalAttendanceDb:attendance};
  const beforeSnapshots=(await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=? ORDER BY id").bind(entry.id).all()).results;
  const leave=await createLeave(core,"main",{id:"recover-conflict-"+lockedStatus,employeeId:"test-employee",leaveType:"unpaid",startDate:date,endDate:date},actor);
  const result=await decideLeave(core,"main",leave.id,{status:"approved"},actor,options);
  assert.equal(result.payrollReconciliation.fullyCompleted,false);
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_carryover_adjustments").first()).n,0);
  const cancelled=await decideLeave(core,"main",leave.id,{status:"rejected",hrNote:"Resolve contradictory leave evidence"},actor,options);
  assert.equal(cancelled.status,"rejected");
  for(let i=0;i<3;i++){
    await core.prepare("UPDATE hr_payroll_operations SET next_attempt_at='1970-01-01' WHERE status='pending'").run();
    await recoverHrPayrollOperations(core,options);
  }
  const jobs=(await core.prepare("SELECT * FROM hr_payroll_operations WHERE json_extract(response_json,'$.sourceId')=?").bind(leave.id).all()).results;
  assert.ok(jobs.length>0);
  console.log("HISTORICAL_RECOVERY_RESULT:",JSON.stringify({lockedStatus,jobs:jobs.map(j=>({status:j.status,error:j.last_error}))}));
  assert.ok(jobs.every(j=>j.status==="completed"),"Resolved conflict must not leave pending reconciliation");
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_carryover_adjustments WHERE status<>'void'").first()).n,0);
  assert.deepEqual(await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(entry.id).first(),entry);
  assert.deepEqual((await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=? ORDER BY id").bind(entry.id).all()).results,beforeSnapshots);
});


const historicalLeaveDate = "2026-08-11";
async function lockedLeaveFixture(t,status="paid"){
  const {attendance,core}=await fixture(t);
  const options={externalAttendanceDb:attendance};
  await core.prepare("UPDATE employee_employment SET start_date=? WHERE employee_id=?").bind("2026-01-01","test-employee").run();
  await replaceHrSchedules(core,"main","test-employee",[
    {id:"test-schedule",weekday:1,shiftTemplateId:"test-shift",active:true,effectiveFrom:date,effectiveTo:historicalLeaveDate},
    {id:"historical-leave-schedule",weekday:2,shiftTemplateId:"test-shift",active:true,effectiveFrom:date,effectiveTo:historicalLeaveDate},
  ]);
  const response=await adjust(attendance,core,{checkInTime:"09:00",checkOutTime:"16:00",operationId:"historical-leave-seed"});
  assert.equal(response.status,200,await response.clone().text());
  const draft=await upsertPayrollEntry(core,"main",{id:"test-payroll",employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true},actor,options);
  assert.equal(Number(draft.absence_deduction_halalas),10000);
  assert.equal(Number(draft.missing_hours_deduction_halalas),1250);
  assert.deepEqual(JSON.parse(draft.attendance_summary_json).financialEvidenceConflicts,[]);
  await approvePayrollEntry(core,"main",draft.id,actor,options);
  if(status==="paid") await markPayrollEntryPaid(core,"main",draft.id,actor);
  const entry=await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(draft.id).first();
  return {attendance,core,entry};
}

for(const status of ["approved","paid"]) test(`B03-F05-R6 historical leave fixture: ${status}`,async t=>{
  const {attendance,core,entry}=await lockedLeaveFixture(t,status);
  const options={externalAttendanceDb:attendance};
  assert.equal(entry.status,status);
  const leave=await createLeave(core,"main",{id:"valid-historical-unpaid-"+status,employeeId:"test-employee",leaveType:"unpaid",startDate:historicalLeaveDate,endDate:historicalLeaveDate},actor);
  const result=await decideLeave(core,"main",leave.id,{status:"approved"},actor,options);
  assert.equal(result.payrollReconciliation.fullyCompleted,true);
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_carryover_adjustments WHERE status<>'void'").first()).n,0);
  assert.deepEqual(await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(entry.id).first(),entry);
  console.log("VALID_HISTORICAL_LEAVE_FIXTURE_PASS:",status);
});


for(const status of ["approved","paid"]) test(`B03-F05-R7 paid leave financial recovery: ${status}`,async t=>{
  const {attendance,core,entry}=await lockedLeaveFixture(t,status);
  const options={externalAttendanceDb:attendance};
  const snapshots=(await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=? ORDER BY id").bind(entry.id).all()).results;
  await setAnnualLeaveOpeningBalance(core,"main","test-employee",{days:20,effectiveDate:"2026-08-01",operationId:"opening-recovery-"+status,reason:"Historical recovery test"},actor);
  const leave=await createLeave(core,"main",{id:"paid-recovery-"+status,employeeId:"test-employee",leaveType:"annual",startDate:historicalLeaveDate,endDate:historicalLeaveDate},actor);
  const offline={...core,prepare(sql){if(sql.includes("FROM payroll_entries")) throw new Error("ISOLATED_PAYROLL_OFFLINE");return core.prepare(sql);}};
  const result=await decideLeave(offline,"main",leave.id,{status:"approved",entitlementAsOfDate:historicalLeaveDate},actor,options);
  assert.equal(result.status,"approved");
  assert.equal(result.payrollReconciliation.fullyCompleted,false);
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_carryover_adjustments").first()).n,0);
  await core.prepare("UPDATE hr_payroll_operations SET next_attempt_at='1970-01-01' WHERE status='pending'").run();
  await recoverHrPayrollOperations(core,options);
  const job=await core.prepare("SELECT * FROM hr_payroll_operations WHERE json_extract(response_json,'$.sourceId')=?").bind(leave.id).first();
  assert.equal(job.status,"completed",job.last_error);
  const readCarryovers=async()=> (await core.prepare("SELECT * FROM payroll_carryover_adjustments WHERE status='pending'").all()).results;
  const rows=await readCarryovers();
  assert.equal(rows.length,1);
  assert.equal(rows[0].direction,"addition");
  assert.equal(rows[0].amount_halalas,10000);
  await recoverHrPayrollOperations(core,options);
  const replay=await decideLeave(core,"main",leave.id,{status:"approved",entitlementAsOfDate:historicalLeaveDate},actor,options);
  assert.equal(replay.idempotent,true);
  assert.deepEqual(await readCarryovers(),rows);
  assert.deepEqual(await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(entry.id).first(),entry);
  assert.deepEqual((await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=? ORDER BY id").bind(entry.id).all()).results,snapshots);
  console.log("PAID_LEAVE_FINANCIAL_RECOVERY_PASS:",status,rows[0].amount_halalas);
});


for(const status of ["approved","paid"]) test(`B03-F05-R10 administrative paid leave finance: ${status}`,async t=>{
  const {attendance,core,entry}=await lockedLeaveFixture(t,status);
  const directActor=await seedAdminDirectLeaveAuthority(core);
  const options={externalAttendanceDb:attendance};
  const snapshots=(await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=? ORDER BY id").bind(entry.id).all()).results;
  await setAnnualLeaveOpeningBalance(core,"main","test-employee",{days:20,effectiveDate:"2026-08-01",operationId:"direct-paid-opening-"+status,reason:"Administrative paid leave fixture"},actor);
  const data={operationId:"direct-paid-"+status,employeeId:"test-employee",leaveType:"annual",startDate:historicalLeaveDate,endDate:historicalLeaveDate,durationKind:"full_day",reason:"Historical administrative paid leave"};
  const result=await registerAdminDirectLeave(core,"main",data,directActor,options);
  assert.equal(result.status,"approved");
  assert.equal(result.registration_source,"admin_direct");
  assert.equal(result.payrollReconciliation.fullyCompleted,true);
  const readCarryovers=async()=> (await core.prepare("SELECT * FROM payroll_carryover_adjustments WHERE status='pending'").all()).results;
  const rows=await readCarryovers();
  assert.equal(rows.length,1);
  assert.equal(rows[0].direction,"addition");
  assert.equal(rows[0].amount_halalas,10000);
  const replay=await registerAdminDirectLeave(core,"main",data,directActor,options);
  assert.equal(replay.id,result.id);
  assert.deepEqual(await readCarryovers(),rows);
  const cancellation=await decideLeave(core,"main",result.id,{status:"rejected",hrNote:"Cancel administrative paid leave"},directActor,options);
  assert.equal(cancellation.status,"rejected");
  assert.equal(cancellation.payrollReconciliation.fullyCompleted,true);
  assert.equal((await readCarryovers()).length,0);
  assert.deepEqual(await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(entry.id).first(),entry);
  assert.deepEqual((await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=? ORDER BY id").bind(entry.id).all()).results,snapshots);
  console.log("ADMINISTRATIVE_PAID_LEAVE_FINANCE_PASS:",status,10000);
});


for(const approvalMode of ["standard","late"]) for(const scenario of ["amount","direction","new-carryover","void","employee","target-month","clean"]) test(`B03-F06-B3 atomic carryover race: ${approvalMode}/${scenario}`,async t=>{
  const {attendance,core}=await fixture(t);
  const options={externalAttendanceDb:attendance};
  const response=await adjust(attendance,core,{checkInTime:"08:00",checkOutTime:"16:00",operationId:"carryover-race-seed"});
  assert.equal(response.status,200,await response.clone().text());
  const draft=await upsertPayrollEntry(core,"main",{id:"test-payroll",employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true},actor,options);
  const insertCarryover=async id=>core.prepare("INSERT INTO payroll_carryover_adjustments (id,salon_id,employee_id,source_payroll_month,target_payroll_month,source_payroll_entry_id,source_snapshot_id,direction,amount_halalas,approved_net_halalas,recalculated_net_halalas,reason,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(id,"main","test-employee","2026-07","2026-08","source-payroll-"+id,"source-snapshot-"+id,"addition",10000,300000,310000,"Race fixture","pending","2026-08-01T00:00:00Z","2026-08-01T00:00:00Z").run();
  await insertCarryover("race-original");
  let injected=false;
  const wrapped={...core,prepare:core.prepare.bind(core),async batch(statements){
    if(!injected){
      const isApproval=statements.some(statement=>String(statement.__sql ?? statement.sql ?? "").includes("payroll_approval_transaction_guards"));
      if(isApproval){
        injected=true;
        if(scenario==="amount") await core.prepare("UPDATE payroll_carryover_adjustments SET amount_halalas=20000 WHERE id=?").bind("race-original").run();
        if(scenario==="direction") await core.prepare("UPDATE payroll_carryover_adjustments SET direction='deduction' WHERE id=?").bind("race-original").run();
        if(scenario==="new-carryover") await insertCarryover("race-new");
        if(scenario==="void") await core.prepare("UPDATE payroll_carryover_adjustments SET status='void' WHERE id=?").bind("race-original").run();
        if(scenario==="employee") await core.prepare("UPDATE payroll_carryover_adjustments SET employee_id=? WHERE id=?").bind("different-employee","race-original").run();
        if(scenario==="target-month") await core.prepare("UPDATE payroll_carryover_adjustments SET target_payroll_month=? WHERE id=?").bind("2026-09","race-original").run();
      }
    }
    return core.batch(statements);
  }};
  const approve=()=>approvalMode==="late" ? recordLatePayrollApproval(wrapped,"main",draft.id,{approvalDate:"2026-08-28",approvedNetHalalas:Number(draft.net_salary_halalas)+10000,reason:"Historical carryover concurrency test"},actor,options) : approvePayrollEntry(wrapped,"main",draft.id,actor,options);
  if(scenario==="clean"){
    await approve();
  }else{
    await assert.rejects(approve,/payroll_carryover_authority_mismatch|transition_matches|approval_concurrent_mutation|approval_evidence/);
  }
  assert.equal(injected,true,"Race injection must reach the actual approval batch");
  const entry=await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(draft.id).first();
  const snapshots=(await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=?").bind(draft.id).all()).results;
  const applied=(await core.prepare("SELECT * FROM payroll_carryover_adjustments WHERE status='applied'").all()).results;
  if(scenario==="clean"){
    assert.equal(entry.status,"approved");
    assert.equal(snapshots.length,1);
    assert.equal(applied.length,1);
    assert.equal(applied[0].amount_halalas,10000);
  }else{
    assert.equal(entry.status,"draft");
    assert.equal(snapshots.length,0);
    assert.equal(applied.length,0);
  }
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_approval_transaction_guards").first()).n,0);
  console.log("ATOMIC_CARRYOVER_RACE_PASS:",approvalMode,scenario);
});


test("B03-F06-B6-C1 carryover reopen lifecycle",async t=>{
  const {attendance,core}=await fixture(t);
  const options={externalAttendanceDb:attendance};
  const response=await adjust(attendance,core,{checkInTime:"08:00",checkOutTime:"16:00",operationId:"reopen-lifecycle-seed"});
  assert.equal(response.status,200,await response.clone().text());
  const draft=await upsertPayrollEntry(core,"main",{id:"test-payroll",employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true},actor,options);
  const baseline=Number(draft.net_salary_halalas);
  await core.prepare("INSERT INTO payroll_carryover_adjustments (id,salon_id,employee_id,source_payroll_month,target_payroll_month,source_payroll_entry_id,source_snapshot_id,direction,amount_halalas,approved_net_halalas,recalculated_net_halalas,reason,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind("reopen-carryover","main","test-employee","2026-07","2026-08","source-payroll-reopen","source-snapshot-reopen","addition",10000,300000,310000,"Reopen lifecycle fixture","pending","2026-08-01T00:00:00Z","2026-08-01T00:00:00Z").run();
  const readCarryover=()=>core.prepare("SELECT * FROM payroll_carryover_adjustments WHERE id=?").bind("reopen-carryover").first();
  const readSnapshots=async()=> (await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=? ORDER BY approval_version").bind(draft.id).all()).results;
  const first=await approvePayrollEntry(core,"main",draft.id,actor,options);
  assert.equal(first.status,"approved");
  assert.equal(Number(first.net_salary_halalas),baseline+10000);
  assert.equal((await readCarryover()).status,"applied");
  const originalSnapshots=await readSnapshots();
  assert.equal(originalSnapshots.length,1);
  assert.equal(originalSnapshots[0].approval_version,1);
  const reopened=await reopenPayrollEntry(core,"main",draft.id,{status:"draft",reason:"Lifecycle verification"},actor);
  assert.equal(reopened.status,"draft");
  assert.equal(reopened.approved_at,null);
  const pending=await readCarryover();
  assert.equal(pending.status,"pending");
  assert.equal(pending.amount_halalas,10000);
  assert.equal(pending.target_payroll_entry_id,null);
  assert.equal(pending.applied_at,null);
  assert.deepEqual(await readSnapshots(),originalSnapshots);
  const second=await approvePayrollEntry(core,"main",draft.id,actor,options);
  assert.equal(second.status,"approved");
  assert.equal(Number(second.net_salary_halalas),baseline+10000);
  const applied=await readCarryover();
  assert.equal(applied.status,"applied");
  assert.equal(applied.amount_halalas,10000);
  assert.equal(applied.target_payroll_entry_id,draft.id);
  const snapshots=await readSnapshots();
  assert.equal(snapshots.length,2);
  assert.deepEqual(snapshots[0],originalSnapshots[0]);
  assert.equal(snapshots[1].approval_version,2);
  assert.equal(snapshots[1].approved_net_halalas,snapshots[0].approved_net_halalas);
  await approvePayrollEntry(core,"main",draft.id,actor,options);
  assert.deepEqual(await readSnapshots(),snapshots);
  assert.deepEqual(await readCarryover(),applied);
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_approval_transaction_guards").first()).n,0);
  console.log("CARRYOVER_REOPEN_LIFECYCLE_PASS");
});


for(const scenario of ["updated-at","approved-at","approved-by","same-timestamp-net","downstream-applied","historical-recorded","historical-void","clean"]) test(`B03-F06-B6-C2 reopen race: ${scenario}`,async t=>{
  const {attendance,core}=await fixture(t);
  const options={externalAttendanceDb:attendance};
  const response=await adjust(attendance,core,{checkInTime:"08:00",checkOutTime:"16:00",operationId:"reopen-race-seed"});
  assert.equal(response.status,200,await response.clone().text());
  const draft=await upsertPayrollEntry(core,"main",{id:"test-payroll",employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true},actor,options);
  const approved=await approvePayrollEntry(core,"main",draft.id,actor,options);
  assert.equal(approved.status,"approved");
  const readEntry=()=>core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(draft.id).first();
  const readSnapshots=async()=> (await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=? ORDER BY approval_version").bind(draft.id).all()).results;
  const originalSnapshots=await readSnapshots();
  assert.equal(originalSnapshots.length,1);
  let injected=false;
  let concurrentEntry=null;
  let concurrentHistorical=null;
  let concurrentCarryovers=null;
  const wrapped={...core,async batch(statements){
    if(!injected && statements.some(statement=>String(statement.__sql ?? "").includes("payroll_approval_transaction_guards"))){
      injected=true;
      if(scenario==="updated-at") await core.prepare("UPDATE payroll_entries SET updated_at=? WHERE id=?").bind("2026-12-08T00:00:00Z",draft.id).run();
      if(scenario==="approved-at") await core.prepare("UPDATE payroll_entries SET approved_at=? WHERE id=?").bind("2026-08-28T00:00:00Z",draft.id).run();
      if(scenario==="same-timestamp-net") await core.prepare("UPDATE payroll_entries SET net_salary_halalas=net_salary_halalas+1 WHERE id=?").bind(draft.id).run();
      if(scenario==="approved-by") await core.prepare("UPDATE payroll_entries SET approved_by_uid=? WHERE id=?").bind("concurrent-approver",draft.id).run();
      if(scenario==="downstream-applied") await core.prepare("INSERT INTO payroll_carryover_adjustments (id,salon_id,employee_id,source_payroll_month,target_payroll_month,source_payroll_entry_id,source_snapshot_id,direction,amount_halalas,approved_net_halalas,recalculated_net_halalas,reason,status,target_payroll_entry_id,applied_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind("reopen-downstream","main","test-employee","2026-08","2026-09",draft.id,originalSnapshots[0].id,"addition",10000,300000,310000,"Concurrent downstream fixture","applied","downstream-payroll","2026-09-30T00:00:00Z","2026-09-30T00:00:00Z","2026-09-30T00:00:00Z").run();
      if(scenario==="historical-recorded" || scenario==="historical-void"){
        const {payrollSettlementFingerprint,buildPayrollSettlementOperationStatement}=await import("./core/payroll-settlement-identity.js");
        const now="2026-09-01T00:00:00Z";
        const settlementId="reopen-historical";
        const identity={kind:"record",salonId:"main",operationId:"historical-reopen-race-op",settlementId,actorUid:actor.uid,sourcePayrollEntryId:draft.id,direction:"addition",amountHalalas:10000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Concurrent historical settlement fixture",reference:null,note:null,createdAt:now};
        const proof=buildPayrollSettlementOperationStatement({...identity,fingerprint:await payrollSettlementFingerprint(identity)});
        await core.batch([
          core.prepare("INSERT INTO payroll_historical_settlements (id,salon_id,employee_id,source_payroll_month,source_payroll_entry_id,source_snapshot_id,direction,amount_halalas,settlement_method,settlement_date,reason,status,operation_id,recorded_by_uid,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(settlementId,"main","test-employee","2026-08",draft.id,originalSnapshots[0].id,identity.direction,identity.amountHalalas,identity.settlementMethod,identity.settlementDate,identity.reason,"recorded",identity.operationId,actor.uid,now,now),
          core.prepare(proof.sql).bind(...proof.params),
        ]);
        if(scenario==="historical-void"){
          const voidIdentity={kind:"void",salonId:"main",operationId:"historical-reopen-race-void-op",settlementId,actorUid:actor.uid,reason:"Concurrent historical void fixture",createdAt:now};
          const voidProof=buildPayrollSettlementOperationStatement({...voidIdentity,fingerprint:await payrollSettlementFingerprint(voidIdentity)});
          await core.batch([
            core.prepare("UPDATE payroll_historical_settlements SET status=?,voided_at=?,voided_by_uid=?,void_reason=?,updated_at=? WHERE salon_id=? AND id=? AND status=?").bind("void",now,actor.uid,voidIdentity.reason,now,"main",settlementId,"recorded"),
            core.prepare(voidProof.sql).bind(...voidProof.params),
          ]);
        }
        const evidence=await core.prepare("SELECT * FROM payroll_historical_settlement_operations WHERE salon_id=? AND settlement_id=?").bind("main",settlementId).all();
        assert.equal(evidence.results.length,scenario==="historical-void"?2:1);
        assert.deepEqual(core.database.prepare("PRAGMA foreign_key_check").all(),[]);
        console.log("VERIFIED_CONCURRENT_HISTORICAL_FIXTURE_EVIDENCE:",scenario);
      }
      concurrentHistorical=(await core.prepare("SELECT * FROM payroll_historical_settlements ORDER BY id").all()).results;
      concurrentEntry=await readEntry();
      concurrentCarryovers=(await core.prepare("SELECT * FROM payroll_carryover_adjustments ORDER BY id").all()).results;
    }
    return core.batch(statements);
  }};
  const reopen=()=>reopenPayrollEntry(wrapped,"main",draft.id,{status:"draft",reason:"Concurrent reopen verification"},actor);
  if(scenario==="clean" || scenario==="historical-void"){
    const result=await reopen();
    assert.equal(result.status,"draft");
  }else{
    await assert.rejects(reopen,asyncError=>{
      const normalized=normalizePayrollTestError(asyncError);
      assert.equal(normalized.status,409);
      assert.ok(["core_payroll:transaction_guard_conflict","core_payroll:reopen_concurrent_mutation"].includes(normalized.code),`Unexpected reopen conflict: ${normalized.code}`);
      return true;
    });
    assert.deepEqual(await readEntry(),concurrentEntry);
    assert.equal((await readEntry()).status,"approved");
    assert.deepEqual((await core.prepare("SELECT * FROM payroll_carryover_adjustments ORDER BY id").all()).results,concurrentCarryovers);
  }
  assert.equal(injected,true,"Reopen transaction injection must execute");
  assert.deepEqual(await readSnapshots(),originalSnapshots);
  assert.deepEqual((await core.prepare("SELECT * FROM payroll_historical_settlements ORDER BY id").all()).results,concurrentHistorical);
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_approval_transaction_guards").first()).n,0);
  console.log("REOPEN_ATOMIC_RACE_PASS:",scenario);
});


for(const scenario of ["lifecycle","reopen-race","double-settlement"]) test(`B03-F06-B6-C4 historical settlement authority: ${scenario}`,async t=>{
  const {attendance,core,entry}=await lockedFixture(t,"approved");
  const options={externalAttendanceDb:attendance};
  const response=await adjust(attendance,core,{checkInTime:"08:00",operationId:"historical-settlement-correction"});
  assert.equal(response.status,200,await response.clone().text());
  const readCarryovers=async()=> (await core.prepare("SELECT * FROM payroll_carryover_adjustments WHERE status='pending' ORDER BY id").all()).results;
  const readSettlements=async()=> (await core.prepare("SELECT * FROM payroll_historical_settlements ORDER BY id").all()).results;
  const readSnapshots=async()=> (await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=? ORDER BY id").bind(entry.id).all()).results;
  const originalSnapshots=await readSnapshots();
  const initial=await readCarryovers();
  assert.equal(initial.length,1);
  assert.equal(initial[0].amount_halalas,1250);
  assert.equal(initial[0].direction,"addition");
  const data={sourcePayrollEntryId:entry.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Isolated settlement verification",operationId:"historical-primary"};
  if(scenario==="lifecycle"){
    const first=await recordPayrollHistoricalSettlement(core,"main",data,actor,options);
    assert.equal(first.settlement.amount_halalas,1000);
    assert.equal(first.settlement.status,"recorded");
    assert.equal((await readCarryovers())[0].amount_halalas,250);
    const replay=await recordPayrollHistoricalSettlement(core,"main",data,actor,options);
    assert.equal(replay.replayed,true);
    assert.equal((await readSettlements()).length,1);
    await voidPayrollHistoricalSettlement(core,"main",first.settlement.id,{reason:"Isolated void verification"},actor,options);
    assert.equal((await readSettlements())[0].status,"void");
    assert.equal((await readCarryovers())[0].amount_halalas,1250);
    const stable=await readCarryovers();
    const voidReplay=await voidPayrollHistoricalSettlement(core,"main",first.settlement.id,{reason:"Isolated void verification"},actor,options);
    assert.equal(voidReplay.replayed,true);
    assert.deepEqual(await readCarryovers(),stable);
    assert.deepEqual(await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(entry.id).first(),entry);
  }else{
    let injected=false;
    let concurrentState=null;
    const wrapped={...core,async batch(statements){
      if(!injected && statements.some(statement=>String(statement.__sql ?? "").includes("INSERT INTO payroll_historical_settlements"))){
        injected=true;
        if(scenario==="reopen-race"){
          const reopened=await reopenPayrollEntry(core,"main",entry.id,{reason:"Concurrent reopen verification"},actor);
          assert.equal(reopened.status,"draft");
        }else{
          const concurrent=await recordPayrollHistoricalSettlement(core,"main",{...data,operationId:"historical-concurrent"},actor,options);
          assert.equal(concurrent.settlement.status,"recorded");
        }
        concurrentState={settlements:await readSettlements(),carryovers:await readCarryovers(),entry:await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(entry.id).first()};
      }
      return core.batch(statements);
    }};
    let rejected=false;
    try{await recordPayrollHistoricalSettlement(wrapped,"main",data,actor,options);}catch(error){assert.equal(error.status,409);assert.equal(error.code,"core_payroll:carryover_concurrent_mutation");rejected=true;console.log("HISTORICAL_SETTLEMENT_REJECTION:",scenario,error.code);}
    assert.equal(injected,true,"Settlement transaction injection must execute");
    assert.deepEqual(await readSettlements(),concurrentState.settlements,"Rejected operation must not commit a settlement");
    assert.deepEqual(await readCarryovers(),concurrentState.carryovers,"Rejected operation must not alter the concurrent residual");
    assert.deepEqual(await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(entry.id).first(),concurrentState.entry);
    assert.equal(rejected,true,"Concurrent historical settlement must be rejected");
  }
  assert.deepEqual(await readSnapshots(),originalSnapshots);
  console.log("HISTORICAL_SETTLEMENT_AUTHORITY_PASS:",scenario);
});


for(const scenario of ["double-void","record-during-void","void-during-record","clean"]) test(`B03-F06-B6-C4-R3 settlement void race: ${scenario}`,async t=>{
  const {attendance,core,entry}=await lockedFixture(t,"approved");
  const options={externalAttendanceDb:attendance};
  const response=await adjust(attendance,core,{checkInTime:"08:00",operationId:"settlement-void-race-correction"});
  assert.equal(response.status,200,await response.clone().text());
  const data={sourcePayrollEntryId:entry.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Void race fixture",operationId:"void-race-original"};
  const first=await recordPayrollHistoricalSettlement(core,"main",data,actor,options);
  const settlementId=first.settlement.id;
  const readSettlements=async()=> (await core.prepare("SELECT * FROM payroll_historical_settlements ORDER BY id").all()).results;
  const readCarryovers=async()=> (await core.prepare("SELECT * FROM payroll_carryover_adjustments ORDER BY id").all()).results;
  const readSnapshots=async()=> (await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=? ORDER BY id").bind(entry.id).all()).results;
  const snapshots=await readSnapshots();
  const pending=()=>core.prepare("SELECT * FROM payroll_carryover_adjustments WHERE status='pending'").first();
  assert.equal((await pending()).amount_halalas,250);
  let injected=false;
  let concurrentState=null;
  const wrapped={...core,async batch(statements){
    const targetSql=scenario==="void-during-record"?"INSERT INTO payroll_historical_settlements":"UPDATE payroll_historical_settlements";
    if(!injected && statements.some(statement=>String(statement.__sql ?? "").includes(targetSql))){
      injected=true;
      if(scenario==="double-void" || scenario==="void-during-record"){
        const result=await voidPayrollHistoricalSettlement(core,"main",settlementId,{reason:"Concurrent void"},actor,options);
        assert.equal(result.settlement.status,"void");
      }else if(scenario==="record-during-void"){
        const result=await recordPayrollHistoricalSettlement(core,"main",{...data,amountHalalas:200,operationId:"void-race-concurrent"},actor,options);
        assert.equal(result.settlement.amount_halalas,200);
      }
      concurrentState={settlements:await readSettlements(),carryovers:await readCarryovers()};
    }
    return core.batch(statements);
  }};
  const operation=()=>scenario==="void-during-record"?recordPayrollHistoricalSettlement(wrapped,"main",{...data,amountHalalas:200,operationId:"void-race-new"},actor,options):voidPayrollHistoricalSettlement(wrapped,"main",settlementId,{reason:"Primary void"},actor,options);
  if(scenario==="clean"){
    const result=await operation();
    assert.equal(result.settlement.status,"void");
    assert.equal((await pending()).amount_halalas,1250);
  }else{
    await assert.rejects(operation,error=>error.status===409 && error.code==="core_payroll:carryover_concurrent_mutation");
    assert.deepEqual(await readSettlements(),concurrentState.settlements);
    assert.deepEqual(await readCarryovers(),concurrentState.carryovers);
    assert.equal((await pending()).amount_halalas,scenario==="record-during-void"?50:1250);
  }
  assert.equal(injected,true,"Transaction race injection must execute");
  const recorded=(await readSettlements()).filter(row=>row.status==="recorded");
  const recordedTotal=recorded.reduce((sum,row)=>sum+row.amount_halalas,0);
  assert.equal(recordedTotal+(await pending()).amount_halalas,1250);
  assert.deepEqual(await readSnapshots(),snapshots);
  assert.deepEqual(await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(entry.id).first(),entry);
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_approval_transaction_guards").first()).n,0);
  console.log("SETTLEMENT_VOID_RACE_PASS:",scenario);
});

test("D5-B1 original attendance policy migration constraints", async t => {
  const { normalizeError, classifyPayrollConstraintError } = await import("./core/errors.js");
  const { getCoreErrorMessage, payrollActionErrorMessage } = await import("../src/services/coreErrorMessages.ts");
  const { attendance, core } = await fixture(t);
  const options = { externalAttendanceDb: attendance };
  const seeded = await adjust(attendance, core, {checkInTime:"08:00",checkOutTime:"16:00",operationId:"d5-policy-seed"});
  assert.equal(seeded.status, 200, await seeded.clone().text());
  const draft = await upsertPayrollEntry(core,"main",{id:"d5-policy-payroll",employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true},actor,options);
  const readEntry = () => core.prepare("SELECT * FROM payroll_entries WHERE salon_id=? AND id=?").bind("main",draft.id).first();
  const original = await readEntry();
  assert.equal(original.status,"draft");
  const summary = JSON.parse(original.attendance_summary_json);
  assert.ok(Number.isInteger(summary.attendancePolicyRevision));
  assert.ok(summary.attendancePolicySnapshot);
  const cases = [
    ["invalid-json","{","snapshot_invalid"],
    ["missing-revision",JSON.stringify({...summary,attendancePolicyRevision:undefined}),"revision_required"],
    ["missing-snapshot",JSON.stringify({...summary,attendancePolicySnapshot:undefined}),"snapshot_required"],
    ["stale-revision",JSON.stringify({...summary,attendancePolicyRevision:summary.attendancePolicyRevision+1}),"revision_mismatch"],
  ];
  for (const [name,json,suffix] of cases) {
    const expected = `core_payroll:attendance_policy_${suffix}`;
    await assert.rejects(core.batch([core.prepare("UPDATE payroll_entries SET attendance_summary_json=? WHERE salon_id=? AND id=?").bind(json,"main",draft.id),core.prepare("UPDATE payroll_entries SET status=? WHERE salon_id=? AND id=?").bind("approved","main",draft.id)]),error=>{
      assert.equal(classifyPayrollConstraintError(error),expected,name);
      const normalized=normalizeError(error);
      assert.equal(normalized.status,409);
      assert.equal(normalized.code,expected);
      assert.equal(normalized.message,expected);
      assert.ok(getCoreErrorMessage(expected));
      assert.equal(payrollActionErrorMessage(normalized,"fallback"),getCoreErrorMessage(expected));
      return true;
    });
    assert.deepEqual(await readEntry(),original,`Rollback failed: ${name}`);
    assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_approval_snapshots WHERE payroll_entry_id=?").bind(draft.id).first()).n,0);
    console.log("VERIFIED_ORIGINAL_POLICY_CONSTRAINT:",name,expected);
  }
  const approved = await approvePayrollEntry(core,"main",draft.id,actor,options);
  assert.equal(approved.status,"approved");
  const locked=await readEntry();
  const snapshotsBefore=(await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=? ORDER BY id").bind(draft.id).all()).results;
  assert.ok(snapshotsBefore.length>0);
  const changed=JSON.stringify({...JSON.parse(locked.attendance_summary_json),d5UnauthorizedEvidenceChange:true});
  await assert.rejects(core.prepare("UPDATE payroll_entries SET attendance_summary_json=? WHERE salon_id=? AND id=?").bind(changed,"main",draft.id).run(),error=>{
    const expected="core_payroll:attendance_policy_locked_evidence";
    assert.equal(classifyPayrollConstraintError(error),expected);
    const normalized=normalizeError(error);
    assert.equal(normalized.status,409);
    assert.equal(normalized.code,expected);
    assert.equal(payrollActionErrorMessage(normalized,"fallback"),getCoreErrorMessage(expected));
    return true;
  });
  assert.deepEqual(await readEntry(),locked);
  assert.deepEqual((await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=? ORDER BY id").bind(draft.id).all()).results,snapshotsBefore);
  console.log("VERIFIED_ORIGINAL_POLICY_CONSTRAINT: locked-evidence");
  console.log("VERIFIED_ORIGINAL_POLICY_CONSTRAINTS: 5/5");
  console.log("VERIFIED_ORIGINAL_POLICY_FINANCIAL_ROLLBACK");
  console.log("VERIFIED_LOCKED_POLICY_EVIDENCE_PRESERVED");
});

test("D5-B3-B1 real SQLite payroll HTTP integration", async t => {
  const { default: worker } = await import("./core/index.js");
  const { getCoreErrorMessage, payrollActionErrorMessage } = await import("../src/services/coreErrorMessages.ts");
  const { attendance, core } = await fixture(t);
  const options = { externalAttendanceDb: attendance };
  const now = "2026-08-01T00:00:00Z";
  for (const [uid,role] of [["d5-owner","owner"],["d5-staff","staff"]]) {
    await core.prepare("INSERT INTO app_users (id,firebase_uid,salon_id,email,display_name,primary_role,status,email_verified,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").bind(uid,uid,"main",`${uid}@example.invalid`,uid,role,"active",1,now,now).run();
  }
  const seeded = await adjust(attendance,core,{checkInTime:"08:00",checkOutTime:"16:00",operationId:"d5-http-seed"});
  assert.equal(seeded.status,200,await seeded.clone().text());
  const draft=await upsertPayrollEntry(core,"main",{id:"d5-http-payroll",employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true},actor,options);
  const readEntry=()=>core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(draft.id).first();
  const readSnapshots=async()=> (await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=? ORDER BY id").bind(draft.id).all()).results;
  const readCarryovers=async()=> (await core.prepare("SELECT * FROM payroll_carryover_adjustments ORDER BY id").all()).results;
  const readSettlements=async()=> (await core.prepare("SELECT * FROM payroll_historical_settlements ORDER BY id").all()).results;
  const call=async(action,db=core,role="owner",data={})=>{
    const req=new Request(`http://worker.test/api/core/hr/payroll-entries/${draft.id}/${action}`,{method:"POST",headers:{Authorization:`Bearer test:d5-${role}:${role}`,"Content-Type":"application/json"},body:JSON.stringify(data)});
    const response=await worker.fetch(req,{FIREBASE_PROJECT_ID:"waves-hotel-dashboard",PACKAGES_AUTH_TEST_MODE:"true",SALON_ID:"main",CORE_DB:db,ATTENDANCE_DB:attendance});
    return {status:response.status,payload:await response.json()};
  };
  const original=await readEntry();
  const denied=await call("approve",core,"staff");
  assert.equal(denied.status,403,JSON.stringify(denied.payload));
  assert.equal(denied.payload.ok,false);
  assert.deepEqual(await readEntry(),original);
  assert.equal((await readSnapshots()).length,0);
  console.log("VERIFIED_PAYROLL_HTTP_403_PERMISSION_BOUNDARY");
  const approved=await call("approve");
  assert.equal(approved.status,200,JSON.stringify(approved.payload));
  assert.equal(approved.payload.ok,true);
  assert.equal((await readEntry()).status,"approved");
  const snapshots=await readSnapshots();
  assert.equal(snapshots.length,1);
  console.log("VERIFIED_PAYROLL_HTTP_200_CANONICAL_APPROVAL");
  const carryovers=await readCarryovers();
  const settlements=await readSettlements();
  let injected=false;
  let concurrentEntry;
  const racing={...core,async batch(statements){
    if(!injected && statements.some(statement=>String(statement.__sql??"").includes("payroll_approval_transaction_guards"))){
      injected=true;
      await core.prepare("UPDATE payroll_entries SET updated_at=? WHERE id=?").bind("2099-01-01T00:00:00Z",draft.id).run();
      concurrentEntry=await readEntry();
    }
    return core.batch(statements);
  }};
  const conflict=await call("reopen",racing,"owner",{status:"draft",reason:"Isolated HTTP concurrency test"});
  assert.equal(injected,true);
  assert.equal(conflict.status,409,JSON.stringify(conflict.payload));
  assert.equal(conflict.payload.ok,false);
  assert.equal(conflict.payload.error,"core_payroll:transaction_guard_conflict");
  assert.equal(conflict.payload.message,conflict.payload.error);
  assert.ok(getCoreErrorMessage(conflict.payload.error));
  assert.equal(payrollActionErrorMessage({status:conflict.status,code:conflict.payload.error},"fallback"),getCoreErrorMessage(conflict.payload.error));
  assert.deepEqual(await readEntry(),concurrentEntry);
  assert.deepEqual(await readSnapshots(),snapshots);
  assert.deepEqual(await readCarryovers(),carryovers);
  assert.deepEqual(await readSettlements(),settlements);
  console.log("VERIFIED_PAYROLL_HTTP_409_ATOMIC_CONFLICT");
  const beforeFailure=await readEntry();
  const secret="D5_PRIVATE_DATABASE_FAILURE_FAKE_SECRET";
  let failureInjected=false;
  const broken={...core,async batch(statements){
    if(statements.some(statement=>String(statement.__sql??"").includes("payroll_approval_transaction_guards"))){
      failureInjected=true;
      throw new Error(secret);
    }
    return core.batch(statements);
  }};
  const failure=await call("reopen",broken,"owner",{status:"draft",reason:"Isolated database failure test"});
  assert.equal(failureInjected,true);
  assert.equal(failure.status,500,JSON.stringify(failure.payload));
  assert.equal(failure.payload.ok,false);
  assert.equal(failure.payload.error,"core_api:internal");
  assert.equal(failure.payload.message,"Internal core worker error");
  assert.equal(JSON.stringify(failure.payload).includes(secret),false);
  assert.deepEqual(await readEntry(),beforeFailure);
  assert.deepEqual(await readSnapshots(),snapshots);
  assert.deepEqual(await readCarryovers(),carryovers);
  assert.deepEqual(await readSettlements(),settlements);
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_approval_transaction_guards").first()).n,0);
  console.log("VERIFIED_PAYROLL_HTTP_500_SANITIZED");
  console.log("VERIFIED_PAYROLL_HTTP_FINANCIAL_STATE_PRESERVED");
});

for(const approvalMode of ["standard","late"]) for(const scenario of ["amount","direction","new-carryover","void","employee","target-month","clean"]) test(`D5-B3-B2-B HTTP approval race: ${approvalMode}/${scenario}`,async t=>{
  const {attendance,core}=await fixture(t);
  const options={externalAttendanceDb:attendance};
  const response=await adjust(attendance,core,{checkInTime:"08:00",checkOutTime:"16:00",operationId:"carryover-race-seed"});
  assert.equal(response.status,200,await response.clone().text());
  const draft=await upsertPayrollEntry(core,"main",{id:"test-payroll",employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true},actor,options);
  const insertCarryover=async id=>core.prepare("INSERT INTO payroll_carryover_adjustments (id,salon_id,employee_id,source_payroll_month,target_payroll_month,source_payroll_entry_id,source_snapshot_id,direction,amount_halalas,approved_net_halalas,recalculated_net_halalas,reason,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(id,"main","test-employee","2026-07","2026-08","source-payroll-"+id,"source-snapshot-"+id,"addition",10000,300000,310000,"Race fixture","pending","2026-08-01T00:00:00Z","2026-08-01T00:00:00Z").run();
  await insertCarryover("race-original");
  let injected=false;
  const wrapped={...core,prepare:core.prepare.bind(core),async batch(statements){
    if(!injected){
      const isApproval=statements.some(statement=>String(statement.__sql ?? statement.sql ?? "").includes("payroll_approval_transaction_guards"));
      if(isApproval){
        injected=true;
        if(scenario==="amount") await core.prepare("UPDATE payroll_carryover_adjustments SET amount_halalas=20000 WHERE id=?").bind("race-original").run();
        if(scenario==="direction") await core.prepare("UPDATE payroll_carryover_adjustments SET direction='deduction' WHERE id=?").bind("race-original").run();
        if(scenario==="new-carryover") await insertCarryover("race-new");
        if(scenario==="void") await core.prepare("UPDATE payroll_carryover_adjustments SET status='void' WHERE id=?").bind("race-original").run();
        if(scenario==="employee") await core.prepare("UPDATE payroll_carryover_adjustments SET employee_id=? WHERE id=?").bind("different-employee","race-original").run();
        if(scenario==="target-month") await core.prepare("UPDATE payroll_carryover_adjustments SET target_payroll_month=? WHERE id=?").bind("2026-09","race-original").run();
      }
    }
    return core.batch(statements);
  }};
  const {default:worker}=await import("./core/index.js");
  const {getCoreErrorMessage,payrollActionErrorMessage}=await import("../src/services/coreErrorMessages.ts");
  const now="2026-08-01T00:00:00Z";
  await core.prepare("INSERT INTO app_users (id,firebase_uid,salon_id,email,display_name,primary_role,status,email_verified,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").bind("d5-race-owner","d5-race-owner","main","d5-race-owner@example.invalid","Test Owner","owner","active",1,now,now).run();
  const action=approvalMode==="late"?"late-approve":"approve";
  const data=approvalMode==="late"?{approvalDate:"2026-08-28",approvedNetHalalas:Number(draft.net_salary_halalas)+10000,reason:"Historical carryover concurrency test"}:{};
  const request=new Request(`http://worker.test/api/core/hr/payroll-entries/${draft.id}/${action}`,{method:"POST",headers:{Authorization:"Bearer test:d5-race-owner:owner","Content-Type":"application/json"},body:JSON.stringify(data)});
  const http=await worker.fetch(request,{FIREBASE_PROJECT_ID:"waves-hotel-dashboard",PACKAGES_AUTH_TEST_MODE:"true",SALON_ID:"main",CORE_DB:wrapped,ATTENDANCE_DB:attendance});
  const payload=await http.json();
  if(scenario==="clean"){
    assert.equal(http.status,200,JSON.stringify(payload));
    assert.equal(payload.ok,true);
  }else{
    assert.equal(http.status,409,JSON.stringify(payload));
    assert.equal(payload.ok,false);
    assert.equal(payload.error,"core_payroll:carryover_authority_mismatch",JSON.stringify(payload));
    assert.ok(getCoreErrorMessage(payload.error));
    assert.equal(payrollActionErrorMessage({status:http.status,code:payload.error},"fallback"),getCoreErrorMessage(payload.error));
    assert.doesNotMatch(JSON.stringify(payload),/SQLITE_CONSTRAINT|D1_ERROR|CHECK constraint failed/);
  }
  console.log("VERIFIED_HTTP_APPROVAL_RESULT:",approvalMode,scenario,http.status,payload.error??"ok");
  assert.equal(injected,true,"Race injection must reach the actual approval batch");
  const entry=await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(draft.id).first();
  const snapshots=(await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=?").bind(draft.id).all()).results;
  const applied=(await core.prepare("SELECT * FROM payroll_carryover_adjustments WHERE status='applied'").all()).results;
  if(scenario==="clean"){
    assert.equal(entry.status,"approved");
    assert.equal(snapshots.length,1);
    assert.equal(applied.length,1);
    assert.equal(applied[0].amount_halalas,10000);
  }else{
    assert.equal(entry.status,"draft");
    assert.equal(snapshots.length,0);
    assert.equal(applied.length,0);
  }
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_approval_transaction_guards").first()).n,0);
  console.log("HTTP_APPROVAL_RACE_PASS:",approvalMode,scenario);
});

async function d5SeedSettlementOwner(core){
  const now="2026-08-01T00:00:00Z";
  await core.prepare("INSERT INTO app_users (id,firebase_uid,salon_id,email,display_name,primary_role,status,email_verified,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").bind("d5-settlement-owner","d5-settlement-owner","main","d5-settlement-owner@example.invalid","Test Owner","owner","active",1,now,now).run();
}

async function d5SettlementHttpCall(db,attendance,path,data){
  const {default:worker}=await import("./core/index.js");
  const {getCoreErrorMessage,payrollActionErrorMessage}=await import("../src/services/coreErrorMessages.ts");
  const req=new Request(`http://worker.test/api/core/hr/${path}`,{method:"POST",headers:{Authorization:"Bearer test:d5-settlement-owner:owner","Content-Type":"application/json"},body:JSON.stringify(data)});
  const response=await worker.fetch(req,{FIREBASE_PROJECT_ID:"waves-hotel-dashboard",PACKAGES_AUTH_TEST_MODE:"true",SALON_ID:"main",CORE_DB:db,ATTENDANCE_DB:attendance});
  const payload=await response.json();
  console.log("VERIFIED_SETTLEMENT_HTTP_RESPONSE:",path,response.status,payload.error??"ok");
  if(response.status!==200){
    assert.equal(response.status,409,JSON.stringify(payload));
    assert.equal(payload.ok,false);
    assert.equal(payload.error,"core_payroll:carryover_concurrent_mutation");
    assert.ok(getCoreErrorMessage(payload.error));
    assert.equal(payrollActionErrorMessage({status:response.status,code:payload.error},"fallback"),getCoreErrorMessage(payload.error));
    assert.doesNotMatch(JSON.stringify(payload),/SQLITE_CONSTRAINT|D1_ERROR|CHECK constraint failed/);
    throw Object.assign(new Error(payload.error),{status:response.status,code:payload.error});
  }
  assert.equal(payload.ok,true,JSON.stringify(payload));
  return payload.data;
}

async function d5RecordSettlementHttp(db,attendance,data){
  return d5SettlementHttpCall(db,attendance,"payroll-historical-settlements",data);
}

async function d5VoidSettlementHttp(db,attendance,id,data){
  return d5SettlementHttpCall(db,attendance,`payroll-historical-settlements/${encodeURIComponent(id)}/void`,data);
}

for(const scenario of ["lifecycle","reopen-race","double-settlement"]) test(`D5-B3-B2-C HTTP historical settlement: ${scenario}`,async t=>{
  const {attendance,core,entry}=await lockedFixture(t,"approved");
  const options={externalAttendanceDb:attendance};
  await d5SeedSettlementOwner(core);
  const response=await adjust(attendance,core,{checkInTime:"08:00",operationId:"historical-settlement-correction"});
  assert.equal(response.status,200,await response.clone().text());
  const readCarryovers=async()=> (await core.prepare("SELECT * FROM payroll_carryover_adjustments WHERE status='pending' ORDER BY id").all()).results;
  const readSettlements=async()=> (await core.prepare("SELECT * FROM payroll_historical_settlements ORDER BY id").all()).results;
  const readSnapshots=async()=> (await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=? ORDER BY id").bind(entry.id).all()).results;
  const originalSnapshots=await readSnapshots();
  const initial=await readCarryovers();
  assert.equal(initial.length,1);
  assert.equal(initial[0].amount_halalas,1250);
  assert.equal(initial[0].direction,"addition");
  const data={sourcePayrollEntryId:entry.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Isolated settlement verification",operationId:"historical-primary"};
  if(scenario==="lifecycle"){
    const first=await d5RecordSettlementHttp(core,attendance,data,actor,options);
    assert.equal(first.settlement.amount_halalas,1000);
    assert.equal(first.settlement.status,"recorded");
    assert.equal((await readCarryovers())[0].amount_halalas,250);
    const replay=await d5RecordSettlementHttp(core,attendance,data,actor,options);
    assert.equal(replay.replayed,true);
    assert.equal((await readSettlements()).length,1);
    await d5VoidSettlementHttp(core,attendance,first.settlement.id,{reason:"Isolated void verification",operationId:"historical-void-primary"},actor,options);
    assert.equal((await readSettlements())[0].status,"void");
    assert.equal((await readCarryovers())[0].amount_halalas,1250);
    const stable=await readCarryovers();
    const voidReplay=await d5VoidSettlementHttp(core,attendance,first.settlement.id,{reason:"Isolated void verification",operationId:"historical-void-primary"},actor,options);
    assert.equal(voidReplay.replayed,true);
    assert.deepEqual(await readCarryovers(),stable);
    assert.deepEqual(await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(entry.id).first(),entry);
  }else{
    let injected=false;
    let concurrentState=null;
    const wrapped={...core,async batch(statements){
      if(!injected && statements.some(statement=>String(statement.__sql ?? "").includes("INSERT INTO payroll_historical_settlements"))){
        injected=true;
        if(scenario==="reopen-race"){
          const reopened=await reopenPayrollEntry(core,"main",entry.id,{reason:"Concurrent reopen verification"},actor);
          assert.equal(reopened.status,"draft");
        }else{
          const concurrent=await d5RecordSettlementHttp(core,attendance,{...data,operationId:"historical-concurrent"},actor,options);
          assert.equal(concurrent.settlement.status,"recorded");
        }
        concurrentState={settlements:await readSettlements(),carryovers:await readCarryovers(),entry:await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(entry.id).first()};
      }
      return core.batch(statements);
    }};
    let rejected=false;
    try{await d5RecordSettlementHttp(wrapped,attendance,data,actor,options);}catch(error){assert.equal(error.status,409);assert.equal(error.code,"core_payroll:carryover_concurrent_mutation");rejected=true;console.log("HISTORICAL_SETTLEMENT_REJECTION:",scenario,error.code);}
    assert.equal(injected,true,"Settlement transaction injection must execute");
    assert.deepEqual(await readSettlements(),concurrentState.settlements,"Rejected operation must not commit a settlement");
    assert.deepEqual(await readCarryovers(),concurrentState.carryovers,"Rejected operation must not alter the concurrent residual");
    assert.deepEqual(await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(entry.id).first(),concurrentState.entry);
    assert.equal(rejected,true,"Concurrent historical settlement must be rejected");
  }
  assert.deepEqual(await readSnapshots(),originalSnapshots);
  console.log("HTTP_HISTORICAL_SETTLEMENT_PASS:",scenario);
});


for(const scenario of ["double-void","record-during-void","void-during-record","clean"]) test(`D5-B3-B2-C HTTP settlement void: ${scenario}`,async t=>{
  const {attendance,core,entry}=await lockedFixture(t,"approved");
  const options={externalAttendanceDb:attendance};
  await d5SeedSettlementOwner(core);
  const response=await adjust(attendance,core,{checkInTime:"08:00",operationId:"settlement-void-race-correction"});
  assert.equal(response.status,200,await response.clone().text());
  const data={sourcePayrollEntryId:entry.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Void race fixture",operationId:"void-race-original"};
  const first=await d5RecordSettlementHttp(core,attendance,data,actor,options);
  const settlementId=first.settlement.id;
  const readSettlements=async()=> (await core.prepare("SELECT * FROM payroll_historical_settlements ORDER BY id").all()).results;
  const readCarryovers=async()=> (await core.prepare("SELECT * FROM payroll_carryover_adjustments ORDER BY id").all()).results;
  const readSnapshots=async()=> (await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=? ORDER BY id").bind(entry.id).all()).results;
  const snapshots=await readSnapshots();
  const pending=()=>core.prepare("SELECT * FROM payroll_carryover_adjustments WHERE status='pending'").first();
  assert.equal((await pending()).amount_halalas,250);
  let injected=false;
  let concurrentState=null;
  const wrapped={...core,async batch(statements){
    const targetSql=scenario==="void-during-record"?"INSERT INTO payroll_historical_settlements":"UPDATE payroll_historical_settlements";
    if(!injected && statements.some(statement=>String(statement.__sql ?? "").includes(targetSql))){
      injected=true;
      if(scenario==="double-void" || scenario==="void-during-record"){
        const result=await d5VoidSettlementHttp(core,attendance,settlementId,{reason:"Concurrent void",operationId:"void-race-concurrent-cancel"},actor,options);
        assert.equal(result.settlement.status,"void");
      }else if(scenario==="record-during-void"){
        const result=await d5RecordSettlementHttp(core,attendance,{...data,amountHalalas:200,operationId:"void-race-concurrent"},actor,options);
        assert.equal(result.settlement.amount_halalas,200);
      }
      concurrentState={settlements:await readSettlements(),carryovers:await readCarryovers()};
    }
    return core.batch(statements);
  }};
  const operation=()=>scenario==="void-during-record"?d5RecordSettlementHttp(wrapped,attendance,{...data,amountHalalas:200,operationId:"void-race-new"},actor,options):d5VoidSettlementHttp(wrapped,attendance,settlementId,{reason:"Primary void",operationId:"void-race-primary-cancel"},actor,options);
  if(scenario==="clean"){
    const result=await operation();
    assert.equal(result.settlement.status,"void");
    assert.equal((await pending()).amount_halalas,1250);
  }else{
    await assert.rejects(operation,error=>error.status===409 && error.code==="core_payroll:carryover_concurrent_mutation");
    assert.deepEqual(await readSettlements(),concurrentState.settlements);
    assert.deepEqual(await readCarryovers(),concurrentState.carryovers);
    assert.equal((await pending()).amount_halalas,scenario==="record-during-void"?50:1250);
  }
  assert.equal(injected,true,"Transaction race injection must execute");
  const recorded=(await readSettlements()).filter(row=>row.status==="recorded");
  const recordedTotal=recorded.reduce((sum,row)=>sum+row.amount_halalas,0);
  assert.equal(recordedTotal+(await pending()).amount_halalas,1250);
  assert.deepEqual(await readSnapshots(),snapshots);
  assert.deepEqual(await core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(entry.id).first(),entry);
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_approval_transaction_guards").first()).n,0);
  console.log("HTTP_SETTLEMENT_VOID_RACE_PASS:",scenario);
});

test("D5-B4-B3-C full payroll client worker integration",async t=>{
  const {attendance,core}=await fixture(t);
  const {default:worker}=await import("./core/index.js");
  const options={externalAttendanceDb:attendance};
  const now="2026-08-01T00:00:00Z";
  await core.prepare("INSERT INTO app_users (id,firebase_uid,salon_id,email,display_name,primary_role,status,email_verified,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").bind("d5-client-owner","d5-client-owner","main","d5-client-owner@example.invalid","Test Owner","owner","active",1,now,now).run();
  const seed=await adjust(attendance,core,{checkInTime:"08:00",checkOutTime:"16:00",operationId:"d5-client-worker-seed"});
  assert.equal(seed.status,200,await seed.clone().text());
  const draft=await upsertPayrollEntry(core,"main",{id:"d5-client-worker-payroll",employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true},actor,options);
  t.mock.module(new URL("../src/services/firebase.ts",import.meta.url).href,{namedExports:{auth:{currentUser:{getIdToken:async()=>"test:d5-client-owner:owner"}},getAuthSessionGeneration:()=>0}});
  t.mock.module(new URL("../src/config/dataSourceFlags.ts",import.meta.url).href,{namedExports:{requireCoreWorkerUrl:()=>"https://worker.test"}});
  const {coreApiRequest,CoreApiError}=await import("../src/services/coreApiClient.ts");
  const {getCoreErrorMessage}=await import("../src/services/coreErrorMessages.ts");
  let calls=0;
  let activeDb=core;
  const operationIds=[];
  t.mock.method(globalThis,"fetch",async(input,init)=>{
    calls++;
    const req=new Request(input,init);
    assert.equal(req.headers.get("Authorization"),"Bearer test:d5-client-owner:owner");
    assert.ok(req.headers.get("Idempotency-Key"));
    operationIds.push(req.headers.get("Idempotency-Key"));
    return worker.fetch(req,{FIREBASE_PROJECT_ID:"waves-hotel-dashboard",PACKAGES_AUTH_TEST_MODE:"true",SALON_ID:"main",CORE_DB:activeDb,ATTENDANCE_DB:attendance});
  });
  const base=`/api/core/hr/payroll-entries/${encodeURIComponent(draft.id)}`;
  const readEntry=()=>core.prepare("SELECT * FROM payroll_entries WHERE id=?").bind(draft.id).first();
  const invoke=async(action,body,expectedStatus)=>{
    const before=calls;
    const result=await coreApiRequest(`${base}/${action}`,{method:"POST",body,operationId:`d5-client-worker-${action}-${before}`});
    assert.equal(calls-before,1);
    assert.equal(result.id,draft.id);
    assert.equal(result.status,expectedStatus);
    assert.equal((await readEntry()).status,expectedStatus);
    console.log("VERIFIED_CLIENT_WORKER_FINANCIAL_TRANSITION:",action,expectedStatus);
    return result;
  };
  await invoke("approve",{},"approved");
  await invoke("paid",{},"paid");
  await invoke("unpay",{reason:"Isolated payment reversal verification"},"approved");
  const beforeFailure=calls;
  let injected=false;
  let concurrentEntry;
  activeDb={...core,async batch(statements){
    if(!injected && statements.some(statement=>String(statement.__sql??"").includes("payroll_approval_transaction_guards"))){
      injected=true;
      await core.prepare("UPDATE payroll_entries SET updated_at=? WHERE id=?").bind("2099-01-01T00:00:00Z",draft.id).run();
      concurrentEntry=await readEntry();
    }
    return core.batch(statements);
  }};
  const snapshotsBefore=(await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=? ORDER BY id").bind(draft.id).all()).results;
  await assert.rejects(()=>coreApiRequest(`${base}/reopen`,{method:"POST",body:{status:"draft",reason:"Isolated client conflict"},operationId:"d5-client-worker-conflict"}),error=>{
    assert.ok(error instanceof CoreApiError);
    assert.equal(error.status,409);
    assert.equal(error.code,"core_payroll:transaction_guard_conflict");
    assert.equal(error.message,getCoreErrorMessage(error.code));
    return true;
  });
  assert.equal(injected,true);
  assert.equal(calls-beforeFailure,1);
  assert.deepEqual(await readEntry(),concurrentEntry);
  assert.deepEqual((await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=? ORDER BY id").bind(draft.id).all()).results,snapshotsBefore);
  console.log("VERIFIED_CLIENT_WORKER_HTTP_409_NO_RETRY");
  activeDb=core;
  await invoke("reopen",{status:"draft",reason:"Isolated valid reopen"},"draft");
  const current=await readEntry();
  await invoke("late-approve",{approvalDate:"2026-08-28",approvedNetHalalas:Number(current.net_salary_halalas),reason:"Isolated late approval verification"},"approved");
  assert.equal(operationIds.length,new Set(operationIds).size);
  assert.equal((await core.prepare("SELECT COUNT(*) AS n FROM payroll_approval_transaction_guards").first()).n,0);
  console.log("VERIFIED_CLIENT_WORKER_OPERATION_IDS");
  console.log("VERIFIED_CLIENT_WORKER_NO_RESIDUAL_TRANSACTION_GUARDS");
  console.log("VERIFIED_FULL_PAYROLL_CLIENT_WORKER_INTEGRATION");
});

test("D5-B4-B3-D full settlement client worker integration",async t=>{
  const {attendance,core}=await fixture(t);
  const {default:worker}=await import("./core/index.js");
  const options={externalAttendanceDb:attendance};
  const now="2026-08-01T00:00:00Z";
  await core.prepare("INSERT INTO app_users (id,firebase_uid,salon_id,email,display_name,primary_role,status,email_verified,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").bind("d5-client-owner","d5-client-owner","main","d5-client-owner@example.invalid","Test Owner","owner","active",1,now,now).run();
  const seed=await adjust(attendance,core,{checkInTime:"09:00",checkOutTime:"16:00",operationId:"d5-client-settlement-seed"});
  assert.equal(seed.status,200,await seed.clone().text());
  const draft=await upsertPayrollEntry(core,"main",{id:"d5-client-worker-payroll",employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true},actor,options);
  t.mock.module(new URL("../src/services/firebase.ts",import.meta.url).href,{namedExports:{auth:{currentUser:{getIdToken:async()=>"test:d5-client-owner:owner"}},getAuthSessionGeneration:()=>0}});
  t.mock.module(new URL("../src/config/dataSourceFlags.ts",import.meta.url).href,{namedExports:{requireCoreWorkerUrl:()=>"https://worker.test"}});
  const {coreApiRequest,CoreApiError}=await import("../src/services/coreApiClient.ts");
  const {getCoreErrorMessage}=await import("../src/services/coreErrorMessages.ts");
  let calls=0;
  let activeDb=core;
  const operationIds=[];
  t.mock.method(globalThis,"fetch",async(input,init)=>{
    calls++;
    const req=new Request(input,init);
    assert.equal(req.headers.get("Authorization"),"Bearer test:d5-client-owner:owner");
    assert.ok(req.headers.get("Idempotency-Key"));
    operationIds.push(req.headers.get("Idempotency-Key"));
    return worker.fetch(req,{FIREBASE_PROJECT_ID:"waves-hotel-dashboard",PACKAGES_AUTH_TEST_MODE:"true",SALON_ID:"main",CORE_DB:activeDb,ATTENDANCE_DB:attendance});
  });
  const payrollBase=`/api/core/hr/payroll-entries/${encodeURIComponent(draft.id)}`;
  const settlementBase="/api/core/hr/payroll-historical-settlements";
  const approved=await coreApiRequest(payrollBase+"/approve",{method:"POST",operationId:"d5-settlement-approve"});
  assert.equal(approved.status,"approved");
  const correction=await adjust(attendance,core,{checkInTime:"08:00",operationId:"d5-settlement-correction"});
  assert.equal(correction.status,200,await correction.clone().text());
  const readSettlements=async()=>(await core.prepare("SELECT * FROM payroll_historical_settlements ORDER BY id").all()).results;
  const readSnapshots=async()=>(await core.prepare("SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=? ORDER BY id").bind(draft.id).all()).results;
  const readPending=()=>core.prepare("SELECT * FROM payroll_carryover_adjustments WHERE status=?").bind("pending").first();
  const snapshots=await readSnapshots();
  const initial=await readPending();
  assert.ok(initial);
  assert.equal(initial.amount_halalas,1250);
  assert.equal(initial.direction,"addition");
  const body={sourcePayrollEntryId:draft.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Isolated client settlement verification",operationId:"d5-client-settlement-record"};
  const recordOptions={method:"POST",body,operationId:"d5-client-settlement-record"};
  const first=await coreApiRequest(settlementBase,recordOptions);
  assert.equal(first.settlement.status,"recorded");
  assert.equal(first.settlement.source_payroll_entry_id,draft.id);
  assert.equal(first.settlement.amount_halalas,1000);
  assert.equal(first.settlement.direction,"addition");
  assert.equal((await readSettlements()).length,1);
  assert.equal((await readPending()).amount_halalas,250);
  console.log("VERIFIED_CLIENT_WORKER_SETTLEMENT_RECORD");
  const recordedRows=await readSettlements();
  const replay=await coreApiRequest(settlementBase,recordOptions);
  assert.equal(replay.settlement.id,first.settlement.id);
  assert.deepEqual(await readSettlements(),recordedRows);
  assert.equal((await readPending()).amount_halalas,250);
  console.log("VERIFIED_CLIENT_WORKER_SETTLEMENT_IDEMPOTENCY");
  const voidPath=`${settlementBase}/${encodeURIComponent(first.settlement.id)}/void`;
  const voidOptions={method:"POST",body:{reason:"Isolated client settlement reversal"},operationId:"d5-client-settlement-void"};
  const voided=await coreApiRequest(voidPath,voidOptions);
  assert.equal(voided.settlement.id,first.settlement.id);
  assert.equal(voided.settlement.status,"void");
  assert.equal((await readPending()).amount_halalas,1250);
  assert.equal((await readSettlements()).length,1);
  console.log("VERIFIED_CLIENT_WORKER_SETTLEMENT_VOID");
  const voidedRows=await readSettlements();
  const voidReplay=await coreApiRequest(voidPath,voidOptions);
  assert.equal(voidReplay.settlement.status,"void");
  assert.deepEqual(await readSettlements(),voidedRows);
  assert.equal((await readPending()).amount_halalas,1250);
  assert.deepEqual(await readSnapshots(),snapshots);
  assert.equal(operationIds.filter(id=>id==="d5-client-settlement-record").length,2);
  assert.equal(operationIds.filter(id=>id==="d5-client-settlement-void").length,2);
  console.log("VERIFIED_CLIENT_WORKER_SETTLEMENT_VOID_IDEMPOTENCY");
  console.log("VERIFIED_CLIENT_WORKER_SETTLEMENT_FINANCIAL_BALANCE");
  console.log("VERIFIED_CLIENT_WORKER_SETTLEMENT_SNAPSHOTS_PRESERVED");
});

test("R1-B4-B1 settlement semantic replay security",async t=>{
  const {attendance,core,entry}=await lockedFixture(t,"approved");
  const options={externalAttendanceDb:attendance};
  const correction=await adjust(attendance,core,{checkInTime:"08:00",operationId:"r1-semantic-correction"});
  assert.equal(correction.status,200);
  const source=await core.prepare("SELECT * FROM payroll_entries WHERE status=?").bind("approved").first();
  assert.ok(source);
  const body={sourcePayrollEntryId:source.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Original settlement reason",reference:"REFERENCE-001",note:"Original note",operationId:"r1-semantic-record"};
  const first=await recordPayrollHistoricalSettlement(core,"main",body,actor,options);
  assert.equal(first.settlement.status,"recorded");
  const snapshot=async()=>({settlements:(await core.prepare("SELECT * FROM payroll_historical_settlements ORDER BY id").all()).results,carryovers:(await core.prepare("SELECT * FROM payroll_carryover_adjustments ORDER BY id").all()).results,approvals:(await core.prepare("SELECT * FROM payroll_approval_snapshots ORDER BY id").all()).results,entries:(await core.prepare("SELECT * FROM payroll_entries ORDER BY id").all()).results});
  const recorded=await snapshot();
  const replay=await recordPayrollHistoricalSettlement(core,"main",body,actor,options);
  assert.equal(replay.replayed,true);
  assert.equal(replay.settlement.id,first.settlement.id);
  assert.deepEqual(await snapshot(),recorded);
  const reject=async(label,action,before)=>{
    await assert.rejects(action,error=>{
      const normalized=normalizePayrollTestError(error);
      assert.equal(normalized.status,409);
      assert.equal(normalized.code,"core_payroll:historical_settlement_operation_reused");
      return true;
    });
    assert.deepEqual(await snapshot(),before);
    console.log("VERIFIED_SETTLEMENT_REPLAY_REJECTION:",label);
  };
  for(const [field,value] of Object.entries({amountHalalas:999,direction:"deduction",settlementMethod:"cash",settlementDate:"2026-09-02",reason:"Different reason",reference:"DIFFERENT-REFERENCE",note:"Different note"})){
    await reject(field,()=>recordPayrollHistoricalSettlement(core,"main",{...body,[field]:value},actor,options),recorded);
  }
  await reject("different-actor",()=>recordPayrollHistoricalSettlement(core,"main",body,{...actor,uid:"different-owner"},options),recorded);
  await reject("missing-actor",()=>recordPayrollHistoricalSettlement(core,"main",body,{...actor,uid:""},options),recorded);
  const voidBody={reason:"Original void reason"};
  const voided=await voidPayrollHistoricalSettlement(core,"main",first.settlement.id,voidBody,actor,options);
  assert.equal(voided.settlement.status,"void");
  const afterVoid=await snapshot();
  const voidReplay=await voidPayrollHistoricalSettlement(core,"main",first.settlement.id,voidBody,actor,options);
  assert.equal(voidReplay.replayed,true);
  assert.deepEqual(await snapshot(),afterVoid);
  await reject("void-different-reason",()=>voidPayrollHistoricalSettlement(core,"main",first.settlement.id,{reason:"Different void reason"},actor,options),afterVoid);
  await reject("void-missing-reason",()=>voidPayrollHistoricalSettlement(core,"main",first.settlement.id,{},actor,options),afterVoid);
  await reject("void-different-actor",()=>voidPayrollHistoricalSettlement(core,"main",first.settlement.id,voidBody,{...actor,uid:"different-owner"},options),afterVoid);
  await reject("void-missing-actor",()=>voidPayrollHistoricalSettlement(core,"main",first.settlement.id,voidBody,{...actor,uid:""},options),afterVoid);
  await reject("record-after-void",()=>recordPayrollHistoricalSettlement(core,"main",body,actor,options),afterVoid);
  assert.deepEqual(afterVoid.approvals,recorded.approvals);
  assert.deepEqual(afterVoid.entries,recorded.entries);
  assert.equal(afterVoid.settlements.length,1);
  console.log("VERIFIED_SETTLEMENT_SEMANTIC_REPLAY_SECURITY");
  console.log("VERIFIED_REJECTED_REPLAYS_NO_FINANCIAL_MUTATION");
});

test("R1-B4-B2-B2 durable settlement operation constraints",async t=>{
  const {attendance,core}=await lockedFixture(t,"approved");
  const options={externalAttendanceDb:attendance};
  const correction=await adjust(attendance,core,{checkInTime:"08:00",operationId:"r1-schema-correction"});
  assert.equal(correction.status,200);
  const source=await core.prepare("SELECT * FROM payroll_entries WHERE status=?").bind("approved").first();
  assert.ok(source);
  const body={sourcePayrollEntryId:source.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Schema integrity test",operationId:"r1-schema-record"};
  const first=await recordPayrollHistoricalSettlement(core,"main",body,actor,options);
  const table="payroll_historical_settlement_operations";
  const rows=async()=>(await core.prepare(`SELECT * FROM ${table} ORDER BY operation_id`).all()).results;
  const fingerprint="a".repeat(64);
  const now="2026-09-01T00:00:00Z";
  const good=["main",body.operationId,"record",first.settlement.id,actor.uid,fingerprint,now];
  const insert=values=>core.prepare(`INSERT INTO ${table} (salon_id,operation_id,operation_kind,settlement_id,actor_uid,request_fingerprint,created_at) VALUES (?,?,?,?,?,?,?)`).bind(...values).run();
  const recorded=await rows();
  assert.equal(recorded.length,1);
  const {payrollSettlementFingerprint}=await import("./core/payroll-settlement-identity.js");
  const expectedFingerprint=await payrollSettlementFingerprint({...body,kind:"record",salonId:"main",actorUid:actor.uid});
  assert.equal(recorded[0].salon_id,"main");
  assert.equal(recorded[0].operation_id,body.operationId);
  assert.equal(recorded[0].operation_kind,"record");
  assert.equal(recorded[0].settlement_id,first.settlement.id);
  assert.equal(recorded[0].actor_uid,actor.uid);
  assert.equal(recorded[0].request_fingerprint,expectedFingerprint);
  console.log("VERIFIED_AUTOMATIC_SETTLEMENT_OPERATION_EVIDENCE");
  const reject=async(label,fn,pattern)=>{
    const before=await rows();
    await assert.rejects(fn,pattern);
    assert.deepEqual(await rows(),before);
    console.log("VERIFIED_SETTLEMENT_SCHEMA_REJECTION:",label);
  };
  await reject("duplicate-operation",()=>insert(good),/payroll_settlement_operation_immutable/);
  for(const [label,index,value] of [["wrong-tenant",0,"other-salon"],["wrong-operation",1,"different-operation"],["wrong-actor",4,"different-owner"],["missing-settlement",3,"missing-settlement"],["void-before-transition",2,"void"]]){
    const invalid=[...good]; invalid[index]=value;
    await reject(label,()=>insert(invalid),/payroll_settlement_operation_(?:evidence_mismatch|immutable)$/);
  }
  for(const [label,index,value] of [["empty-tenant",0,""],["empty-operation",1,""],["invalid-operation",1,"bad key!"],["oversized-operation",1,"a".repeat(129)],["invalid-kind",2,"update"],["empty-settlement",3,""],["empty-actor",4,""],["short-fingerprint",5,"abc"],["invalid-fingerprint",5,"z".repeat(64)],["empty-created-at",6,""]]){
    const invalid=[...good]; invalid[index]=value;
    await reject(label,()=>insert(invalid),/CHECK constraint failed|payroll_settlement_operation_(?:evidence_mismatch|immutable)$/);
  }
  await reject("immutable-update",()=>core.prepare(`UPDATE ${table} SET request_fingerprint=? WHERE salon_id=? AND operation_id=?`).bind("b".repeat(64),"main",body.operationId).run(),/payroll_settlement_operation_immutable/);
  await reject("immutable-delete",()=>core.prepare(`DELETE FROM ${table} WHERE salon_id=? AND operation_id=?`).bind("main",body.operationId).run(),/payroll_settlement_operation_immutable/);
  const voided=await voidPayrollHistoricalSettlement(core,"main",first.settlement.id,{reason:"Schema void test",operationId:"r1-schema-void"},actor,options);
  assert.equal(voided.settlement.status,"void");
  const voidProof=["main","r1-schema-void","void",first.settlement.id,actor.uid,"b".repeat(64),now];
  await reject("record-key-used-for-void",()=>insert(["main",body.operationId,...voidProof.slice(2)]),/payroll_settlement_operation_(?:evidence_mismatch|immutable)$/);
  const automaticVoid=(await rows()).find(row=>row.operation_kind==="void");
  assert.ok(automaticVoid);
  assert.equal(automaticVoid.salon_id,"main");
  assert.equal(automaticVoid.operation_id,"r1-schema-void");
  assert.equal(automaticVoid.settlement_id,first.settlement.id);
  assert.equal(automaticVoid.actor_uid,actor.uid);
  assert.equal(automaticVoid.request_fingerprint,await payrollSettlementFingerprint({kind:"void",salonId:"main",operationId:"r1-schema-void",settlementId:first.settlement.id,actorUid:actor.uid,reason:"Schema void test"}));
  console.log("VERIFIED_AUTOMATIC_VOID_OPERATION_EVIDENCE");
  assert.equal((await rows()).length,2);
  const duplicateVoid=[...voidProof]; duplicateVoid[1]="r1-schema-second-void";
  await reject("duplicate-void-evidence",()=>insert(duplicateVoid),/payroll_settlement_operation_immutable/);
  assert.equal((await rows()).filter(row=>row.operation_kind==="record").length,1);
  assert.equal((await rows()).filter(row=>row.operation_kind==="void").length,1);
  console.log("VERIFIED_SETTLEMENT_RECORD_AND_VOID_EVIDENCE");
  const replace=values=>core.prepare(`INSERT OR REPLACE INTO ${table} (salon_id,operation_id,operation_kind,settlement_id,actor_uid,request_fingerprint,created_at) VALUES (?,?,?,?,?,?,?)`).bind(...values).run();
  const previousRecursive=core.database.prepare("PRAGMA recursive_triggers").get().recursive_triggers;
  try {
    for(const enabled of [0,1]){
      core.database.exec(`PRAGMA recursive_triggers=${enabled}`);
      assert.equal(core.database.prepare("PRAGMA recursive_triggers").get().recursive_triggers,enabled);
      await reject(`replace-void-primary-key-${enabled}`,()=>replace(voidProof),/payroll_settlement_operation_immutable$/);
      await reject(`replace-void-semantic-key-${enabled}`,()=>replace(duplicateVoid),/payroll_settlement_operation_immutable$/);
    }
  } finally {
    core.database.exec(`PRAGMA recursive_triggers=${previousRecursive}`);
  }
  console.log("VERIFIED_REPLACE_GUARD_INDEPENDENT");
  console.log("VERIFIED_DURABLE_SETTLEMENT_OPERATION_CONSTRAINTS");
});

test("C2-B settlement evidence atomic rollback",async t=>{
  const {attendance,core}=await lockedFixture(t,"approved");
  const options={externalAttendanceDb:attendance};
  const correction=await adjust(attendance,core,{checkInTime:"08:00",operationId:"atomic-evidence-correction"});
  assert.equal(correction.status,200);
  const source=await core.prepare("SELECT * FROM payroll_entries WHERE status=?").bind("approved").first();
  assert.ok(source);
  const tables=["payroll_historical_settlements","payroll_historical_settlement_operations","payroll_carryover_adjustments","payroll_approval_snapshots","payroll_entries","payroll_approval_transaction_guards"];
  const snapshot=async()=>Object.fromEntries(await Promise.all(tables.map(async table=>[table,(await core.prepare(`SELECT * FROM ${table} ORDER BY ${table==="payroll_historical_settlement_operations"?"salon_id, operation_id":table==="payroll_historical_settlement_evidence_requirements"?"salon_id, settlement_id, operation_kind":"rowid"}`).all()).results])));
  const before=await snapshot();
  const body={sourcePayrollEntryId:source.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Atomic evidence rollback test",operationId:"atomic-evidence-record"};
  core.database.exec(`CREATE TRIGGER test_evidence_failure BEFORE INSERT ON payroll_historical_settlement_operations BEGIN SELECT RAISE(ABORT, "TEST_EVIDENCE_INSERT_FAILURE"); END;`);
  try {
    await assert.rejects(()=>recordPayrollHistoricalSettlement(core,"main",body,actor,options),/TEST_EVIDENCE_INSERT_FAILURE/);
    assert.deepEqual(await snapshot(),before);
    console.log("VERIFIED_EVIDENCE_FAILURE_FULL_ROLLBACK");
  } finally {
    core.database.exec("DROP TRIGGER test_evidence_failure");
  }
  const result=await recordPayrollHistoricalSettlement(core,"main",body,actor,options);
  assert.equal(result.settlement.status,"recorded");
  const after=await snapshot();
  assert.equal(after.payroll_historical_settlements.length,1);
  assert.equal(after.payroll_historical_settlement_operations.length,1);
  assert.equal(after.payroll_historical_settlement_operations[0].settlement_id,result.settlement.id);
  assert.deepEqual(after.payroll_entries,before.payroll_entries);
  assert.deepEqual(after.payroll_approval_snapshots,before.payroll_approval_snapshots);
  assert.equal(after.payroll_approval_transaction_guards.length,0);
  console.log("VERIFIED_SUCCESSFUL_RETRY_AFTER_ROLLBACK");
  console.log("VERIFIED_ATOMIC_SETTLEMENT_EVIDENCE");
});

test("C2-C2 durable record replay evidence",async t=>{
  const {attendance,core}=await lockedFixture(t,"approved");
  const options={externalAttendanceDb:attendance};
  const correction=await adjust(attendance,core,{checkInTime:"08:00",operationId:"replay-proof-correction"});
  assert.equal(correction.status,200);
  const source=await core.prepare("SELECT * FROM payroll_entries WHERE status=?").bind("approved").first();
  assert.ok(source);
  const body={sourcePayrollEntryId:source.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Durable replay evidence test",operationId:"replay-proof-record"};
  const first=await recordPayrollHistoricalSettlement(core,"main",body,actor,options);
  const tables=["payroll_historical_settlements","payroll_historical_settlement_operations","payroll_carryover_adjustments","payroll_entries","payroll_approval_snapshots","payroll_approval_transaction_guards"];
  const snapshot=async()=>Object.fromEntries(await Promise.all(tables.map(async table=>[table,(await core.prepare(`SELECT * FROM ${table} ORDER BY ${table==="payroll_historical_settlement_operations"?"salon_id, operation_id":table==="payroll_historical_settlement_evidence_requirements"?"salon_id, settlement_id, operation_kind":"rowid"}`).all()).results])));
  const before=await snapshot();
  assert.equal(before.payroll_historical_settlement_operations.length,1);
  const replay=await recordPayrollHistoricalSettlement(core,"main",body,actor,options);
  assert.equal(replay.replayed,true);
  assert.equal(replay.settlement.id,first.settlement.id);
  assert.deepEqual(await snapshot(),before);
  for(const mode of ["missing","wrong-fingerprint"]){
    let reads=0;
    const faultDb={...core,prepare(sql){
      const statement=core.prepare(sql);
      if(!/SELECT.*FROM payroll_historical_settlement_operations/i.test(sql)) return statement;
      return {...statement,bind(...args){
        const bound=statement.bind(...args);
        return {...bound,async first(){reads++;const row=await bound.first();return mode==="missing"?null:{...row,request_fingerprint:"0".repeat(64)};}};
      }};
    }};
    await assert.rejects(()=>recordPayrollHistoricalSettlement(faultDb,"main",body,actor,options),error=>{
      const normalized=normalizePayrollTestError(error);
      assert.equal(normalized.status,409);
      assert.equal(normalized.code,"core_api:reconciliation_required");
      return true;
    });
    assert.equal(reads,1);
    assert.deepEqual(await snapshot(),before);
    console.log("VERIFIED_REPLAY_EVIDENCE_REJECTION:",mode);
  }
  console.log("VERIFIED_REPLAY_EVIDENCE_FAIL_CLOSED");
});

test("D2 void evidence atomic rollback",async t=>{
  const {attendance,core}=await lockedFixture(t,"approved");
  const options={externalAttendanceDb:attendance};
  const correction=await adjust(attendance,core,{checkInTime:"08:00",operationId:"atomic-void-correction"});
  assert.equal(correction.status,200);
  const source=await core.prepare("SELECT * FROM payroll_entries WHERE status=?").bind("approved").first();
  assert.ok(source);
  const first=await recordPayrollHistoricalSettlement(core,"main",{sourcePayrollEntryId:source.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Void rollback source",operationId:"atomic-void-record"},actor,options);
  const tables=["payroll_historical_settlements","payroll_historical_settlement_operations","payroll_carryover_adjustments","payroll_entries","payroll_approval_snapshots","payroll_approval_transaction_guards"];
  const snapshot=async()=>Object.fromEntries(await Promise.all(tables.map(async table=>[table,(await core.prepare(`SELECT * FROM ${table} ORDER BY ${table==="payroll_historical_settlement_operations"?"salon_id, operation_id":table==="payroll_historical_settlement_evidence_requirements"?"salon_id, settlement_id, operation_kind":"rowid"}`).all()).results])));
  const before=await snapshot();
  const body={reason:"Atomic void evidence test",operationId:"atomic-void-operation"};
  core.database.exec(`CREATE TRIGGER test_void_evidence_failure BEFORE INSERT ON payroll_historical_settlement_operations WHEN NEW.operation_kind = 'void' BEGIN SELECT RAISE(ABORT, 'TEST_VOID_EVIDENCE_FAILURE'); END;`);
  try {
    await assert.rejects(()=>voidPayrollHistoricalSettlement(core,"main",first.settlement.id,body,actor,options),/TEST_VOID_EVIDENCE_FAILURE/);
    assert.deepEqual(await snapshot(),before);
    console.log("VERIFIED_VOID_EVIDENCE_FAILURE_FULL_ROLLBACK");
  } finally {
    core.database.exec("DROP TRIGGER test_void_evidence_failure");
  }
  const result=await voidPayrollHistoricalSettlement(core,"main",first.settlement.id,body,actor,options);
  assert.equal(result.settlement.status,"void");
  const after=await snapshot();
  assert.equal(after.payroll_historical_settlements.length,1);
  assert.equal(after.payroll_historical_settlement_operations.length,2);
  const proof=after.payroll_historical_settlement_operations.find(row=>row.operation_kind==="void");
  assert.equal(proof.operation_id,body.operationId);
  assert.equal(proof.settlement_id,first.settlement.id);
  assert.deepEqual(after.payroll_entries,before.payroll_entries);
  assert.deepEqual(after.payroll_approval_snapshots,before.payroll_approval_snapshots);
  assert.equal(after.payroll_approval_transaction_guards.length,0);
  assert.equal(result.reconciliation.residualSignedHalalas,1250);
  console.log("VERIFIED_VOID_RETRY_AFTER_ROLLBACK");
  console.log("VERIFIED_ATOMIC_VOID_EVIDENCE");
});

test("D3-B durable void replay evidence",async t=>{
  const {attendance,core}=await lockedFixture(t,"approved");
  const options={externalAttendanceDb:attendance};
  const correction=await adjust(attendance,core,{checkInTime:"08:00",operationId:"void-proof-correction"});
  assert.equal(correction.status,200);
  const source=await core.prepare("SELECT * FROM payroll_entries WHERE status=?").bind("approved").first();
  assert.ok(source);
  const first=await recordPayrollHistoricalSettlement(core,"main",{sourcePayrollEntryId:source.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Void replay source",operationId:"void-proof-record"},actor,options);
  const body={reason:"Durable void replay",operationId:"void-proof-operation"};
  const result=await voidPayrollHistoricalSettlement(core,"main",first.settlement.id,body,actor,options);
  assert.equal(result.settlement.status,"void");
  const tables=["payroll_historical_settlements","payroll_historical_settlement_operations","payroll_carryover_adjustments","payroll_entries","payroll_approval_snapshots","payroll_approval_transaction_guards"];
  const snapshot=async()=>Object.fromEntries(await Promise.all(tables.map(async table=>[table,(await core.prepare(`SELECT * FROM ${table} ORDER BY ${table==="payroll_historical_settlement_operations"?"salon_id, operation_id":table==="payroll_historical_settlement_evidence_requirements"?"salon_id, settlement_id, operation_kind":"rowid"}`).all()).results])));
  const before=await snapshot();
  assert.equal(before.payroll_historical_settlement_operations.length,2);
  const replay=await voidPayrollHistoricalSettlement(core,"main",first.settlement.id,body,actor,options);
  assert.equal(replay.replayed,true);
  assert.deepEqual(await snapshot(),before);
  const reject=async(action,code)=>{
    await assert.rejects(action,error=>{const e=normalizePayrollTestError(error);assert.equal(e.status,409);assert.equal(e.code,code);return true;});
    assert.deepEqual(await snapshot(),before);
  };
  await reject(()=>voidPayrollHistoricalSettlement(core,"main",first.settlement.id,{...body,operationId:"different-operation"},actor,options),"core_payroll:historical_settlement_operation_reused");
  console.log("VERIFIED_VOID_REPLAY_WRONG_OPERATION_REJECTED");
  for(const mode of ["missing","wrong-fingerprint"]){
    let reads=0;
    const faultDb={...core,prepare(sql){
      const statement=core.prepare(sql);
      if(!/SELECT.*FROM payroll_historical_settlement_operations/i.test(sql)) return statement;
      return {...statement,bind(...args){const bound=statement.bind(...args);return {...bound,async first(){reads++;const row=await bound.first();return mode==="missing"?null:{...row,request_fingerprint:"0".repeat(64)};}};}};
    }};
    await reject(()=>voidPayrollHistoricalSettlement(faultDb,"main",first.settlement.id,body,actor,options),"core_api:reconciliation_required");
    assert.equal(reads,1);
    console.log("VERIFIED_VOID_REPLAY_EVIDENCE_REJECTION:",mode);
  }
  console.log("VERIFIED_DURABLE_VOID_REPLAY_FAIL_CLOSED");
});

test("D3-C2-B2 isolated settlement CHECK constraints",async t=>{
  const {DatabaseSync}=await import("node:sqlite");
  const {readFileSync}=await import("node:fs");
  const sql=readFileSync(new URL("../migrations/core/0128_payroll_historical_settlement_operations.sql",import.meta.url),"utf8");
  const definitions=sql.match(/CREATE TABLE payroll_historical_settlement_operations\s*\([\s\S]*?\)\s*(?:WITHOUT ROWID)?;/g);
  assert.equal(definitions?.length,1);
  const db=new DatabaseSync(":memory:");
  t.after(()=>db.close());
  db.exec(definitions[0]);
  const table="payroll_historical_settlement_operations";
  const statement=db.prepare(`INSERT INTO ${table} (salon_id,operation_id,operation_kind,settlement_id,actor_uid,request_fingerprint,created_at) VALUES (?,?,?,?,?,?,?)`);
  const good=["main","isolated-operation","record","isolated-settlement","isolated-owner","a".repeat(64),"2026-09-01T00:00:00Z"];
  const cases=[["empty-tenant",0,""],["empty-operation",1,""],["invalid-operation",1,"bad key!"],["oversized-operation",1,"a".repeat(129)],["invalid-kind",2,"update"],["empty-settlement",3,""],["empty-actor",4,""],["short-fingerprint",5,"abc"],["invalid-fingerprint",5,"z".repeat(64)],["empty-created-at",6,""]];
  for(const [label,index,value] of cases){
    const invalid=[...good]; invalid[index]=value;
    assert.throws(()=>statement.run(...invalid),/CHECK constraint failed/);
    assert.equal(db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get().total,0);
    console.log("VERIFIED_ISOLATED_CHECK_REJECTION:",label);
  }
  statement.run(...good);
  assert.equal(db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get().total,1);
  assert.throws(()=>statement.run(...good),/UNIQUE constraint failed/);
  const semanticDuplicate=[...good]; semanticDuplicate[1]="different-operation";
  assert.throws(()=>statement.run(...semanticDuplicate),/UNIQUE constraint failed/);
  assert.equal(db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get().total,1);
  console.log("VERIFIED_ISOLATED_CHECK_CONSTRAINTS: 10/10");
  console.log("VERIFIED_ISOLATED_UNIQUE_CONSTRAINTS: 2/2");
});

test("D3-C3-B2 protected settlement immutability",async t=>{
  const {attendance,core}=await lockedFixture(t,"approved");
  const options={externalAttendanceDb:attendance};
  const correction=await adjust(attendance,core,{checkInTime:"08:00",operationId:"protected-source-correction"});
  assert.equal(correction.status,200);
  const source=await core.prepare("SELECT * FROM payroll_entries WHERE status=?").bind("approved").first();
  assert.ok(source);
  const first=await recordPayrollHistoricalSettlement(core,"main",{sourcePayrollEntryId:source.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Protected settlement test",operationId:"protected-record"},actor,options);
  const id=first.settlement.id;
  const table="payroll_historical_settlements";
  const tables=[table,"payroll_historical_settlement_operations","payroll_carryover_adjustments","payroll_entries","payroll_approval_snapshots","payroll_approval_transaction_guards"];
  const snapshot=async()=>Object.fromEntries(await Promise.all(tables.map(async name=>[name,(await core.prepare(`SELECT * FROM ${name} ORDER BY ${name==="payroll_historical_settlement_operations"?"salon_id, operation_id":name==="payroll_historical_settlement_evidence_requirements"?"salon_id, settlement_id, operation_kind":"rowid"}`).all()).results])));
  const reject=async(label,fn)=>{
    const before=await snapshot();
    await assert.rejects(fn,/payroll_settlement_operation_immutable$/);
    assert.deepEqual(await snapshot(),before);
    console.log("VERIFIED_PROTECTED_SETTLEMENT_REJECTION:",label);
  };
  const fields={id:"different-id",salon_id:"other-salon",employee_id:"different-employee",source_payroll_month:"2026-07",source_payroll_entry_id:"different-entry",source_snapshot_id:"different-snapshot",direction:"deduction",amount_halalas:999,settlement_method:"cash",settlement_date:"2026-08-31",reference:"changed-reference",reason:"changed-reason",note:"changed-note",operation_id:"different-operation",recorded_by_uid:"different-actor",recorded_by_name:"different-name",created_at:"2026-01-01T00:00:00Z"};
  for(const [field,value] of Object.entries(fields)){
    assert.notEqual(first.settlement[field],value);
    await reject(field,()=>core.prepare(`UPDATE ${table} SET ${field}=? WHERE id=?`).bind(value,id).run());
  }
  await reject("delete-recorded",()=>core.prepare(`DELETE FROM ${table} WHERE id=?`).bind(id).run());
  await reject("incomplete-void",()=>core.prepare(`UPDATE ${table} SET status=? WHERE id=?`).bind("void",id).run());
  const original=await core.prepare(`SELECT * FROM ${table} WHERE id=?`).bind(id).first();
  const columns=Object.keys(original);
  const replace=row=>core.prepare(`INSERT OR REPLACE INTO ${table} (${columns.join(",")}) VALUES (${columns.map(()=>"?").join(",")})`).bind(...columns.map(key=>row[key])).run();
  const previousRecursive=core.database.prepare("PRAGMA recursive_triggers").get().recursive_triggers;
  try {
    for(const enabled of [0,1]){
      core.database.exec(`PRAGMA recursive_triggers=${enabled}`);
      await reject(`replace-primary-key-${enabled}`,()=>replace({...original,amount_halalas:999}));
      await reject(`replace-operation-key-${enabled}`,()=>replace({...original,id:"replacement-id",amount_halalas:999}));
    }
  } finally { core.database.exec(`PRAGMA recursive_triggers=${previousRecursive}`); }
  const result=await voidPayrollHistoricalSettlement(core,"main",id,{reason:"Legitimate protected void",operationId:"protected-void"},actor,options);
  assert.equal(result.settlement.status,"void");
  console.log("VERIFIED_LEGITIMATE_VOID_ALLOWED");
  await reject("restore-void",()=>core.prepare(`UPDATE ${table} SET status=? WHERE id=?`).bind("recorded",id).run());
  await reject("modify-void-reason",()=>core.prepare(`UPDATE ${table} SET void_reason=? WHERE id=?`).bind("different-reason",id).run());
  await reject("modify-void-actor",()=>core.prepare(`UPDATE ${table} SET voided_by_uid=? WHERE id=?`).bind("different-actor",id).run());
  await reject("modify-void-time",()=>core.prepare(`UPDATE ${table} SET voided_at=? WHERE id=?`).bind("2026-01-01T00:00:00Z",id).run());
  await reject("delete-void",()=>core.prepare(`DELETE FROM ${table} WHERE id=?`).bind(id).run());
  const final=await snapshot();
  assert.equal(final.payroll_historical_settlements.length,1);
  assert.equal(final.payroll_historical_settlement_operations.length,2);
  assert.equal(final.payroll_approval_transaction_guards.length,0);
  console.log("VERIFIED_PROTECTED_SETTLEMENT_IMMUTABILITY: 28/28");
});

test("D3-C3-B3-B2-B mandatory settlement evidence",async t=>{
  const {attendance,core}=await lockedFixture(t,"approved");
  const options={externalAttendanceDb:attendance};
  assert.equal(core.database.prepare("PRAGMA foreign_keys").get().foreign_keys,1);
  const correction=await adjust(attendance,core,{checkInTime:"08:00",operationId:"mandatory-evidence-correction"});
  assert.equal(correction.status,200);
  const source=await core.prepare("SELECT * FROM payroll_entries WHERE status=?").bind("approved").first();
  assert.ok(source);
  const first=await recordPayrollHistoricalSettlement(core,"main",{sourcePayrollEntryId:source.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Mandatory evidence test",operationId:"mandatory-record"},actor,options);
  const id=first.settlement.id;
  const table="payroll_historical_settlements";
  const requirements="payroll_historical_settlement_evidence_requirements";
  const tables=[table,requirements,"payroll_historical_settlement_operations","payroll_carryover_adjustments","payroll_entries","payroll_approval_snapshots","payroll_approval_transaction_guards"];
  const snapshot=async()=>Object.fromEntries(await Promise.all(tables.map(async name=>[name,(await core.prepare(`SELECT * FROM ${name} ORDER BY ${name==="payroll_historical_settlement_operations"?"salon_id, operation_id":name==="payroll_historical_settlement_evidence_requirements"?"salon_id, settlement_id, operation_kind":"rowid"}`).all()).results])));
  const reject=async(label,fn,pattern)=>{
    const before=await snapshot();
    await assert.rejects(fn,pattern);
    assert.deepEqual(await snapshot(),before);
    console.log("VERIFIED_MANDATORY_EVIDENCE_REJECTION:",label);
  };
  const before=await snapshot();
  assert.equal(before[requirements].length,1);
  assert.equal(before[requirements][0].operation_kind,"record");
  assert.equal(before[requirements][0].settlement_id,id);
  const original=first.settlement;
  const columns=Object.keys(original);
  const row={...original,id:"record-without-evidence",operation_id:"missing-record-evidence"};
  await reject("record-without-evidence",()=>core.prepare(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(()=>"?").join(",")})`).bind(...columns.map(key=>row[key])).run(),/FOREIGN KEY constraint failed/);
  const now="2026-09-01T01:00:00Z";
  const directVoid=()=>core.prepare(`UPDATE ${table} SET status=?,voided_at=?,voided_by_uid=?,void_reason=?,updated_at=? WHERE id=?`).bind("void",now,actor.uid,"Direct void without evidence",now,id);
  await reject("void-without-evidence",()=>directVoid().run(),/FOREIGN KEY constraint failed/);
  await reject("batch-void-without-evidence",()=>core.batch([directVoid()]),/FOREIGN KEY constraint failed/);
  await reject("requirement-update",()=>core.prepare(`UPDATE ${requirements} SET settlement_id=? WHERE settlement_id=?`).bind("changed-id",id).run(),/payroll_settlement_operation_immutable$/);
  await reject("requirement-delete",()=>core.prepare(`DELETE FROM ${requirements} WHERE settlement_id=?`).bind(id).run(),/payroll_settlement_operation_immutable$/);
  const previousRecursive=core.database.prepare("PRAGMA recursive_triggers").get().recursive_triggers;
  try {
    for(const enabled of [0,1]){
      core.database.exec(`PRAGMA recursive_triggers=${enabled}`);
      await reject(`requirement-replace-${enabled}`,()=>core.prepare(`INSERT OR REPLACE INTO ${requirements} (salon_id,settlement_id,operation_kind) VALUES (?,?,?)`).bind("main",id,"record").run(),/payroll_settlement_operation_immutable$/);
    }
  } finally { core.database.exec(`PRAGMA recursive_triggers=${previousRecursive}`); }
  const result=await voidPayrollHistoricalSettlement(core,"main",id,{reason:"Valid mandatory evidence void",operationId:"mandatory-void"},actor,options);
  assert.equal(result.settlement.status,"void");
  const final=await snapshot();
  assert.equal(final[requirements].length,2);
  assert.equal(final.payroll_historical_settlement_operations.length,2);
  assert.deepEqual(final[requirements].map(row=>row.operation_kind).sort(),["record","void"]);
  assert.equal(final.payroll_approval_transaction_guards.length,0);
  assert.deepEqual(core.database.prepare("PRAGMA foreign_key_check").all(),[]);
  console.log("VERIFIED_MANDATORY_EVIDENCE_ATOMICITY");
  console.log("VERIFIED_MANDATORY_EVIDENCE_REJECTIONS: 7/7");
});

test("D3-C3-B3-B2-D pre-evidence settlement protection",async t=>{
  const {attendance,core}=await lockedFixture(t,"approved");
  const options={externalAttendanceDb:attendance};
  const correction=await adjust(attendance,core,{checkInTime:"08:00",operationId:"pre-evidence-correction"});
  assert.equal(correction.status,200);
  const source=await core.prepare("SELECT * FROM payroll_entries WHERE status=?").bind("approved").first();
  assert.ok(source);
  const first=await recordPayrollHistoricalSettlement(core,"main",{sourcePayrollEntryId:source.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Pre-evidence protection source",operationId:"pre-evidence-source"},actor,options);
  const table="payroll_historical_settlements";
  const requirements="payroll_historical_settlement_evidence_requirements";
  const operations="payroll_historical_settlement_operations";
  const tables=[table,requirements,operations,"payroll_carryover_adjustments","payroll_entries","payroll_approval_snapshots","payroll_approval_transaction_guards"];
  const snapshot=async()=>Object.fromEntries(await Promise.all(tables.map(async name=>[name,(await core.prepare(`SELECT * FROM ${name} ORDER BY ${name==="payroll_historical_settlement_operations"?"salon_id, operation_id":name==="payroll_historical_settlement_evidence_requirements"?"salon_id, settlement_id, operation_kind":"rowid"}`).all()).results])));
  const before=await snapshot();
  const pending={...first.settlement,id:"pre-evidence-pending",operation_id:"pre-evidence-pending-op"};
  const columns=Object.keys(pending);
  const insert=(row,replace=false)=>core.prepare(`INSERT ${replace?"OR REPLACE ":""}INTO ${table} (${columns.join(",")}) VALUES (${columns.map(()=>"?").join(",")})`).bind(...columns.map(key=>row[key]));
  const cases=[
    ["amount",()=>core.prepare(`UPDATE ${table} SET amount_halalas=? WHERE id=?`).bind(999,pending.id)],
    ["tenant",()=>core.prepare(`UPDATE ${table} SET salon_id=? WHERE id=?`).bind("other-salon",pending.id)],
    ["identity",()=>core.prepare(`UPDATE ${table} SET id=? WHERE id=?`).bind("changed-id",pending.id)],
    ["operation",()=>core.prepare(`UPDATE ${table} SET operation_id=? WHERE id=?`).bind("changed-operation",pending.id)],
    ["delete",()=>core.prepare(`DELETE FROM ${table} WHERE id=?`).bind(pending.id)],
    ["replace-id",()=>insert({...pending,amount_halalas:999},true)],
    ["replace-operation",()=>insert({...pending,id:"replacement-id",amount_halalas:999},true)],
  ];
  for(const [label,mutation] of cases){
    await assert.rejects(()=>core.batch([insert(pending),mutation()]),/payroll_settlement_operation_immutable$/);
    assert.deepEqual(await snapshot(),before);
    console.log("VERIFIED_PRE_EVIDENCE_REJECTION:",label);
  }
  assert.deepEqual(core.database.prepare("PRAGMA foreign_key_check").all(),[]);
  console.log("VERIFIED_PRE_EVIDENCE_PROTECTION: 7/7");
});

test("D3-C3-B3-E3-B1 legacy settlement migration",async t=>{
  const {DatabaseSync}=await import("node:sqlite");
  const {readdirSync,readFileSync}=await import("node:fs");
  const db=new DatabaseSync(":memory:");
  t.after(()=>db.close());
  db.exec("PRAGMA foreign_keys=ON");
  assert.equal(db.prepare("PRAGMA foreign_keys").get().foreign_keys,1);
  const directory=new URL("../migrations/core/",import.meta.url);
  const migrations=readdirSync(directory).filter(name=>name.endsWith(".sql")).sort();
  const target="0128_payroll_historical_settlement_operations.sql";
  assert.equal(migrations.filter(name=>name===target).length,1);
  const previous=migrations.filter(name=>name<target);
  assert.ok(previous.at(-1).startsWith("0127_"));
  for(const name of previous) db.exec(readFileSync(new URL(name,directory),"utf8"));
  const table="payroll_historical_settlements";
  const operations="payroll_historical_settlement_operations";
  const requirements="payroll_historical_settlement_evidence_requirements";
  const insert=db.prepare(`INSERT INTO ${table} (id,salon_id,employee_id,source_payroll_month,source_payroll_entry_id,source_snapshot_id,direction,amount_halalas,settlement_method,settlement_date,reason,status,operation_id,recorded_by_uid,voided_at,voided_by_uid,void_reason,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const now="2026-09-01T00:00:00Z";
  insert.run("legacy-recorded","main","legacy-employee","2026-08","legacy-entry","legacy-snapshot","addition",1000,"bank_transfer","2026-09-01","Legacy recorded fixture","recorded","legacy-record-op","legacy-owner",null,null,null,now,now);
  insert.run("legacy-void","main","legacy-employee","2026-08","legacy-entry","legacy-snapshot","deduction",500,"cash","2026-09-01","Legacy void fixture","void","legacy-void-record-op","legacy-owner",now,"legacy-owner","Legacy cancellation",now,now);
  const snapshot=()=>db.prepare(`SELECT * FROM ${table} ORDER BY id`).all();
  const before=snapshot();
  assert.equal(before.length,2);
  db.exec("BEGIN");
  try { db.exec(readFileSync(new URL(target,directory),"utf8")); db.exec("COMMIT"); } catch(error) { db.exec("ROLLBACK"); throw error; }
  assert.deepEqual(snapshot(),before);
  console.log("VERIFIED_LEGACY_ROWS_PRESERVED");
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${operations}`).get().n,0);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${requirements}`).get().n,0);
  console.log("VERIFIED_NO_SYNTHETIC_LEGACY_EVIDENCE");
  assert.throws(()=>insert.run("new-without-proof","main","legacy-employee","2026-08","legacy-entry","legacy-snapshot","addition",100,"cash","2026-09-01","New missing proof","recorded","new-missing-proof","legacy-owner",null,null,null,now,now),/FOREIGN KEY constraint failed/);
  assert.deepEqual(snapshot(),before);
  console.log("VERIFIED_POST_MIGRATION_RECORD_REQUIRES_EVIDENCE");
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[]);
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
  console.log("VERIFIED_LEGACY_MIGRATION_INTEGRITY");
  const fullSnapshot=()=>[snapshot(),db.prepare(`SELECT * FROM ${operations} ORDER BY operation_id`).all(),db.prepare(`SELECT * FROM ${requirements} ORDER BY settlement_id,operation_kind`).all()];
  const reject=(label,fn,pattern)=>{
    const stable=fullSnapshot();
    assert.throws(fn,pattern);
    assert.deepEqual(fullSnapshot(),stable);
    console.log("VERIFIED_LEGACY_PROTECTION_REJECTION:",label);
  };
  const immutable=/payroll_settlement_operation_immutable$/;
  const insertRetroactiveProof=db.prepare(`INSERT INTO ${operations} (salon_id,operation_id,operation_kind,settlement_id,actor_uid,request_fingerprint,created_at) VALUES (?,?,?,?,?,?,?)`);
  const retroactiveCases=[
    ["legacy-record","main","legacy-record-op","record","legacy-recorded"],
    ["legacy-void","main","fabricated-legacy-void-op","void","legacy-void"],
    ["wrong-tenant","other","legacy-record-op","record","legacy-recorded"],
    ["missing-settlement","main","fabricated-missing-op","record","missing-settlement"],
  ];
  for(const [label,tenant,operationId,kind,settlementId] of retroactiveCases){
    reject(label,()=>insertRetroactiveProof.run(tenant,operationId,kind,settlementId,"legacy-owner","a".repeat(64),now),/payroll_settlement_operation_evidence_mismatch$/);
    console.log("VERIFIED_RETROACTIVE_EVIDENCE_REJECTION:",label);
  }
  console.log("VERIFIED_RETROACTIVE_EVIDENCE_REJECTIONS: 4/4");
  const baseline="payroll_historical_settlement_legacy_baseline";
  const baselineRows=()=>db.prepare(`SELECT * FROM ${baseline} ORDER BY salon_id,settlement_id`).all();
  const baselineBefore=baselineRows();
  assert.deepEqual(baselineBefore.map(row=>({...row})),[
    {salon_id:"main",settlement_id:"legacy-recorded",initial_status:"recorded"},
    {salon_id:"main",settlement_id:"legacy-void",initial_status:"void"},
  ]);
  const baselineSnapshot=()=>[fullSnapshot(),baselineRows()];
  const baselineReject=(label,fn,pattern)=>{
    const stable=baselineSnapshot();
    assert.throws(fn,pattern);
    assert.deepEqual(baselineSnapshot(),stable);
    console.log("VERIFIED_BASELINE_SECURITY_REJECTION:",label);
  };
  const transaction=fn=>{db.exec("BEGIN");try{fn();db.exec("COMMIT");}catch(error){if(db.isTransaction)db.exec("ROLLBACK");throw error;}};
  const requirementInsert=db.prepare(`INSERT INTO ${requirements} (salon_id,settlement_id,operation_kind) VALUES (?,?,?)`);
  const mismatch=/payroll_settlement_operation_evidence_mismatch$/;
  baselineReject("legacy-record-pair",()=>transaction(()=>{requirementInsert.run("main","legacy-recorded","record");insertRetroactiveProof.run("main","legacy-record-op","record","legacy-recorded","legacy-owner","a".repeat(64),now);}),mismatch);
  baselineReject("legacy-void-pair",()=>transaction(()=>{requirementInsert.run("main","legacy-void","void");insertRetroactiveProof.run("main","fabricated-void-op","void","legacy-void","legacy-owner","a".repeat(64),now);}),mismatch);
  baselineReject("premature-void",()=>requirementInsert.run("main","legacy-recorded","void"),mismatch);
  baselineReject("missing-settlement",()=>requirementInsert.run("main","missing-settlement","record"),mismatch);
  baselineReject("wrong-tenant",()=>requirementInsert.run("other","legacy-recorded","record"),mismatch);
  baselineReject("baseline-insert",()=>db.prepare(`INSERT INTO ${baseline} VALUES (?,?,?)`).run("main","fake","recorded"),immutable);
  baselineReject("baseline-update",()=>db.prepare(`UPDATE ${baseline} SET initial_status=? WHERE settlement_id=?`).run("recorded","legacy-void"),immutable);
  baselineReject("baseline-delete",()=>db.prepare(`DELETE FROM ${baseline} WHERE settlement_id=?`).run("legacy-recorded"),immutable);
  const baselineRecursive=db.prepare("PRAGMA recursive_triggers").get().recursive_triggers;
  try {
    for(const enabled of [0,1]){
      db.exec(`PRAGMA recursive_triggers=${enabled}`);
      baselineReject(`baseline-replace-${enabled}`,()=>db.prepare(`INSERT OR REPLACE INTO ${baseline} VALUES (?,?,?)`).run("main","legacy-void","recorded"),immutable);
    }
  } finally {db.exec(`PRAGMA recursive_triggers=${baselineRecursive}`);}
  assert.deepEqual(baselineRows(),baselineBefore);
  console.log("VERIFIED_BASELINE_SECURITY_REJECTIONS: 10/10");
  reject("recorded-amount",()=>db.prepare(`UPDATE ${table} SET amount_halalas=? WHERE id=?`).run(999,"legacy-recorded"),immutable);
  reject("recorded-employee",()=>db.prepare(`UPDATE ${table} SET employee_id=? WHERE id=?`).run("different-employee","legacy-recorded"),immutable);
  reject("recorded-delete",()=>db.prepare(`DELETE FROM ${table} WHERE id=?`).run("legacy-recorded"),immutable);
  reject("void-restore",()=>db.prepare(`UPDATE ${table} SET status=? WHERE id=?`).run("recorded","legacy-void"),immutable);
  reject("void-reason",()=>db.prepare(`UPDATE ${table} SET void_reason=? WHERE id=?`).run("changed-reason","legacy-void"),immutable);
  reject("void-delete",()=>db.prepare(`DELETE FROM ${table} WHERE id=?`).run("legacy-void"),immutable);
  const original=before.find(row=>row.id==="legacy-recorded");
  const columns=Object.keys(original);
  const replace=row=>db.prepare(`INSERT OR REPLACE INTO ${table} (${columns.join(",")}) VALUES (${columns.map(()=>"?").join(",")})`).run(...columns.map(key=>row[key]));
  const recursive=db.prepare("PRAGMA recursive_triggers").get().recursive_triggers;
  try {
    for(const enabled of [0,1]){
      db.exec(`PRAGMA recursive_triggers=${enabled}`);
      reject(`replace-id-${enabled}`,()=>replace({...original,amount_halalas:999}),immutable);
      reject(`replace-operation-${enabled}`,()=>replace({...original,id:"replacement",amount_halalas:999}),immutable);
    }
  } finally {db.exec(`PRAGMA recursive_triggers=${recursive}`);}
  const voidTime="2026-12-10T00:00:00Z";
  const voidReason="Post-migration cancellation";
  const voidUpdate=()=>db.prepare(`UPDATE ${table} SET status=?,voided_at=?,voided_by_uid=?,void_reason=?,updated_at=? WHERE id=?`).run("void",voidTime,"legacy-owner",voidReason,voidTime,"legacy-recorded");
  reject("void-without-proof",voidUpdate,/FOREIGN KEY constraint failed/);
  const {payrollSettlementFingerprint,buildPayrollSettlementOperationStatement}=await import("./core/payroll-settlement-identity.js");
  const identity={kind:"void",salonId:"main",operationId:"post-migration-void-op",settlementId:"legacy-recorded",actorUid:"legacy-owner",reason:voidReason,createdAt:voidTime};
  const proof=buildPayrollSettlementOperationStatement({...identity,fingerprint:await payrollSettlementFingerprint(identity)});
  db.exec("BEGIN");
  try {
    voidUpdate();
    db.prepare(proof.sql).run(...proof.params);
    db.exec("COMMIT");
  } catch(error) {db.exec("ROLLBACK");throw error;}
  assert.equal(db.prepare(`SELECT status FROM ${table} WHERE id=?`).get("legacy-recorded").status,"void");
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${operations} WHERE operation_kind=?`).get("record").n,0);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${operations} WHERE operation_kind=?`).get("void").n,1);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${requirements}`).get().n,1);
  assert.deepEqual(snapshot().find(row=>row.id==="legacy-void"),before.find(row=>row.id==="legacy-void"));
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[]);
  console.log("VERIFIED_LEGACY_PROTECTION_REJECTIONS: 11/11");
  console.log("VERIFIED_LEGACY_VOID_WITH_NEW_EVIDENCE");
  console.log("VERIFIED_NO_RETROACTIVE_RECORD_PROOF");
  assert.deepEqual(baselineRows(),baselineBefore);
  console.log("VERIFIED_BASELINE_PRESERVED_AFTER_LEGITIMATE_VOID");
});

test("D3-C3-B3-F4 settlement rowid protection",async t=>{
  const {attendance,core}=await lockedFixture(t,"approved");
  const options={externalAttendanceDb:attendance};
  const correction=await adjust(attendance,core,{checkInTime:"08:00",operationId:"rowid-correction"});
  assert.equal(correction.status,200);
  const source=await core.prepare("SELECT * FROM payroll_entries WHERE status=?").bind("approved").first();
  assert.ok(source);
  const result=await recordPayrollHistoricalSettlement(core,"main",{sourcePayrollEntryId:source.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Rowid protection test",operationId:"rowid-record"},actor,options);
  const id=result.settlement.id;
  const table="payroll_historical_settlements";
  const db=core.database;
  const original=db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id);
  const internalId=db.prepare(`SELECT rowid AS internal_id FROM ${table} WHERE id=?`).get(id).internal_id;
  const columns=Object.keys(original);
  const tables=[table,"payroll_historical_settlement_operations","payroll_historical_settlement_evidence_requirements","payroll_historical_settlement_legacy_baseline","payroll_carryover_adjustments","payroll_entries","payroll_approval_snapshots","payroll_approval_transaction_guards"];
  const snapshot=()=>tables.map(name=>db.prepare(`SELECT * FROM ${name}`).all().map(row=>JSON.stringify(row)).sort());
  const immutable=/payroll_settlement_operation_immutable$/;
  const reject=(label,fn)=>{const before=snapshot();assert.throws(fn,immutable);assert.deepEqual(snapshot(),before);assert.equal(db.prepare(`SELECT rowid AS internal_id FROM ${table} WHERE id=?`).get(id).internal_id,internalId);console.log("VERIFIED_ROWID_REJECTION:",label);};
  const recursive=db.prepare("PRAGMA recursive_triggers").get().recursive_triggers;
  try {
    for(const enabled of [0,1]){
      db.exec(`PRAGMA recursive_triggers=${enabled}`);
      for(const alias of ["rowid","_rowid_","oid"]){
        reject(`update-${alias}-${enabled}`,()=>db.prepare(`UPDATE ${table} SET ${alias}=? WHERE id=?`).run(internalId+100,id));
        const replacement={...original,id:"rowid-replacement",operation_id:"rowid-replacement-op",amount_halalas:999};
        reject(`replace-${alias}-${enabled}`,()=>db.prepare(`INSERT OR REPLACE INTO ${table} (${alias},${columns.join(",")}) VALUES (${["?",...columns.map(()=>"?")].join(",")})`).run(internalId,...columns.map(key=>replacement[key])));
        const now="2026-12-10T00:00:00Z";
        reject(`void-change-${alias}-${enabled}`,()=>db.prepare(`UPDATE ${table} SET ${alias}=?,status=?,voided_at=?,voided_by_uid=?,void_reason=?,updated_at=? WHERE id=?`).run(internalId+100,"void",now,actor.uid,"Invalid rowid transition",now,id));
      }
    }
  } finally {db.exec(`PRAGMA recursive_triggers=${recursive}`);}
  for(const name of ["payroll_historical_settlement_operations","payroll_historical_settlement_evidence_requirements","payroll_historical_settlement_legacy_baseline"]){
    for(const alias of ["rowid","_rowid_","oid"]){
      assert.throws(()=>db.prepare(`SELECT ${alias} FROM ${name}`).all(),/no such column/i);
    }
  }
  console.log("VERIFIED_WITHOUT_ROWID_ALIASES: 9/9");
  const cancelled=await voidPayrollHistoricalSettlement(core,"main",id,{reason:"Legitimate rowid-preserving void",operationId:"rowid-void"},actor,options);
  assert.equal(cancelled.settlement.status,"void");
  assert.equal(db.prepare(`SELECT rowid AS internal_id FROM ${table} WHERE id=?`).get(id).internal_id,internalId);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[]);
  console.log("VERIFIED_ROWID_REJECTIONS: 18/18");
  console.log("VERIFIED_LEGITIMATE_VOID_PRESERVES_ROWID");
});

test("R1-B5-C4-B atomic settlement execution",async t=>{
  const {attendance,core}=await lockedFixture(t,"approved");
  const {beginIdempotentOperation}=await import("./core/idempotency.js");
  const correction=await adjust(attendance,core,{checkInTime:"08:00",operationId:"atomic-execution-correction"});
  assert.equal(correction.status,200);
  const source=await core.prepare("SELECT * FROM payroll_entries WHERE status=?").bind("approved").first();
  assert.ok(source);
  const db=core.database;
  const tables=["payroll_historical_settlements","payroll_historical_settlement_operations","payroll_historical_settlement_evidence_requirements","payroll_historical_settlement_legacy_baseline","payroll_carryover_adjustments","payroll_entries","payroll_approval_snapshots","payroll_approval_transaction_guards","core_idempotency_operations"];
  const snapshot=()=>tables.map(name=>db.prepare(`SELECT * FROM ${name}`).all().map(row=>JSON.stringify(row)).sort());
  const ledger=operationId=>db.prepare("SELECT * FROM core_idempotency_operations WHERE salon_id=? AND operation_id=?").get("main",operationId);
  const makeExecution=operationId=>Object.freeze({salonId:"main",actorUid:actor.uid,operationId,fingerprint:"a".repeat(64),requestId:`request-${operationId}`,executionToken:`executor-${operationId}`});
  const recordExecution=makeExecution("atomic-record");
  const recordBody={sourcePayrollEntryId:source.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Atomic execution verification",operationId:recordExecution.operationId};
  const record=execution=>recordPayrollHistoricalSettlement(core,"main",recordBody,actor,{externalAttendanceDb:attendance,settlementExecution:execution});
  const reject=async(label,fn)=>{const before=snapshot();await assert.rejects(fn,/NOT NULL constraint failed: core_idempotency_operations.salon_id/);assert.deepEqual(snapshot(),before);console.log("VERIFIED_ATOMIC_EXECUTION_ROLLBACK:",label);};
  await reject("record-missing-ledger",()=>record(recordExecution));
  const acquire=async execution=>{const gate=await beginIdempotentOperation(core,execution.salonId,execution.operationId,execution.fingerprint,execution.requestId,execution.executionToken);assert.equal(gate.action,"proceed");};
  await acquire(recordExecution);
  await reject("record-wrong-owner",()=>record({...recordExecution,executionToken:"wrong-executor"}));
  await reject("record-wrong-fingerprint",()=>record({...recordExecution,fingerprint:"b".repeat(64)}));
  assert.equal(ledger(recordExecution.operationId).state,"pending");
  const result=await record(recordExecution);
  const id=result.settlement.id;
  assert.equal(result.settlement.status,"recorded");
  const verifyReceipt=(execution,kind)=>{const row=ledger(execution.operationId);assert.equal(row.state,"completed");assert.equal(row.response_status,200);assert.equal(row.execution_token,execution.executionToken);const payload=JSON.parse(row.response_body);assert.equal(payload.ok,true);const proof=db.prepare("SELECT * FROM payroll_historical_settlement_operations WHERE salon_id=? AND operation_id=?").get("main",execution.operationId);assert.ok(proof);assert.deepEqual(payload.receipt,{version:"payroll-settlement-receipt-v1",salonId:"main",operationId:execution.operationId,settlementId:id,actorUid:actor.uid,kind,fingerprint:proof.request_fingerprint});};
  verifyReceipt(recordExecution,"record");
  console.log("VERIFIED_ATOMIC_RECORD_LEDGER_COMMIT");
  const voidExecution=makeExecution("atomic-void");
  const cancel=execution=>voidPayrollHistoricalSettlement(core,"main",id,{reason:"Atomic cancellation verification",operationId:voidExecution.operationId},actor,{externalAttendanceDb:attendance,settlementExecution:execution});
  await reject("void-missing-ledger",()=>cancel(voidExecution));
  await acquire(voidExecution);
  await reject("void-wrong-owner",()=>cancel({...voidExecution,executionToken:"wrong-executor"}));
  await reject("void-wrong-fingerprint",()=>cancel({...voidExecution,fingerprint:"b".repeat(64)}));
  assert.equal(ledger(voidExecution.operationId).state,"pending");
  const cancelled=await cancel(voidExecution);
  assert.equal(cancelled.settlement.status,"void");
  verifyReceipt(voidExecution,"void");
  verifyReceipt(recordExecution,"record");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM payroll_historical_settlements").get().n,1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM payroll_historical_settlement_operations").get().n,2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM payroll_historical_settlement_evidence_requirements").get().n,2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM payroll_approval_transaction_guards").get().n,0);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[]);
  console.log("VERIFIED_ATOMIC_VOID_LEDGER_COMMIT");
  console.log("VERIFIED_ATOMIC_EXECUTION_ROLLBACKS: 6/6");
  console.log("VERIFIED_ATOMIC_SETTLEMENT_EXECUTION: 8/8");
});

test("R1-B5-D3 durable receipt verification",async t=>{
  const {attendance,core}=await lockedFixture(t,"approved");
  const {verifyPayrollSettlementReceipt}=await import("./core/payroll-settlement-identity.js");
  const correction=await adjust(attendance,core,{checkInTime:"08:00",operationId:"receipt-test-correction"});
  assert.equal(correction.status,200);
  const source=await core.prepare("SELECT * FROM payroll_entries WHERE status=?").bind("approved").first();
  assert.ok(source);
  const operationId="receipt-test-record";
  const result=await recordPayrollHistoricalSettlement(core,"main",{sourcePayrollEntryId:source.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Durable receipt verification",operationId},actor,{externalAttendanceDb:attendance});
  const proof=await core.prepare("SELECT * FROM payroll_historical_settlement_operations WHERE salon_id=? AND operation_id=?").bind("main",operationId).first();
  assert.ok(proof);
  const execution={salonId:"main",operationId,actorUid:actor.uid};
  const receipt={version:"payroll-settlement-receipt-v1",...execution,settlementId:result.settlement.id,kind:"record",fingerprint:proof.request_fingerprint};
  const gateFor=value=>({action:"replay",status:200,responseBody:JSON.stringify({ok:true,receipt:value})});
  const gate=gateFor(receipt);
  const verified=await verifyPayrollSettlementReceipt(core,execution,gate,"record");
  assert.deepEqual(verified,receipt);
  assert.ok(Object.isFrozen(verified));
  console.log("VERIFIED_DURABLE_RECORD_RECEIPT");
  const tables=["payroll_historical_settlements","payroll_historical_settlement_operations","payroll_historical_settlement_evidence_requirements","payroll_carryover_adjustments","payroll_entries","payroll_approval_snapshots","core_idempotency_operations"];
  const snapshot=()=>tables.map(name=>core.database.prepare(`SELECT * FROM ${name}`).all().map(row=>JSON.stringify(row)).sort());
  const reject=async(label,fn)=>{const before=snapshot();await assert.rejects(fn,error=>error.status===409&&error.code==="core_api:reconciliation_required");assert.deepEqual(snapshot(),before);console.log("VERIFIED_RECEIPT_REJECTION:",label);};
  for(const [field,value] of Object.entries({version:"wrong-version",salonId:"other",operationId:"other-op",actorUid:"other-actor",settlementId:"other-settlement",kind:"void",fingerprint:"f".repeat(64)})){
    await reject(field,()=>verifyPayrollSettlementReceipt(core,execution,gateFor({...receipt,[field]:value}),"record"));
  }
  await reject("malformed-json",()=>verifyPayrollSettlementReceipt(core,execution,{...gate,responseBody:"invalid-json"},"record"));
  await reject("missing-receipt",()=>verifyPayrollSettlementReceipt(core,execution,{...gate,responseBody:JSON.stringify({ok:true})},"record"));
  await reject("unsuccessful-payload",()=>verifyPayrollSettlementReceipt(core,execution,{...gate,responseBody:JSON.stringify({ok:false,receipt})},"record"));
  await reject("wrong-status",()=>verifyPayrollSettlementReceipt(core,execution,{...gate,status:202},"record"));
  await reject("pending-gate",()=>verifyPayrollSettlementReceipt(core,execution,{...gate,action:"in_progress"},"record"));
  const missingExecution={...execution,operationId:"missing-operation"};
  await reject("missing-proof",()=>verifyPayrollSettlementReceipt(core,missingExecution,gateFor({...receipt,operationId:"missing-operation"}),"record"));
  const voidOperationId="receipt-test-void";
  const cancelled=await voidPayrollHistoricalSettlement(core,"main",result.settlement.id,{reason:"Durable void receipt verification",operationId:voidOperationId},actor,{externalAttendanceDb:attendance});
  assert.equal(cancelled.settlement.status,"void");
  const voidProof=await core.prepare("SELECT * FROM payroll_historical_settlement_operations WHERE salon_id=? AND operation_id=?").bind("main",voidOperationId).first();
  assert.ok(voidProof);
  const voidExecution={...execution,operationId:voidOperationId};
  const voidReceipt={...receipt,operationId:voidOperationId,kind:"void",fingerprint:voidProof.request_fingerprint};
  assert.deepEqual(await verifyPayrollSettlementReceipt(core,voidExecution,gateFor(voidReceipt),"void",result.settlement.id),voidReceipt);
  await reject("wrong-void-target",()=>verifyPayrollSettlementReceipt(core,voidExecution,gateFor(voidReceipt),"void","wrong-target"));
  await reject("missing-void-target",()=>verifyPayrollSettlementReceipt(core,voidExecution,gateFor(voidReceipt),"void"));
  console.log("VERIFIED_DURABLE_VOID_RECEIPT");
  console.log("VERIFIED_RECEIPT_REJECTIONS: 15/15");
  console.log("VERIFIED_RECEIPT_READ_ONLY");
});

test("R1-B5-D4-B verified settlement read",async t=>{
  const {attendance,core}=await lockedFixture(t,"approved");
  const {readVerifiedPayrollSettlement}=await import("./core/payroll-settlement-identity.js");
  const options={externalAttendanceDb:attendance};
  const correction=await adjust(attendance,core,{checkInTime:"08:00",operationId:"verified-read-correction"});
  assert.equal(correction.status,200);
  const source=await core.prepare("SELECT * FROM payroll_entries WHERE status=?").bind("approved").first();
  assert.ok(source);
  const operationId="verified-read-record";
  const result=await recordPayrollHistoricalSettlement(core,"main",{sourcePayrollEntryId:source.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Verified settlement read",reference:"REFERENCE-001",note:"Original note",operationId},actor,options);
  const id=result.settlement.id;
  const execution={salonId:"main",operationId,actorUid:actor.uid};
  const makeGate=async(context,kind)=>{const proof=await core.prepare("SELECT * FROM payroll_historical_settlement_operations WHERE salon_id=? AND operation_id=?").bind(context.salonId,context.operationId).first();assert.ok(proof);return {action:"replay",status:200,responseBody:JSON.stringify({ok:true,receipt:{version:"payroll-settlement-receipt-v1",...context,settlementId:id,kind,fingerprint:proof.request_fingerprint}})};};
  const gate=await makeGate(execution,"record");
  const tables=["payroll_historical_settlements","payroll_historical_settlement_operations","payroll_historical_settlement_evidence_requirements","payroll_historical_settlement_legacy_baseline","payroll_carryover_adjustments","payroll_entries","payroll_approval_snapshots","payroll_approval_transaction_guards","core_idempotency_operations"];
  const snapshot=()=>tables.map(name=>core.database.prepare(`SELECT * FROM ${name}`).all().map(row=>JSON.stringify(row)).sort());
  const before=snapshot();
  const verified=await readVerifiedPayrollSettlement(core,execution,gate,"record");
  assert.deepEqual(verified.settlement,result.settlement);
  assert.equal(verified.replayed,true);
  assert.deepEqual(snapshot(),before);
  console.log("VERIFIED_RECORD_READ_ONLY");
  const faultDb=transform=>({prepare(sql){const prepared=core.prepare(sql);if(!/SELECT \* FROM payroll_historical_settlements WHERE salon_id = \? AND id = \?/.test(sql))return prepared;return {bind(...params){const bound=prepared.bind(...params);return {async first(){return transform(await bound.first());}};}};}});
  const reject=async(label,fn)=>{const stable=snapshot();await assert.rejects(fn,error=>error.status===409&&error.code==="core_api:reconciliation_required");assert.deepEqual(snapshot(),stable);console.log("VERIFIED_SETTLEMENT_READ_REJECTION:",label);};
  const faults={id:"wrong-id",salon_id:"other",status:"void",operation_id:"wrong-operation",recorded_by_uid:"other-actor",source_payroll_entry_id:"wrong-source",direction:"deduction",amount_halalas:999,settlement_method:"cash",settlement_date:"2026-09-02",reason:"Different reason",reference:"Different reference",note:"Different note"};
  for(const [field,value] of Object.entries(faults)){await reject(field,()=>readVerifiedPayrollSettlement(faultDb(row=>({...row,[field]:value})),execution,gate,"record"));}
  await reject("missing-settlement",()=>readVerifiedPayrollSettlement(faultDb(()=>null),execution,gate,"record"));
  const voidExecution={...execution,operationId:"verified-read-void"};
  const cancelled=await voidPayrollHistoricalSettlement(core,"main",id,{reason:"Verified cancellation",operationId:voidExecution.operationId},actor,options);
  const voidGate=await makeGate(voidExecution,"void");
  const afterVoid=snapshot();
  const verifiedVoid=await readVerifiedPayrollSettlement(core,voidExecution,voidGate,"void",id);
  assert.deepEqual(verifiedVoid.settlement,cancelled.settlement);
  assert.equal(verifiedVoid.replayed,true);
  assert.deepEqual(snapshot(),afterVoid);
  for(const [field,value] of Object.entries({status:"recorded",voided_by_uid:"other-actor",voided_at:null,void_reason:"Different cancellation"})){await reject(field,()=>readVerifiedPayrollSettlement(faultDb(row=>({...row,[field]:value})),voidExecution,voidGate,"void",id));}
  await reject("record-after-void",()=>readVerifiedPayrollSettlement(core,execution,gate,"record"));
  assert.deepEqual(snapshot(),afterVoid);
  assert.deepEqual(core.database.prepare("PRAGMA foreign_key_check").all(),[]);
  console.log("VERIFIED_VOID_READ_ONLY");
  console.log("VERIFIED_SETTLEMENT_READ_REJECTIONS: 19/19");
});

test("R1-B5-E1 lost settlement commit acknowledgement",async t=>{
  const {attendance,core,entry}=await lockedFixture(t,"approved");
  const {default:worker}=await import("./core/index.js");
  await d5SeedSettlementOwner(core);
  const correction=await adjust(attendance,core,{checkInTime:"08:00",operationId:"lost-settlement-correction"});
  assert.equal(correction.status,200);
  const tables=["payroll_historical_settlements","payroll_historical_settlement_operations","payroll_historical_settlement_evidence_requirements","payroll_carryover_adjustments","payroll_entries","payroll_approval_snapshots","payroll_approval_transaction_guards","core_idempotency_operations"];
  const snapshot=()=>tables.map(name=>core.database.prepare(`SELECT * FROM ${name}`).all().map(row=>{
    if(name==="core_idempotency_operations"){
      const {last_request_id,updated_at,...immutableEvidence}=row;
      return JSON.stringify(immutableEvidence);
    }
    return JSON.stringify(row);
  }).sort());
  const call=async(db,path,body)=>{const request=new Request(`http://worker.test/api/core/hr/${path}`,{method:"POST",headers:{Authorization:"Bearer test:d5-settlement-owner:owner","Content-Type":"application/json","Idempotency-Key":body.operationId},body:JSON.stringify(body)});const response=await worker.fetch(request,{FIREBASE_PROJECT_ID:"waves-hotel-dashboard",PACKAGES_AUTH_TEST_MODE:"true",SALON_ID:"main",CORE_DB:db,ATTENDANCE_DB:attendance});return {status:response.status,payload:await response.json()};};
  const ledger=operationId=>core.database.prepare("SELECT * FROM core_idempotency_operations WHERE salon_id=? AND operation_id=?").get("main",operationId);
  const pending=()=>core.database.prepare("SELECT * FROM payroll_carryover_adjustments WHERE status=?").get("pending");
  const originalSnapshots=core.database.prepare("SELECT * FROM payroll_approval_snapshots").all();
  assert.equal(pending().amount_halalas,1250);
  const loseAcknowledgement=target=>{let injected=false;return {db:{...core,async batch(statements){const result=await core.batch(statements);if(!injected&&statements.some(statement=>String(statement.__sql??"").includes(target))){injected=true;throw new Error("ISOLATED_LOST_SETTLEMENT_COMMIT_ACK");}return result;}},injected:()=>injected};};
  const recordBody={sourcePayrollEntryId:entry.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Lost record acknowledgement",operationId:"lost-ack-record"};
  const recordFault=loseAcknowledgement("INSERT INTO payroll_historical_settlements");
  const first=await call(recordFault.db,"payroll-historical-settlements",recordBody);
  assert.equal(recordFault.injected(),true);
  assert.equal(first.status,500,JSON.stringify(first.payload));
  assert.equal(first.payload.ok,false);
  assert.doesNotMatch(JSON.stringify(first.payload),/ISOLATED_LOST_SETTLEMENT_COMMIT_ACK/);
  assert.equal(ledger(recordBody.operationId).state,"completed");
  assert.equal(pending().amount_halalas,250);
  const recordedState=snapshot();
  const recordedLedgerBeforeReplay=ledger(recordBody.operationId);
  const replay=await call(core,"payroll-historical-settlements",recordBody);
  assert.equal(replay.status,200,JSON.stringify(replay.payload));
  assert.equal(replay.payload.data.replayed,true);
  assert.equal(replay.payload.data.settlement.amount_halalas,1000);
  assert.deepEqual(snapshot(),recordedState);
  const recordedLedgerAfterReplay=ledger(recordBody.operationId);
  assert.notEqual(recordedLedgerAfterReplay.last_request_id,recordedLedgerBeforeReplay.last_request_id);
  assert.ok(recordedLedgerAfterReplay.updated_at>=recordedLedgerBeforeReplay.updated_at);
  console.log("VERIFIED_LOST_RECORD_ACK_RECOVERY");
  const settlementId=replay.payload.data.settlement.id;
  const voidBody={reason:"Lost void acknowledgement",operationId:"lost-ack-void"};
  const voidPath=`payroll-historical-settlements/${encodeURIComponent(settlementId)}/void`;
  const voidFault=loseAcknowledgement("UPDATE payroll_historical_settlements");
  const cancelled=await call(voidFault.db,voidPath,voidBody);
  assert.equal(voidFault.injected(),true);
  assert.equal(cancelled.status,500,JSON.stringify(cancelled.payload));
  assert.equal(cancelled.payload.ok,false);
  assert.doesNotMatch(JSON.stringify(cancelled.payload),/ISOLATED_LOST_SETTLEMENT_COMMIT_ACK/);
  assert.equal(ledger(voidBody.operationId).state,"completed");
  assert.equal(pending().amount_halalas,1250);
  const voidedState=snapshot();
  const voidLedgerBeforeReplay=ledger(voidBody.operationId);
  const voidReplay=await call(core,voidPath,voidBody);
  assert.equal(voidReplay.status,200,JSON.stringify(voidReplay.payload));
  assert.equal(voidReplay.payload.data.replayed,true);
  assert.equal(voidReplay.payload.data.settlement.status,"void");
  assert.deepEqual(snapshot(),voidedState);
  const voidLedgerAfterReplay=ledger(voidBody.operationId);
  assert.notEqual(voidLedgerAfterReplay.last_request_id,voidLedgerBeforeReplay.last_request_id);
  assert.ok(voidLedgerAfterReplay.updated_at>=voidLedgerBeforeReplay.updated_at);
  console.log("VERIFIED_ONLY_LEDGER_TRACKING_METADATA_MAY_CHANGE");
  assert.equal(core.database.prepare("SELECT COUNT(*) AS n FROM payroll_historical_settlements").get().n,1);
  assert.equal(core.database.prepare("SELECT COUNT(*) AS n FROM payroll_historical_settlement_operations").get().n,2);
  assert.equal(core.database.prepare("SELECT COUNT(*) AS n FROM payroll_approval_transaction_guards").get().n,0);
  assert.deepEqual(core.database.prepare("SELECT * FROM payroll_approval_snapshots").all(),originalSnapshots);
  assert.deepEqual(core.database.prepare("PRAGMA foreign_key_check").all(),[]);
  console.log("VERIFIED_LOST_VOID_ACK_RECOVERY");
  console.log("VERIFIED_NO_DUPLICATE_FINANCIAL_WRITES");
  console.log("VERIFIED_LOST_COMMIT_ACK_RECOVERY: 2/2");
});

for(const kind of ["record","void"]) test(`R1-B5-E2-B pending settlement execution boundary: ${kind}`,async t=>{
  const {attendance,core,entry}=await lockedFixture(t,"approved");
  const {default:worker}=await import("./core/index.js");
  await d5SeedSettlementOwner(core);
  const correction=await adjust(attendance,core,{checkInTime:"08:00",operationId:"pending-boundary-correction"});
  assert.equal(correction.status,200);
  const call=async(db,path,body)=>{const request=new Request(`http://worker.test/api/core/hr/${path}`,{method:"POST",headers:{Authorization:"Bearer test:d5-settlement-owner:owner","Content-Type":"application/json","Idempotency-Key":body.operationId},body:JSON.stringify(body)});const response=await worker.fetch(request,{FIREBASE_PROJECT_ID:"waves-hotel-dashboard",PACKAGES_AUTH_TEST_MODE:"true",SALON_ID:"main",CORE_DB:db,ATTENDANCE_DB:attendance});return {status:response.status,payload:await response.json()};};
  const recordBody={sourcePayrollEntryId:entry.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Pending boundary verification",operationId:"pending-boundary-record"};
  let path="payroll-historical-settlements";
  let body=recordBody;
  if(kind==="void"){
    const recorded=await call(core,path,recordBody);
    assert.equal(recorded.status,200,JSON.stringify(recorded.payload));
    path=`payroll-historical-settlements/${encodeURIComponent(recorded.payload.data.settlement.id)}/void`;
    body={reason:"Pending void verification",operationId:"pending-boundary-void"};
  }
  const tables=["payroll_historical_settlements","payroll_historical_settlement_operations","payroll_historical_settlement_evidence_requirements","payroll_historical_settlement_legacy_baseline","payroll_carryover_adjustments","payroll_entries","payroll_approval_snapshots","payroll_approval_transaction_guards"];
  const snapshot=()=>tables.map(name=>core.database.prepare(`SELECT * FROM ${name}`).all().map(row=>JSON.stringify(row)).sort());
  const ledger=()=>core.database.prepare("SELECT * FROM core_idempotency_operations WHERE salon_id=? AND operation_id=?").get("main",body.operationId);
  const stableLedger=row=>{const {last_request_id,updated_at,...evidence}=row;return evidence;};
  const before=snapshot();
  let injected=0;
  const target=kind==="record"?"INSERT INTO payroll_historical_settlements":"UPDATE payroll_historical_settlements";
  const faultDb={...core,async batch(statements){if(statements.some(statement=>String(statement.__sql??"").includes(target))){injected++;throw new Error("ISOLATED_PENDING_BEFORE_COMMIT");}return core.batch(statements);}};
  const failed=await call(faultDb,path,body);
  assert.equal(injected,1);
  assert.equal(failed.status,500,JSON.stringify(failed.payload));
  assert.equal(failed.payload.ok,false);
  assert.doesNotMatch(JSON.stringify(failed.payload),/ISOLATED_PENDING_BEFORE_COMMIT/);
  assert.deepEqual(snapshot(),before);
  assert.equal(ledger().state,"pending");
  assert.equal(ledger().response_body,null);
  assert.equal(ledger().completed_at,null);
  assert.ok(ledger().execution_token);
  const originalLedger=stableLedger(ledger());
  const repeated=await call(core,path,body);
  assert.equal(repeated.status,409,JSON.stringify(repeated.payload));
  assert.equal(repeated.payload.error,"core_api:idempotency_in_progress");
  assert.deepEqual(snapshot(),before);
  assert.deepEqual(stableLedger(ledger()),originalLedger);
  const changed=await call(core,path,{...body,reason:"Changed financial identity"});
  assert.equal(changed.status,409,JSON.stringify(changed.payload));
  assert.equal(changed.payload.error,"core_api:idempotency_key_reused");
  assert.deepEqual(snapshot(),before);
  assert.deepEqual(stableLedger(ledger()),originalLedger);
  core.database.prepare("UPDATE core_idempotency_operations SET created_at=?,updated_at=? WHERE salon_id=? AND operation_id=?").run("2020-01-01T00:00:00Z","2020-01-01T00:00:00Z","main",body.operationId);
  const oldLedger=stableLedger(ledger());
  const aged=await call(core,path,body);
  assert.equal(aged.status,409,JSON.stringify(aged.payload));
  assert.equal(aged.payload.error,"core_api:idempotency_in_progress");
  assert.deepEqual(stableLedger(ledger()),oldLedger);
  assert.deepEqual(snapshot(),before);
  assert.deepEqual(core.database.prepare("PRAGMA foreign_key_check").all(),[]);
  console.log("VERIFIED_PENDING_PRECOMMIT_FAILURE:",kind);
  console.log("VERIFIED_PENDING_REPLAY_BLOCKED:",kind);
  console.log("VERIFIED_PENDING_DIVERGENT_PAYLOAD_BLOCKED:",kind);
  console.log("VERIFIED_AGED_PENDING_NO_TAKEOVER:",kind);
  console.log("VERIFIED_PENDING_FINANCIAL_STATE_PRESERVED:",kind);
});

test("R1-B5-E2-C5-B4 completed settlement ledger protection",async t=>{
  const {attendance,core,entry}=await lockedFixture(t,"approved");
  const {default:worker}=await import("./core/index.js");
  await d5SeedSettlementOwner(core);
  const correction=await adjust(attendance,core,{checkInTime:"08:00",operationId:"ledger-protection-correction"});
  assert.equal(correction.status,200);
  const call=async(path,body)=>{const request=new Request(`http://worker.test/api/core/hr/${path}`,{method:"POST",headers:{Authorization:"Bearer test:d5-settlement-owner:owner","Content-Type":"application/json","Idempotency-Key":body.operationId},body:JSON.stringify(body)});const response=await worker.fetch(request,{FIREBASE_PROJECT_ID:"waves-hotel-dashboard",PACKAGES_AUTH_TEST_MODE:"true",SALON_ID:"main",CORE_DB:core,ATTENDANCE_DB:attendance});return {status:response.status,payload:await response.json()};};
  const recordPath="payroll-historical-settlements";
  const recordBody={sourcePayrollEntryId:entry.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Completed ledger protection",operationId:"protected-ledger-record"};
  const recorded=await call(recordPath,recordBody);
  assert.equal(recorded.status,200,JSON.stringify(recorded.payload));
  const settlementId=recorded.payload.data.settlement.id;
  const tables=["payroll_historical_settlements","payroll_historical_settlement_operations","payroll_historical_settlement_evidence_requirements","payroll_historical_settlement_legacy_baseline","payroll_carryover_adjustments","payroll_entries","payroll_approval_snapshots","payroll_approval_transaction_guards","core_idempotency_operations"];
  const snapshot=()=>tables.map(name=>core.database.prepare(`SELECT * FROM ${name}`).all().map(row=>JSON.stringify(row)).sort());
  const db=core.database;
  let rejected=0;
  const protect=async(path,body)=>{
    const key=body.operationId;
    const row=()=>db.prepare("SELECT rowid AS physical_rowid,* FROM core_idempotency_operations WHERE salon_id=? AND operation_id=?").get("main",key);
    assert.equal(row().state,"completed");
    const before=snapshot();
    const updates={salon_id:"different-tenant",operation_id:"different-key",request_fingerprint:"0".repeat(64),execution_token:"different-owner",state:"pending",response_status:201,response_body:"{}",first_request_id:"different-request",created_at:"2020-01-01",completed_at:"2020-01-01",rowid:999999,_rowid_:999998,oid:999997};
    for(const recursive of [0,1]){
      db.exec(`PRAGMA recursive_triggers=${recursive}`);
      for(const [column,value] of Object.entries(updates)){
        assert.throws(()=>db.prepare(`UPDATE core_idempotency_operations SET ${column}=? WHERE salon_id=? AND operation_id=?`).run(value,"main",key),/payroll_settlement_operation_immutable|core_idempotency:execution_owner_immutable/);
        assert.deepEqual(snapshot(),before);
        rejected++;
      }
      assert.throws(()=>db.prepare("DELETE FROM core_idempotency_operations WHERE salon_id=? AND operation_id=?").run("main",key),/payroll_settlement_operation_immutable/);
      assert.deepEqual(snapshot(),before); rejected++;
      const current=row();
      const insert="INSERT OR REPLACE INTO core_idempotency_operations (salon_id,operation_id,request_fingerprint,state,first_request_id,last_request_id,created_at,updated_at,execution_token) VALUES (?,?,?,?,?,?,?,?,?)";
      const values=["main",key,current.request_fingerprint,"pending","replacement","replacement",current.created_at,current.updated_at,"replacement-token"];
      assert.throws(()=>db.prepare(insert).run(...values),/payroll_settlement_operation_immutable/);
      assert.deepEqual(snapshot(),before); rejected++;
      const rowidInsert="INSERT OR REPLACE INTO core_idempotency_operations (rowid,salon_id,operation_id,request_fingerprint,state,first_request_id,last_request_id,created_at,updated_at,execution_token) VALUES (?,?,?,?,?,?,?,?,?,?)";
      assert.throws(()=>db.prepare(rowidInsert).run(current.physical_rowid,"main","replacement-key",...values.slice(2)),/payroll_settlement_operation_immutable/);
      assert.deepEqual(snapshot(),before); rejected++;
      console.log("VERIFIED_COMPLETED_LEDGER_PROTECTION:",key,recursive);
    }
    const stable=({last_request_id,updated_at,...evidence})=>evidence;
    const original=stable(row());
    const replay=await call(path,body);
    assert.equal(replay.status,200,JSON.stringify(replay.payload));
    assert.equal(replay.payload.data.replayed,true);
    assert.deepEqual(stable(row()),original);
    assert.deepEqual(snapshot().slice(0,-1),before.slice(0,-1));
    console.log("VERIFIED_PROTECTED_LEDGER_REPLAY:",key);
  };
  await protect(recordPath,recordBody);
  const voidPath=`payroll-historical-settlements/${encodeURIComponent(settlementId)}/void`;
  const voidBody={reason:"Completed void ledger protection",operationId:"protected-ledger-void"};
  const cancelled=await call(voidPath,voidBody);
  assert.equal(cancelled.status,200,JSON.stringify(cancelled.payload));
  await protect(voidPath,voidBody);
  assert.equal(rejected,64);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM payroll_historical_settlements").get().n,1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM payroll_historical_settlement_operations").get().n,2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM payroll_approval_transaction_guards").get().n,0);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[]);
  console.log("VERIFIED_COMPLETED_LEDGER_REJECTIONS:",rejected);
  console.log("VERIFIED_COMPLETED_LEDGER_FINANCIAL_INTEGRITY");
});

for(const kind of ["record","void"]) test(`R1-B5-E2-C6-B4-B runtime write boundary: ${kind}`,async t=>{
  const {attendance,core,entry}=await lockedFixture(t,"approved");
  const {default:worker}=await import("./core/index.js");
  await d5SeedSettlementOwner(core);
  const correction=await adjust(attendance,core,{checkInTime:"08:00",operationId:"runtime-boundary-correction"});
  assert.equal(correction.status,200);
  const call=async(c,a,path,body)=>{const request=new Request(`http://worker.test/api/core/hr/${path}`,{method:"POST",headers:{Authorization:"Bearer test:d5-settlement-owner:owner","Content-Type":"application/json","Idempotency-Key":body.operationId},body:JSON.stringify(body)});const response=await worker.fetch(request,{FIREBASE_PROJECT_ID:"waves-hotel-dashboard",PACKAGES_AUTH_TEST_MODE:"true",SALON_ID:"main",CORE_DB:c,ATTENDANCE_DB:a});return {status:response.status,payload:await response.json()};};
  let path="payroll-historical-settlements";
  let body={sourcePayrollEntryId:entry.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Runtime write boundary",operationId:"runtime-boundary-record"};
  if(kind==="void"){
    const recorded=await call(core,attendance,path,body);
    assert.equal(recorded.status,200,JSON.stringify(recorded.payload));
    path=`payroll-historical-settlements/${encodeURIComponent(recorded.payload.data.settlement.id)}/void`;
    body={reason:"Runtime void boundary",operationId:"runtime-boundary-void"};
  }
  const events=[];
  const violations=[];
  const deny=(domain,method,sql)=>{violations.push({domain,method,sql});throw new Error("ISOLATED_UNAUTHORIZED_DATABASE_WRITE");};
  const target=kind==="record"?"INSERT INTO payroll_historical_settlements":"UPDATE payroll_historical_settlements";
  const wrap=(db,domain)=>{
    const prepare=(sql,params=[])=>{
      const statement=db.prepare(sql).bind(...params);
      const text=String(sql).trim();
      const readOnly=/^SELECT\b/i.test(text);
      return {...statement,bind:(...args)=>prepare(sql,args),async first(){if(!readOnly)deny(domain,"first",text);events.push({domain,method:"first"});return statement.first();},async all(){if(!readOnly)deny(domain,"all",text);events.push({domain,method:"all"});return statement.all();},async run(){
        const ledgerInsert=/^INSERT OR IGNORE INTO core_idempotency_operations\b/i.test(text)&&text.includes("WHERE NOT EXISTS")&&params[0]==="main"&&params[1]===body.operationId;
        if(domain!=="core"||!ledgerInsert)deny(domain,"run",text);
        events.push({domain,method:"ledger_insert"});return statement.run();
      }};
    };
    return {...db,prepare,async batch(statements){
      const sql=statements.map(statement=>String(statement.__sql??""));
      if(domain!=="core"||!sql.some(text=>text.includes(target)))deny(domain,"batch",sql.join(" | "));
      if(!sql.some(text=>text.includes("INSERT INTO payroll_historical_settlement_operations")))deny(domain,"missing_proof",sql.join(" | "));
      if(!sql.some(text=>text.includes("UPDATE core_idempotency_operations")))deny(domain,"missing_completion",sql.join(" | "));
      events.push({domain,method:"financial_batch"});
      return db.batch(statements);
    }};
  };
  const response=await call(wrap(core,"core"),wrap(attendance,"attendance"),path,body);
  assert.deepEqual(violations,[]);
  assert.equal(response.status,200,JSON.stringify(response.payload));
  assert.equal(events.filter(event=>event.method==="ledger_insert").length,1);
  assert.equal(events.filter(event=>event.method==="financial_batch").length,1);
  assert.ok(events.findIndex(event=>event.method==="ledger_insert")<events.findIndex(event=>event.method==="financial_batch"));
  assert.ok(events.some(event=>event.domain==="attendance"&&event.method==="all"));
  const ledger=core.database.prepare("SELECT state FROM core_idempotency_operations WHERE salon_id=? AND operation_id=?").get("main",body.operationId);
  assert.equal(ledger.state,"completed");
  assert.deepEqual(core.database.prepare("PRAGMA foreign_key_check").all(),[]);
  console.log("VERIFIED_RUNTIME_WRITE_BOUNDARY:",kind);
  console.log("VERIFIED_SINGLE_FINANCIAL_BATCH:",kind);
  console.log("VERIFIED_ZERO_EXTERNAL_ATTENDANCE_WRITES:",kind);
});

for(const kind of ["record","void"]) test(`R1-B5-E2-C6-B4-C missing approval snapshot: ${kind}`,async t=>{
  const {attendance,core,entry}=await lockedFixture(t,"approved");
  const {default:worker}=await import("./core/index.js");
  await d5SeedSettlementOwner(core);
  const correction=await adjust(attendance,core,{checkInTime:"08:00",operationId:"missing-snapshot-correction"});
  assert.equal(correction.status,200);
  const call=async(db,path,body)=>{const request=new Request(`http://worker.test/api/core/hr/${path}`,{method:"POST",headers:{Authorization:"Bearer test:d5-settlement-owner:owner","Content-Type":"application/json","Idempotency-Key":body.operationId},body:JSON.stringify(body)});const response=await worker.fetch(request,{FIREBASE_PROJECT_ID:"waves-hotel-dashboard",PACKAGES_AUTH_TEST_MODE:"true",SALON_ID:"main",CORE_DB:db,ATTENDANCE_DB:attendance});return {status:response.status,payload:await response.json()};};
  let path="payroll-historical-settlements";
  let body={sourcePayrollEntryId:entry.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Missing snapshot verification",operationId:"missing-snapshot-record"};
  if(kind==="void"){
    const recorded=await call(core,path,body);
    assert.equal(recorded.status,200,JSON.stringify(recorded.payload));
    path=`payroll-historical-settlements/${encodeURIComponent(recorded.payload.data.settlement.id)}/void`;
    body={reason:"Missing snapshot void verification",operationId:"missing-snapshot-void"};
  }
  const tables=["payroll_historical_settlements","payroll_historical_settlement_operations","payroll_historical_settlement_evidence_requirements","payroll_historical_settlement_legacy_baseline","payroll_carryover_adjustments","payroll_entries","payroll_approval_snapshots","payroll_approval_transaction_guards"];
  const snapshot=()=>tables.map(name=>core.database.prepare(`SELECT * FROM ${name}`).all().map(row=>JSON.stringify(row)).sort());
  const before=snapshot();
  let missingReads=0;
  let batches=0;
  const writes=[];
  const faultDb={...core,prepare(sql){
    const statement=core.prepare(sql);
    return {...statement,bind(...params){
      const bound=statement.bind(...params);
      return {...bound,async first(){
        if(/FROM\s+payroll_approval_snapshots\b/i.test(sql)&&/ORDER BY approval_version DESC/i.test(sql)){missingReads++;return null;}
        return bound.first();
      },async run(){
        writes.push(String(sql));
        return bound.run();
      }};
    }};
  },async batch(statements){batches++;return core.batch(statements);}};
  const result=await call(faultDb,path,body);
  assert.ok(missingReads>0);
  assert.equal(result.status,409,JSON.stringify(result.payload));
  assert.equal(result.payload.error,"core_payroll:historical_calculation_version_review_required");
  assert.equal(result.payload.ok,false);
  assert.equal(batches,0);
  assert.equal(writes.length,1);
  assert.match(writes[0],/^INSERT OR IGNORE INTO core_idempotency_operations\b/);
  assert.deepEqual(snapshot(),before);
  const ledger=core.database.prepare("SELECT state,response_body,completed_at FROM core_idempotency_operations WHERE salon_id=? AND operation_id=?").get("main",body.operationId);
  assert.equal(ledger.state,"pending");
  assert.equal(ledger.response_body,null);
  assert.equal(ledger.completed_at,null);
  assert.deepEqual(core.database.prepare("PRAGMA foreign_key_check").all(),[]);
  console.log("VERIFIED_MISSING_APPROVAL_SNAPSHOT_REJECTED:",kind);
  console.log("VERIFIED_NO_GENERATED_APPROVAL_SNAPSHOT:",kind);
  console.log("VERIFIED_NO_FINANCIAL_BATCH_ON_MISSING_SNAPSHOT:",kind);
});

for(const kind of ["record","void"]) test(`R1-B5-E2-C6-B4-D post commit conflict: ${kind}`,async t=>{
  const {attendance,core,entry}=await lockedFixture(t,"approved");
  const {default:worker}=await import("./core/index.js");
  await d5SeedSettlementOwner(core);
  const correction=await adjust(attendance,core,{checkInTime:"08:00",operationId:"post-commit-conflict-correction"});
  assert.equal(correction.status,200);
  const call=async(db,path,body)=>{const request=new Request(`http://worker.test/api/core/hr/${path}`,{method:"POST",headers:{Authorization:"Bearer test:d5-settlement-owner:owner","Content-Type":"application/json","Idempotency-Key":body.operationId},body:JSON.stringify(body)});const response=await worker.fetch(request,{FIREBASE_PROJECT_ID:"waves-hotel-dashboard",PACKAGES_AUTH_TEST_MODE:"true",SALON_ID:"main",CORE_DB:db,ATTENDANCE_DB:attendance});return {status:response.status,payload:await response.json()};};
  let path="payroll-historical-settlements";
  let body={sourcePayrollEntryId:entry.id,direction:"addition",amountHalalas:1000,settlementMethod:"bank_transfer",settlementDate:"2026-09-01",reason:"Post commit conflict verification",operationId:"post-commit-conflict-record"};
  if(kind==="void"){
    const recorded=await call(core,path,body);
    assert.equal(recorded.status,200,JSON.stringify(recorded.payload));
    path=`payroll-historical-settlements/${encodeURIComponent(recorded.payload.data.settlement.id)}/void`;
    body={reason:"Post commit void conflict",operationId:"post-commit-conflict-void"};
  }
  const tables=["payroll_historical_settlements","payroll_historical_settlement_operations","payroll_historical_settlement_evidence_requirements","payroll_historical_settlement_legacy_baseline","payroll_carryover_adjustments","payroll_entries","payroll_approval_snapshots","payroll_approval_transaction_guards"];
  const snapshot=()=>tables.map(name=>core.database.prepare(`SELECT * FROM ${name}`).all().map(row=>JSON.stringify(row)).sort());
  const target=kind==="record"?"INSERT INTO payroll_historical_settlements":"UPDATE payroll_historical_settlements";
  let committed=false;
  let batches=0;
  let injected=0;
  let committedSnapshot=null;
  const faultDb={...core,prepare(sql){
    const statement=core.prepare(sql);
    return {...statement,bind(...params){const bound=statement.bind(...params);return {...bound,async first(){
      const row=await bound.first();
      if(committed&&row&&/FROM\s+payroll_carryover_adjustments\b/i.test(sql)&&/target_payroll_month\s*=\s*\?/i.test(sql)&&/LIMIT\s+1/i.test(sql)){injected++;return {...row,amount_halalas:Number(row.amount_halalas)+1};}
      return row;
    }};}};
  },async batch(statements){
    batches++;
    const result=await core.batch(statements);
    if(statements.some(statement=>String(statement.__sql??"").includes(target))){committed=true;committedSnapshot=snapshot();}
    return result;
  }};
  const failed=await call(faultDb,path,body);
  assert.equal(committed,true);
  assert.equal(injected,1);
  assert.equal(batches,1);
  assert.equal(failed.status,409,JSON.stringify(failed.payload));
  assert.equal(failed.payload.error,"core_api:reconciliation_required");
  assert.deepEqual(snapshot(),committedSnapshot);
  const ledger=()=>core.database.prepare("SELECT * FROM core_idempotency_operations WHERE salon_id=? AND operation_id=?").get("main",body.operationId);
  assert.equal(ledger().state,"completed");
  assert.equal(ledger().response_status,200);
  assert.ok(ledger().response_body);
  const stable=({last_request_id,updated_at,...evidence})=>evidence;
  const receipt=stable(ledger());
  const replay=await call(core,path,body);
  assert.equal(replay.status,200,JSON.stringify(replay.payload));
  assert.equal(replay.payload.data.replayed,true);
  assert.deepEqual(stable(ledger()),receipt);
  assert.deepEqual(snapshot(),committedSnapshot);
  assert.deepEqual(core.database.prepare("PRAGMA foreign_key_check").all(),[]);
  console.log("VERIFIED_POST_COMMIT_CONFLICT:",kind);
  console.log("VERIFIED_NO_SECOND_FINANCIAL_BATCH:",kind);
  console.log("VERIFIED_COMMITTED_RECEIPT_PRESERVED:",kind);
});


// V7.2-C: exercise the internal direct-payment path against migrated SQLite.
for (const scenario of ['clean', 'stale', 'wrong-amount', 'rollback', 'advance', 'advance-race', 'obligation']) {
  test(`V7.2-C direct payment: ${scenario}`, async t => {
    const { recordDirectPayrollPayment } = await import('./core/repositories/payroll.js');
    const { attendance, core } = await fixture(t);
    const options = { externalAttendanceDb: attendance };
    assert.equal((await adjust(attendance, core, {checkInTime:'08:00',checkOutTime:'16:00',operationId:'direct-seed'})).status, 200);
    const stamp = '2026-08-01T00:00:00.000Z';
    const advance = scenario.startsWith('advance');
    if (advance) {
      await core.prepare(`INSERT INTO salary_advances
        (id,salon_id,request_id,employee_id,employee_uid,requested_halalas,approved_halalas,repayment_method,installment_count,first_deduction_month,remaining_halalas,paid_halalas,payment_status,financial_reference,approved_by_uid,approved_at,paid_at,created_at,updated_at)
        VALUES ('direct-adv','main','direct-req','test-employee','test-uid',1000,1000,'single',1,'2026-08',1000,0,'paid','DIRECT-TEST','test-admin',?,?,?,?)`).bind(stamp,stamp,stamp,stamp).run();
      await core.prepare(`INSERT INTO salary_advance_installments
        (id,salon_id,advance_id,installment_number,payroll_month,amount_halalas,status,created_at,updated_at)
        VALUES ('direct-inst','main','direct-adv',1,'2026-08',1000,'scheduled',?,?)`).bind(stamp,stamp).run();
    }
    if (scenario === 'obligation') {
      await core.prepare(`INSERT INTO employee_payroll_obligations
        (id,salon_id,employee_id,obligation_kind,source_type,source_ref,original_payroll_month,original_amount_halalas,remaining_amount_halalas,status,reason,created_by_uid,created_by_email,created_at,updated_at,labor_deduction_class,written_consent_reference,compliance_classification_reason,compliance_classified_by_uid,compliance_classified_by_email,compliance_classified_at)
        VALUES ('direct-obl','main','test-employee','private','manual','direct-source','2026-07',1000,1000,'scheduled','test','test-admin','admin@example.invalid',?,?,'other_with_written_consent','TEST-CONSENT-001','Isolated fixture consent','test-admin','admin@example.invalid',?)`).bind(stamp,stamp,stamp).run();
      await core.prepare(`INSERT INTO employee_payroll_obligation_installments
        (id,salon_id,obligation_id,sequence_no,target_payroll_month,amount_halalas,status,decision_reason,created_by_uid,created_by_email,created_at,updated_at)
        VALUES ('direct-obl-inst','main','direct-obl',1,'2026-08',1000,'scheduled','test','test-admin','admin@example.invalid',?,?)`).bind(stamp,stamp).run();
    }
    const draft = await upsertPayrollEntry(core,'main',{id:'direct-payroll',employeeId:'test-employee',payrollMonth:'2026-08',skipTargetBonus:true},actor,options);
    const read = () => core.prepare('SELECT * FROM payroll_entries WHERE id=?').bind(draft.id).first();
    const snapshots = async () => (await core.prepare('SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=?').bind(draft.id).all()).results;
    const data = {expectedUpdatedAt:draft.updated_at,paidNetHalalas:draft.net_salary_halalas,reason:'Isolated direct payment evidence'};
    if (scenario === 'stale') data.expectedUpdatedAt = '2000-01-01';
    if (scenario === 'wrong-amount') data.paidNetHalalas += 1;
    let injected = false;
    const wrapped = {...core,prepare:core.prepare.bind(core),async batch(statements) {
      if (!injected && statements.some(s => String(s.__sql ?? s.sql ?? '').includes('payroll_approval_transaction_guards'))) {
        injected = true;
        if (scenario === 'rollback') return core.batch([...statements,core.prepare('INSERT INTO nonexistent_direct_test_table VALUES (1)')]);
        if (scenario === 'advance-race') await core.prepare("UPDATE salary_advance_installments SET amount_halalas=2000 WHERE id='direct-inst'").run();
      }
      return core.batch(statements);
    }};
    const pay = () => recordDirectPayrollPayment(wrapped,'main',draft.id,data,actor,options);
    if (['stale','wrong-amount','rollback','advance-race'].includes(scenario)) {
      await assert.rejects(pay, scenario === 'stale' || scenario === 'wrong-amount' ? /direct_payment_review_stale/ : undefined);
      assert.equal((await read()).status,'draft');
      assert.equal((await snapshots()).length,0);
      if (['rollback','advance-race'].includes(scenario)) assert.equal(injected,true);
      if (advance) assert.equal((await core.prepare("SELECT remaining_halalas FROM salary_advances WHERE id='direct-adv'").first()).remaining_halalas,1000);
    } else {
      await pay();
      const paid = await read();
      assert.equal(paid.status,'paid');
      assert.equal(paid.approved_at,paid.paid_at);
      assert.equal((await snapshots()).length,1);
      const evidence = JSON.parse(paid.audit_log_json).findLast(e => e.action === 'paid');
      assert.equal(evidence.actualPaymentHalalas,data.paidNetHalalas);
      assert.equal(evidence.paymentEvidence,data.reason);
      if (advance) {
        assert.equal((await core.prepare("SELECT remaining_halalas FROM salary_advances WHERE id='direct-adv'").first()).remaining_halalas,0);
        assert.equal((await core.prepare("SELECT status FROM salary_advance_installments WHERE id='direct-inst'").first()).status,'deducted');
      }
      if (scenario === 'obligation') {
        assert.equal((await core.prepare("SELECT remaining_amount_halalas FROM employee_payroll_obligations WHERE id='direct-obl'").first()).remaining_amount_halalas,0);
        assert.equal((await core.prepare("SELECT status FROM employee_payroll_obligation_installments WHERE id='direct-obl-inst'").first()).status,'applied');
      }
      await assert.rejects(pay,/direct_payment_review_stale/);
      assert.deepEqual(await read(),paid);
      assert.equal((await snapshots()).length,1);
    }
    assert.equal((await core.prepare('SELECT COUNT(*) AS n FROM payroll_approval_transaction_guards').first()).n,0);
  });
}

// R121.4: standard payment must roll back all financial writes.
for (const scenario of ['clean', 'rollback', 'advance', 'advance-race', 'obligation']) {
  test(`R121.4 standard payment: ${scenario}`, async t => {
    const { attendance, core } = await fixture(t);
    const options = { externalAttendanceDb: attendance };
    assert.equal((await adjust(attendance, core, {checkInTime:'08:00',checkOutTime:'16:00',operationId:'direct-seed'})).status, 200);
    const stamp = '2026-08-01T00:00:00.000Z';
    const advance = scenario.startsWith('advance');
    if (advance) {
      await core.prepare(`INSERT INTO salary_advances
        (id,salon_id,request_id,employee_id,employee_uid,requested_halalas,approved_halalas,repayment_method,installment_count,first_deduction_month,remaining_halalas,paid_halalas,payment_status,financial_reference,approved_by_uid,approved_at,paid_at,created_at,updated_at)
        VALUES ('direct-adv','main','direct-req','test-employee','test-uid',1000,1000,'single',1,'2026-08',1000,0,'paid','DIRECT-TEST','test-admin',?,?,?,?)`).bind(stamp,stamp,stamp,stamp).run();
      await core.prepare(`INSERT INTO salary_advance_installments
        (id,salon_id,advance_id,installment_number,payroll_month,amount_halalas,status,created_at,updated_at)
        VALUES ('direct-inst','main','direct-adv',1,'2026-08',1000,'scheduled',?,?)`).bind(stamp,stamp).run();
    }
    if (scenario === 'obligation') {
      await core.prepare(`INSERT INTO employee_payroll_obligations
        (id,salon_id,employee_id,obligation_kind,source_type,source_ref,original_payroll_month,original_amount_halalas,remaining_amount_halalas,status,reason,created_by_uid,created_by_email,created_at,updated_at,labor_deduction_class,written_consent_reference,compliance_classification_reason,compliance_classified_by_uid,compliance_classified_by_email,compliance_classified_at)
        VALUES ('direct-obl','main','test-employee','private','manual','direct-source','2026-07',1000,1000,'scheduled','test','test-admin','admin@example.invalid',?,?,'other_with_written_consent','TEST-CONSENT-001','Isolated fixture consent','test-admin','admin@example.invalid',?)`).bind(stamp,stamp,stamp).run();
      await core.prepare(`INSERT INTO employee_payroll_obligation_installments
        (id,salon_id,obligation_id,sequence_no,target_payroll_month,amount_halalas,status,decision_reason,created_by_uid,created_by_email,created_at,updated_at)
        VALUES ('direct-obl-inst','main','direct-obl',1,'2026-08',1000,'scheduled','test','test-admin','admin@example.invalid',?,?)`).bind(stamp,stamp).run();
    }
    const draft = await upsertPayrollEntry(core,'main',{id:'direct-payroll',employeeId:'test-employee',payrollMonth:'2026-08',skipTargetBonus:true},actor,options);
    await approvePayrollEntry(core,'main',draft.id,actor,options);
    const read = () => core.prepare('SELECT * FROM payroll_entries WHERE id=?').bind(draft.id).first();
    const snapshots = async () => (await core.prepare('SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=?').bind(draft.id).all()).results;
    const approved = await read();
    const originalSnapshots = await snapshots();
    assert.equal(approved.status,'approved');
    assert.ok(Number.isFinite(Date.parse(approved.approved_at)));
    assert.equal(originalSnapshots.length,1);
    let injected = false;
    const wrapped = {...core,prepare:core.prepare.bind(core),async batch(statements) {
      if (!injected && statements.some(s => String(s.__sql ?? s.sql ?? '').includes('payroll_approval_transaction_guards'))) {
        injected = true;
        if (scenario === 'rollback') return core.batch([...statements,core.prepare('INSERT INTO nonexistent_direct_test_table VALUES (1)')]);
        if (scenario === 'advance-race') await core.prepare("UPDATE salary_advance_installments SET amount_halalas=2000 WHERE id='direct-inst'").run();
      }
      return core.batch(statements);
    }};
    const pay = () => markPayrollEntryPaid(wrapped,'main',draft.id,actor);
    if (['rollback','advance-race'].includes(scenario)) {
      await assert.rejects(pay);
      assert.deepEqual(await read(),approved);
      assert.deepEqual(await snapshots(),originalSnapshots);
      if (['rollback','advance-race'].includes(scenario)) assert.equal(injected,true);
      if (advance) assert.equal((await core.prepare("SELECT remaining_halalas FROM salary_advances WHERE id='direct-adv'").first()).remaining_halalas,1000);
    } else {
      await pay();
      const paid = await read();
      assert.equal(paid.status,'paid');
      assert.equal(paid.approved_at,approved.approved_at);
      assert.equal(paid.approved_by_uid,approved.approved_by_uid);
      assert.equal(paid.net_salary_halalas,approved.net_salary_halalas);
      assert.ok(Number.isFinite(Date.parse(paid.paid_at)));
      assert.ok(Date.parse(paid.paid_at) >= Date.parse(approved.approved_at));
      assert.deepEqual(await snapshots(),originalSnapshots);
      const evidence = JSON.parse(paid.audit_log_json).findLast(e => e.action === 'paid');
      assert.ok(evidence);
      assert.equal(evidence.byUid,actor.uid);
      const beforeAudit = JSON.parse(approved.audit_log_json);
      const afterAudit = JSON.parse(paid.audit_log_json);
      assert.deepEqual(afterAudit.slice(0,-1),beforeAudit);
      assert.equal(afterAudit.at(-1).action,'paid');
      assert.ok(Date.parse(evidence.at) >= Date.parse(paid.paid_at));
      if (advance) {
        assert.equal((await core.prepare("SELECT remaining_halalas FROM salary_advances WHERE id='direct-adv'").first()).remaining_halalas,0);
        assert.equal((await core.prepare("SELECT status FROM salary_advance_installments WHERE id='direct-inst'").first()).status,'deducted');
      }
      if (scenario === 'obligation') {
        assert.equal((await core.prepare("SELECT remaining_amount_halalas FROM employee_payroll_obligations WHERE id='direct-obl'").first()).remaining_amount_halalas,0);
        assert.equal((await core.prepare("SELECT status FROM employee_payroll_obligation_installments WHERE id='direct-obl-inst'").first()).status,'applied');
      }
      await pay();
      assert.deepEqual(await read(),paid);
      assert.deepEqual(await snapshots(),originalSnapshots);
    }
    assert.equal((await core.prepare('SELECT COUNT(*) AS n FROM payroll_approval_transaction_guards').first()).n,0);
  });
}

// R121.4: standard payment must roll back all financial writes.
for (const scenario of ['clean', 'advance', 'obligation', 'advance-race', 'obligation-race', 'rollback']) {
  test(`R121.5 atomic reversal: ${scenario}`, async t => {
    const { attendance, core } = await fixture(t);
    const options = { externalAttendanceDb: attendance };
    assert.equal((await adjust(attendance, core, {checkInTime:'08:00',checkOutTime:'16:00',operationId:'direct-seed'})).status, 200);
    const stamp = '2026-08-01T00:00:00.000Z';
    const advance = scenario.startsWith('advance');
    if (advance) {
      await core.prepare(`INSERT INTO salary_advances
        (id,salon_id,request_id,employee_id,employee_uid,requested_halalas,approved_halalas,repayment_method,installment_count,first_deduction_month,remaining_halalas,paid_halalas,payment_status,financial_reference,approved_by_uid,approved_at,paid_at,created_at,updated_at)
        VALUES ('direct-adv','main','direct-req','test-employee','test-uid',1000,1000,'single',1,'2026-08',1000,0,'paid','DIRECT-TEST','test-admin',?,?,?,?)`).bind(stamp,stamp,stamp,stamp).run();
      await core.prepare(`INSERT INTO salary_advance_installments
        (id,salon_id,advance_id,installment_number,payroll_month,amount_halalas,status,created_at,updated_at)
        VALUES ('direct-inst','main','direct-adv',1,'2026-08',1000,'scheduled',?,?)`).bind(stamp,stamp).run();
    }
    if (scenario.startsWith('obligation')) {
      await core.prepare(`INSERT INTO employee_payroll_obligations
        (id,salon_id,employee_id,obligation_kind,source_type,source_ref,original_payroll_month,original_amount_halalas,remaining_amount_halalas,status,reason,created_by_uid,created_by_email,created_at,updated_at,labor_deduction_class,written_consent_reference,compliance_classification_reason,compliance_classified_by_uid,compliance_classified_by_email,compliance_classified_at)
        VALUES ('direct-obl','main','test-employee','private','manual','direct-source','2026-07',1000,1000,'scheduled','test','test-admin','admin@example.invalid',?,?,'other_with_written_consent','TEST-CONSENT-001','Isolated fixture consent','test-admin','admin@example.invalid',?)`).bind(stamp,stamp,stamp).run();
      await core.prepare(`INSERT INTO employee_payroll_obligation_installments
        (id,salon_id,obligation_id,sequence_no,target_payroll_month,amount_halalas,status,decision_reason,created_by_uid,created_by_email,created_at,updated_at)
        VALUES ('direct-obl-inst','main','direct-obl',1,'2026-08',1000,'scheduled','test','test-admin','admin@example.invalid',?,?)`).bind(stamp,stamp).run();
    }
    const draft = await upsertPayrollEntry(core,'main',{id:'direct-payroll',employeeId:'test-employee',payrollMonth:'2026-08',skipTargetBonus:true},actor,options);
    await approvePayrollEntry(core,'main',draft.id,actor,options);
    const read = () => core.prepare('SELECT * FROM payroll_entries WHERE id=?').bind(draft.id).first();
    const snapshots = async () => (await core.prepare('SELECT * FROM payroll_approval_snapshots WHERE payroll_entry_id=?').bind(draft.id).all()).results;
    const approved = await read();
    const originalSnapshots = await snapshots();
    assert.equal(approved.status,'approved');
    assert.ok(Number.isFinite(Date.parse(approved.approved_at)));
    assert.equal(originalSnapshots.length,1);
    await markPayrollEntryPaid(core,'main',draft.id,actor);
    const paid = await read();
    const { reversePayrollEntryPayment } = await import('./core/repositories/payroll.js');
    let injected = false;
    const wrapped = {...core,prepare:core.prepare.bind(core),async batch(statements) {
      if (!injected) {
        injected = true;
        if (scenario === 'rollback') return core.batch([...statements,core.prepare('INSERT INTO nonexistent_reversal_test_table VALUES (1)')]);
        if (scenario === 'advance-race') await core.prepare("UPDATE salary_advance_installments SET amount_halalas=2000 WHERE id='direct-inst'").run();
        if (scenario === 'obligation-race') await core.prepare("UPDATE employee_payroll_obligation_installments SET amount_halalas=2000 WHERE id='direct-obl-inst'").run();
      }
      return core.batch(statements);
    }};
    const reverse = () => reversePayrollEntryPayment(wrapped,'main',draft.id,{reason:'Isolated reversal'},actor);
    const fails = scenario.endsWith('-race') || scenario === 'rollback';
    if (fails) {
      await assert.rejects(reverse);
      assert.deepEqual(await read(),paid);
    } else {
      await reverse();
      const restored = await read();
      assert.equal(restored.status,'approved');
      assert.equal(restored.paid_at,null);
      assert.equal(restored.approved_at,approved.approved_at);
      await reverse();
      assert.deepEqual(await read(),restored);
    }
    assert.equal(injected,true);
    if (advance) {
      assert.equal((await core.prepare("SELECT remaining_halalas FROM salary_advances WHERE id='direct-adv'").first()).remaining_halalas,fails?0:1000);
      assert.equal((await core.prepare("SELECT status FROM salary_advance_installments WHERE id='direct-inst'").first()).status,fails?'deducted':'scheduled');
    }
    if (scenario.startsWith('obligation')) {
      assert.equal((await core.prepare("SELECT remaining_amount_halalas FROM employee_payroll_obligations WHERE id='direct-obl'").first()).remaining_amount_halalas,fails?0:1000);
      assert.equal((await core.prepare("SELECT status FROM employee_payroll_obligation_installments WHERE id='direct-obl-inst'").first()).status,fails?'applied':'scheduled');
    }
    assert.deepEqual(await snapshots(),originalSnapshots);
    assert.equal((await core.prepare('SELECT COUNT(*) AS n FROM payroll_approval_transaction_guards').first()).n,0);
  });
}

test("V7.6 payroll HTTP: policy, preview, payment, replay and reversal", async t => {
  const { attendance, core } = await fixture(t);
  const { default: worker } = await import("./core/index.js");
  const stamp = "2026-08-01T00:00:00Z";
  for (const role of ["owner", "employee"]) {
    const uid = "v76-" + role;
    await core.prepare(`INSERT INTO app_users
      (id,firebase_uid,salon_id,email,display_name,primary_role,status,email_verified,created_at,updated_at)
      VALUES (?,?,?,?,?,?,'active',1,?,?)`)
      .bind(uid, uid, "main", uid + "@example.invalid", uid, role, stamp, stamp).run();
  }
  const seed = await adjust(attendance, core, {checkInTime:"08:00",checkOutTime:"16:00",operationId:"v76-seed"});
  assert.equal(seed.status, 200);
  const draft = await upsertPayrollEntry(core, "main", {
    id:"v76-draft", employeeId:"test-employee", payrollMonth:"2026-08", skipTargetBonus:true
  }, actor, { externalAttendanceDb:attendance });
  const env = { FIREBASE_PROJECT_ID:"waves-hotel-dashboard", PACKAGES_AUTH_TEST_MODE:"true",
    SALON_ID:"main", CORE_DB:core, ATTENDANCE_DB:attendance };
  const base = "/api/core/hr/payroll-entries/" + draft.id;
  const call = async (path, method="GET", body, role="owner", key=crypto.randomUUID()) => {
    const request = new Request("https://worker.test" + path, {
      method, headers:{ Authorization:"Bearer test:v76-" + role + ":" + role,
        "Content-Type":"application/json", "Idempotency-Key":key },
      body: body ? JSON.stringify(body) : undefined
    });
    const response = await worker.fetch(request,env);
    return { status:response.status, payload:await response.json() };
  };
  const policy = "/api/core/hr/payroll-payment-policy";
  const direct = base + "/direct-payment";
  const evidence = { expectedUpdatedAt:draft.updated_at, paidNetHalalas:draft.net_salary_halalas, reason:"Isolated receipt" };
  const snapshots = () => core.database.prepare("SELECT count(*) n FROM payroll_approval_snapshots WHERE payroll_entry_id=?").get(draft.id).n;
  assert.equal((await call(policy)).payload.data.mode,"two_step");
  assert.equal((await call(direct,"POST",evidence)).status,409);
  assert.equal((await call(policy,"PATCH",{mode:"direct"},"employee")).status,403);
  assert.equal((await call(policy,"PATCH",{mode:"direct"})).payload.data.mode,"direct");
  assert.equal((await call(direct,"POST",evidence,"employee")).status,403);
  assert.equal((await call(base+"/approve","POST",{})).status,409);
  assert.equal((await call(direct,"POST",{...evidence, paidNetHalalas:evidence.paidNetHalalas+1})).status,409);
  assert.equal((await call(direct,"POST",{...evidence, expectedUpdatedAt:"stale"})).status,409);
  assert.equal((await call(direct,"POST",{...evidence, reason:"  "})).status,400);
  assert.equal((await call(direct,"POST",{...evidence, expectedPaymentDate:"2000-01-01"})).status,409);
  assert.equal((await call("/api/core/hr/payroll-entries","POST",{
    id:draft.id,employeeId:draft.employee_id,payrollMonth:draft.payroll_month,status:"paid"
  })).status,409);
  assert.equal(snapshots(),0);
  const preview = await call("/api/core/hr/payroll-preview","POST",{
    id:draft.id,employeeId:draft.employee_id,payrollMonth:draft.payroll_month
  });
  assert.equal(preview.status,200);
  const persisted = (await call(base)).payload.data;
  assert.equal(persisted.updated_at,draft.updated_at);
  assert.deepEqual(persisted.active_deferrals,[]);
  assert.deepEqual(preview.payload.data.active_deferrals,[]);
  const result = await call(direct,"POST",evidence,"owner","v76-payment-1");
  assert.equal(result.status,200,JSON.stringify(result.payload.error));
  const row = result.payload.data;
  assert.equal(row.status,"paid");
  assert.equal(row.approved_at,row.paid_at);
  const payment = JSON.parse(row.audit_log_json).at(-1);
  assert.equal(payment.action,"paid");
  assert.equal(payment.actualPaymentHalalas,evidence.paidNetHalalas);
  assert.equal(payment.actualPaymentDate,new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Riyadh"}).format(new Date(row.paid_at)));
  const replay = await call(direct,"POST",evidence,"owner","v76-payment-1");
  assert.ok([200,409].includes(replay.status));
  if (replay.status === 200) assert.equal(replay.payload.data.paid_at,row.paid_at);
  assert.equal((await call(direct,"POST",evidence)).status,409);
  assert.equal(snapshots(),1);
  const reversed = await call(base + "/unpay","POST",{reason:"Isolated reversal"});
  assert.equal(reversed.status,200);
  assert.equal(reversed.payload.data.status,"approved");
  assert.equal((await call(direct,"POST",evidence)).status,409);
  assert.equal((await call(base+"/paid","POST",{})).status,200);
  assert.equal(snapshots(),1);
});

test("V7.6 payroll policy changed between review and commit rolls back the payment", async t => {
  const { attendance, core } = await fixture(t);
  const { recordDirectPayrollPayment } = await import("./core/repositories/payroll.js");
  const { setPayrollPaymentPolicy } = await import("./core/repositories/settings.js");
  const seed = await adjust(attendance, core, {checkInTime:"08:00",checkOutTime:"16:00",operationId:"policy-race"});
  assert.equal(seed.status, 200);
  const options = { externalAttendanceDb: attendance };
  const draft = await upsertPayrollEntry(core, "main", {
    id:"v76-race", employeeId:"test-employee", payrollMonth:"2026-08", skipTargetBonus:true
  }, actor, options);
  const paymentPolicy = await setPayrollPaymentPolicy(core,"main","direct",actor);
  let switched = false;
  const concurrent = { ...core, async batch(statements) {
    if (!switched && statements.some(s => String(s.__sql ?? s.sql).includes("payroll_approval_transaction_guards"))) {
      await setPayrollPaymentPolicy(core,"main","two_step",actor);
      switched = true;
    }
    return core.batch(statements);
  }};
  await assert.rejects(recordDirectPayrollPayment(concurrent,"main",draft.id,{
    expectedUpdatedAt:draft.updated_at,paidNetHalalas:draft.net_salary_halalas,reason:"Isolated race",
  }, actor, {...options,paymentPolicy}), /transition_matches|approval_concurrent_mutation/);
  assert.equal(switched, true);
  const current = await core.prepare("SELECT status, paid_at FROM payroll_entries WHERE id=?").bind(draft.id).first();
  assert.equal(current.status,"draft");
  assert.equal(current.paid_at,null);
  assert.equal((await core.prepare("SELECT COUNT(*) n FROM payroll_approval_snapshots WHERE payroll_entry_id=?").bind(draft.id).first()).n,0);
});


// V77-R35-ATOMIC-RUNTIME

function v77R35DatabaseSnapshot(database) {
  const tables = database.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%'
    ORDER BY name
  `).all();

  const result = {};

  for (const { name } of tables) {
    const quoted = '"' + name.replaceAll('"', '""') + '"';

    result[name] = database
      .prepare(`SELECT * FROM ${quoted}`)
      .all()
      .map(row => JSON.stringify(row))
      .sort();
  }

  return result;
}

async function v77R35ApprovalFixture(t, suffix) {
  const { attendance, core } = await fixture(t);
  const options = { externalAttendanceDb: attendance };

  const response = await adjust(attendance, core, {
    checkInTime: '08:00',
    checkOutTime: '16:00',
    operationId: 'v77-r35-' + suffix,
  });

  assert.equal(response.status, 200, await response.clone().text());

  const entry = await upsertPayrollEntry(
    core,
    'main',
    {
      id: 'test-payroll',
      employeeId: 'test-employee',
      payrollMonth: '2026-08',
      skipTargetBonus: true,
    },
    actor,
    options
  );

  const row = await core.prepare(
    'SELECT * FROM payroll_entries WHERE id = ?'
  ).bind(entry.id).first();

  assert.ok(row);
  assert.equal(row.status, 'draft');

  return { attendance, core, options, entry };
}

test('V77 R35 real approval creates exactly one approval snapshot', async t => {
  const { core, options, entry } =
    await v77R35ApprovalFixture(t, 'success');

  await approvePayrollEntry(
    core, 'main', entry.id, actor, options
  );

  const approved = await core.prepare(
    'SELECT * FROM payroll_entries WHERE id = ?'
  ).bind(entry.id).first();

  assert.equal(approved.status, 'approved');

  const snapshots = await core.prepare(`
    SELECT COUNT(*) AS n
    FROM payroll_approval_snapshots
    WHERE payroll_entry_id = ?
  `).bind(entry.id).first();

  assert.equal(snapshots.n, 1);

  const beforeRetry = v77R35DatabaseSnapshot(core.database);

  await approvePayrollEntry(
    core, 'main', entry.id, actor, options
  );

  assert.deepEqual(
    v77R35DatabaseSnapshot(core.database),
    beforeRetry,
    'Repeated approval must not create financial mutations'
  );

  console.log('V77_R35_APPROVAL_IDEMPOTENCY_PASS');
});

for (const failure of [
  {
    name: 'approval-transition',
    trigger: `
      CREATE TRIGGER v77_r35_forced_failure
      BEFORE UPDATE OF status ON payroll_entries
      WHEN NEW.status = 'approved'
      BEGIN
        SELECT RAISE(ABORT, 'V77_R35_FORCED_FAILURE');
      END;
    `,
  },
  {
    name: 'approval-snapshot',
    trigger: `
      CREATE TRIGGER v77_r35_forced_failure
      BEFORE INSERT ON payroll_approval_snapshots
      BEGIN
        SELECT RAISE(ABORT, 'V77_R35_FORCED_FAILURE');
      END;
    `,
  },
]) {
  test(
    'V77 R35 real approval full rollback: ' + failure.name,
    async t => {
      const { attendance, core, options, entry } =
        await v77R35ApprovalFixture(t, failure.name);

      core.database.exec(failure.trigger);

      const beforeCore =
        v77R35DatabaseSnapshot(core.database);

      const beforeAttendance =
        v77R35DatabaseSnapshot(attendance.database);

      await assert.rejects(
        () => approvePayrollEntry(
          core, 'main', entry.id, actor, options
        ),
        /V77_R35_FORCED_FAILURE/
      );

      assert.deepEqual(
        v77R35DatabaseSnapshot(core.database),
        beforeCore,
        'Core database must fully roll back'
      );

      assert.deepEqual(
        v77R35DatabaseSnapshot(attendance.database),
        beforeAttendance,
        'Attendance database must remain unchanged'
      );

      const current = await core.prepare(
        'SELECT status FROM payroll_entries WHERE id = ?'
      ).bind(entry.id).first();

      assert.equal(current.status, 'draft');

      core.database.exec(
        'DROP TRIGGER v77_r35_forced_failure'
      );

      await approvePayrollEntry(
        core, 'main', entry.id, actor, options
      );

      const recovered = await core.prepare(
        'SELECT status FROM payroll_entries WHERE id = ?'
      ).bind(entry.id).first();

      assert.equal(recovered.status, 'approved');

      console.log(
        'V77_R35_FULL_ROLLBACK_PASS:',
        failure.name
      );
    }
  );
}

// V77-R43-PREVIEW-INTEGRATION


async function v77R43DatabaseSnapshot(database) {
  async function readRows(sql) {
    const response = await database.prepare(sql).all();

    const rows = Array.isArray(response)
      ? response
      : response?.results;

    assert.ok(
      Array.isArray(rows),
      'Expected D1 result rows for: ' + sql
    );

    return rows;
  }

  const tables = await readRows(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%'
    ORDER BY name
  `);

  assert.ok(
    tables.length > 0,
    'Database snapshot must contain tables'
  );

  const result = {};

  for (const { name } of tables) {
    assert.equal(typeof name, 'string');

    const quoted = '"' + name.replaceAll('"', '""') + '"';

    const rows = await readRows(
      `SELECT * FROM ${quoted}`
    );

    result[name] = rows
      .map(row => JSON.stringify(row))
      .sort();
  }

  return result;
}


test('V77 R43 new payroll preview leaves both databases unchanged', async t => {
  const { attendance, core } = await fixture(t);
  const options = { externalAttendanceDb: attendance };

  const response = await adjust(attendance, core, {
    checkInTime: '08:00',
    checkOutTime: '16:00',
    operationId: 'v77-r43-new-preview',
  });

  assert.equal(response.status, 200, await response.clone().text());

  const beforeCore = await v77R43DatabaseSnapshot(core);
  const beforeAttendance = await v77R43DatabaseSnapshot(attendance);

  const result = await previewPayrollEntry(
    core,
    'main',
    {
      employeeId: 'test-employee',
      payrollMonth: '2026-08',
      skipTargetBonus: true,
    },
    actor,
    options
  );

  assert.ok(result);

  assert.deepEqual(
    await v77R43DatabaseSnapshot(core),
    beforeCore,
    'Preview must not create or modify core records'
  );

  assert.deepEqual(
    await v77R43DatabaseSnapshot(attendance),
    beforeAttendance,
    'Preview must not modify attendance records'
  );
});

test('V77 R43 existing draft preview leaves both databases unchanged', async t => {
  const { attendance, core, options, entry } =
    await v77R35ApprovalFixture(t, 'r43-existing-preview');

  const beforeCore = await v77R43DatabaseSnapshot(core);
  const beforeAttendance = await v77R43DatabaseSnapshot(attendance);

  const result = await previewPayrollEntry(
    core,
    'main',
    {
      id: entry.id,
      employeeId: 'test-employee',
      payrollMonth: '2026-08',
      skipTargetBonus: true,
    },
    actor,
    options
  );

  assert.ok(result);

  assert.deepEqual(await v77R43DatabaseSnapshot(core), beforeCore);
  assert.deepEqual(
    await v77R43DatabaseSnapshot(attendance),
    beforeAttendance
  );

  const persisted = await core.prepare(
    'SELECT status FROM payroll_entries WHERE id = ?'
  ).bind(entry.id).first();

  assert.equal(persisted.status, 'draft');
});

test('V77 R43 repeated previews do not accumulate financial writes', async t => {
  const { attendance, core, options, entry } =
    await v77R35ApprovalFixture(t, 'r43-repeated-preview');

  const beforeCore = await v77R43DatabaseSnapshot(core);
  const beforeAttendance = await v77R43DatabaseSnapshot(attendance);

  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await previewPayrollEntry(
      core,
      'main',
      {
        id: entry.id,
        employeeId: 'test-employee',
        payrollMonth: '2026-08',
        skipTargetBonus: true,
      },
      actor,
      options
    );

    assert.ok(result);

    assert.deepEqual(
      await v77R43DatabaseSnapshot(core),
      beforeCore,
      `Core changed during preview ${attempt + 1}`
    );

    assert.deepEqual(
      await v77R43DatabaseSnapshot(attendance),
      beforeAttendance,
      `Attendance changed during preview ${attempt + 1}`
    );
  }
});
