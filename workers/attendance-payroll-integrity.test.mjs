import test from 'node:test';
import assert from 'node:assert/strict';
import { migratedD1 } from './test-support/sqlite-d1.mjs';
import { processAttendanceOperation } from './attendance-operations.js';
import { adjustAttendanceRecords, recoverPendingAttendanceOperations, handleAttendanceRequest } from './attendance-worker.js';
import { previewPayrollEntry, upsertPayrollEntry, upsertPayrollPeriod, approvePayrollEntry, markPayrollEntryPaid } from './core/repositories/payroll.js';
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

async function lockedFixture(t,status='paid') {
  const {attendance,core} = await fixture(t);
  await adjust(attendance,core,{checkInTime:'09:00',checkOutTime:'16:00',operationId:'seed'});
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

for (const scenario of ["duplicate","reversed","equal","excessive","missing"]) test(`B03-D13 invalid attendance evidence: ${scenario}`,async t=>{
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
    const time=scenario==="reversed"?`${date}T04:00:00.000Z`:scenario==="equal"?`${date}T05:00:00.000Z`:"2026-08-11T06:00:00.000Z";
    await attendance.prepare("UPDATE attendance_records SET server_time=? WHERE type=?").bind(time,"check_out").run();
  }
  const entry=await upsertPayrollEntry(core,"main",{id:"invalid-payroll",employeeId:"test-employee",payrollMonth:"2026-08",skipTargetBonus:true},actor,options);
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
