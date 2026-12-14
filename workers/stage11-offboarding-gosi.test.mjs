import { applyCoreTestMigrations } from './test-support/miniflare-core-migrations.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Miniflare } from 'miniflare';
import worker from './core/index.js';
import { normalizeError } from './core/errors.js';
import { offboardHrEmployee } from './core/repositories/employee-offboarding.js';
import { correctCompletedBookingItemStaff, listBookingItemStaffCorrectionCandidates } from './core/repositories/booking-item-attribution.js';
import { changeConfirmedBookingItemStaff, listConfirmedBookingItemStaffCandidates } from './core/repositories/booking-item-operational-staff.js';
import { upsertHrEmployee } from './core/repositories/hr-employees.js';
import { recordAttendance } from './core/repositories/attendance.js';
import { resolveEmployeeShift } from './core/repositories/shift-control.js';
import { getStaff, staffIsPubliclyBookable } from './core/repositories/staff.js';
import {
  previewPayrollEntry,
  upsertPayrollEntry,
  approvePayrollEntry,
} from './core/repositories/payroll.js';
import {
  classifyStage11PayrollReadiness,
  payrollApprovalReadiness,
  payrollAttendanceReadiness,
} from '../src/helpers/hr/payrollReadiness.js';

const TEST_NOW = '2026-08-25T12:00:00.000Z';
const TEST_BUSINESS_DATE = '2026-08-25';
const OFFBOARD_OPTIONS = { now: TEST_NOW };



async function setup() {
  const mf = new Miniflare({
    workers: [{ config: { name: 'stage11-test', compatibilityDate: '2026-06-24', manifest: {
      mainModule: 'script-0.mjs', modulesRoot: process.cwd(), modules: { 'script-0.mjs': { type: 'esm', contents: 'export default { fetch(){ return new Response("ok") } }' } },
    }, env: { CORE_DB: { type: 'd1', id: 'stage11-core-test' } }, exports: {} }, dev: { rootPath: process.cwd() } }],
  });
  const db = await mf.getD1Database('CORE_DB');
  try {
    await applyCoreTestMigrations(db);
  } catch (error) {
    await mf.dispose();
    throw error;
  }
  return {
    mf,
    db,
    env: {
      CORE_DB: db,
      SALON_ID: 'main',
      FIREBASE_PROJECT_ID: 'waves-hotel-dashboard',
      PACKAGES_AUTH_TEST_MODE: 'true',
    },
  };
}

test('stage11 D1 fixture includes weekly-rest and leave-recall tables used by shift resolution', async (t) => {
  const { mf, db } = await setup();
  t.after(() => mf.dispose());
  const tables = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('employee_leave_recalls','employee_weekly_rest_work_assignments') ORDER BY name"
  ).all();
  assert.deepEqual(
    tables.results.map((row) => row.name),
    ['employee_leave_recalls', 'employee_weekly_rest_work_assignments']
  );
  const columns = await db.prepare("PRAGMA table_info('employee_weekly_rest_work_assignments')").all();
  for (const name of ['salon_id', 'employee_id', 'rest_date', 'status', 'start_time', 'end_time']) {
    assert.ok(columns.results.some((column) => column.name === name), `missing weekly-rest column: ${name}`);
  }
});

const actor = { uid: 'actor-1', email: 'hr@example.com', name: 'HR', userId: 'app-hr' };

function riyadhToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const read = (type) => parts.find((part) => part.type === type)?.value || '';
  return `${read('year')}-${read('month')}-${read('day')}`;
}

function addDays(dateKey, amount) {
  const [year, month, day] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + amount)).toISOString().slice(0, 10);
}

function req(path, { method = 'GET', uid = 'uid-stage11-admin', role = 'admin', body } = {}) {
  return new Request(`http://core.test${path}`, {
    method,
    headers: {
      Authorization: `Bearer test:${uid}:${role}`,
      ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}),
    },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
}

async function responseJson(response) {
  return response.json();
}

async function seedEmployee(db, id = 'emp-1', overrides = {}) {
  const now = '2026-01-01T00:00:00.000Z';
  const profileStatus = overrides.profileStatus || 'active';
  const employmentStatus = overrides.employmentStatus || 'active';
  const staffActive = overrides.staffActive === undefined ? 1 : Number(Boolean(overrides.staffActive));
  const showOnBooking = overrides.showOnBooking === undefined ? 1 : Number(Boolean(overrides.showOnBooking));
  const staffEmploymentStatus = overrides.staffEmploymentStatus || employmentStatus;
  await db.prepare(`INSERT INTO employee_profiles
    (id,salon_id,firebase_uid,name,status,created_at,updated_at)
    VALUES (?,'main',?,?,?, ?, ?)`)
    .bind(id, overrides.firebaseUid || `firebase-${id}`, `Employee ${id}`, profileStatus, now, now).run();
  await db.prepare(`INSERT INTO employee_employment
    (salon_id,employee_id,start_date,end_date,base_salary_halalas,expected_work_days,expected_work_hours,daily_scheduled_hours,employment_status,
     attendance_payroll_mode,attendance_payroll_exemption_reason,social_insurance_category,social_insurance_effective_from,gosi_wage_mode,created_at,updated_at)
     VALUES ('main',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(
      id,
      overrides.startDate === undefined ? '2026-01-01' : overrides.startDate,
      overrides.endDate ?? null,
      overrides.baseSalary ?? 300000,
      overrides.workDays ?? 30,
      overrides.workHours ?? 240,
      overrides.dailyHours ?? 8,
      employmentStatus,
      overrides.attendanceMode || 'exempt',
      overrides.exemptionReason === undefined ? 'Documented test exemption' : overrides.exemptionReason,
      overrides.category === undefined ? 'non_saudi' : overrides.category,
      overrides.effectiveFrom === undefined ? '2026-01-01' : overrides.effectiveFrom,
      'derived',
      now,
      now
    ).run();
  await db.prepare(`INSERT INTO staff
    (id,salon_id,firebase_uid,name,active,employment_status,show_on_booking,created_at,updated_at)
    VALUES (?,'main',?,?,?,?,?,?,?)`)
    .bind(id, overrides.staffFirebaseUid || overrides.firebaseUid || `firebase-${id}`, `Employee ${id}`, staffActive, staffEmploymentStatus, showOnBooking, now, now).run();
  return id;
}

async function seedAccount(db, employeeId = 'emp-1', options = {}) {
  const now = '2026-01-01T00:00:00.000Z';
  const userId = options.userId || `user-${employeeId}`;
  const uid = options.firebaseUid || `firebase-${employeeId}`;
  const role = options.role || 'staff';
  const accountStatus = options.accountStatus || 'active';
  const linkStatus = options.linkStatus || 'active';
  await db.prepare(`INSERT INTO app_users
    (id,firebase_uid,salon_id,email,display_name,primary_role,status,created_at,updated_at)
    VALUES (?,?, 'main', ?, ?, ?, ?, ?, ?)`)
    .bind(userId, uid, `${userId}@example.com`, `User ${userId}`, role, accountStatus, now, now).run();
  if (options.withLink !== false) {
    await db.prepare(`INSERT INTO user_employee_links
      (id,salon_id,user_id,employee_id,link_status,linked_at,updated_at,unlinked_at)
      VALUES (?,'main',?,?, ?, ?, ?, ?)`)
      .bind(
        options.linkId || `link-${employeeId}-${userId}`,
        userId,
        employeeId,
        linkStatus,
        now,
        now,
        linkStatus === 'unlinked' ? now : null
      ).run();
  }
  return { userId, uid };
}

async function seedActorAccount(db, { uid = 'uid-stage11-admin', role = 'admin', permissions = [] } = {}) {
  const now = '2026-01-01T00:00:00.000Z';
  const userId = `user-${uid}`;
  await db.prepare(`INSERT INTO app_users
    (id,firebase_uid,salon_id,email,display_name,primary_role,status,created_at,updated_at)
    VALUES (?,?, 'main', ?, ?, ?, 'active', ?, ?)`)
    .bind(userId, uid, `${uid}@example.com`, `Actor ${uid}`, role, now, now).run();
  for (const permission of permissions) {
    await db.prepare(`INSERT INTO user_permissions
      (id,salon_id,user_id,permission_key,effect,created_at,updated_at)
      VALUES (?,'main',?,?, 'allow', ?, ?)`)
      .bind(`perm-${uid}-${permission.replace(/[^a-z0-9]+/gi, '-')}`, userId, permission, now, now).run();
  }
  return userId;
}

async function seedSchedules(db, id = 'emp-1') {
  const now = '2026-01-01T00:00:00.000Z';
  await db.prepare(`INSERT INTO hr_work_schedules
    (id,salon_id,employee_id,weekday,start_time,end_time,active,effective_from,effective_to,created_at,updated_at)
    VALUES
      (?,'main',?,1,'09:00','17:00',1,'2026-01-01','2026-06-30',?,?),
      (?,'main',?,1,'09:00','17:00',1,'2026-07-01',NULL,?,?),
      (?,'main',?,1,'09:00','17:00',1,'2026-09-01',NULL,?,?)`)
    .bind(`sched-history-${id}`,id,now,now,`sched-current-${id}`,id,now,now,`sched-future-${id}`,id,now,now).run();
  await db.prepare(`INSERT INTO hr_shift_assignments
    (id,salon_id,employee_id,shift_template_id,effective_from,effective_to,assignment_type,status,reason,snapshot_json,created_at,updated_at)
    VALUES
      (?,'main',?,NULL,'2026-07-01',NULL,'permanent','published',NULL,'{}',?,?),
      (?,'main',?,NULL,'2026-09-01',NULL,'permanent','published',NULL,'{}',?,?)`)
    .bind(`assign-current-${id}`,id,now,now,`assign-future-${id}`,id,now,now).run();
}

async function seedScheduleExceptions(db, id = 'emp-1') {
  const now = '2026-01-01T00:00:00.000Z';
  await db.prepare(`INSERT INTO hr_schedule_exceptions
    (id,salon_id,employee_id,date_from,date_to,exception_type,enabled,status,created_at,updated_at)
    VALUES
      (?,'main',?,'2026-07-01','2026-07-02','custom',1,'approved',?,?),
      (?,'main',?,'2026-08-19','2026-08-30','custom',1,'approved',?,?),
      (?,'main',?,'2026-09-01','2026-09-02','custom',1,'approved',?,?)`)
    .bind(`exc-history-${id}`,id,now,now,`exc-current-${id}`,id,now,now,`exc-future-${id}`,id,now,now).run();
}

async function seedBooking(db, {
  id = 'booking-1',
  employeeId = 'emp-1',
  bookingDate = '2026-08-26',
  status = 'booked',
  completedAt = null,
  parentStaff = true,
  itemStaff = false,
} = {}) {
  const now = '2026-01-01T00:00:00.000Z';
  await db.prepare(`INSERT INTO bookings
    (id,salon_id,client_id,staff_id,booking_date,start_time,end_time,status,source,
     subtotal_halalas,discount_halalas,total_halalas,payment_status,package_sessions_used,
     created_at,updated_at,completed_at)
    VALUES (?,'main','client-test',? ,?,'10:00','11:00',?,'test',0,0,0,'unpaid',0,?,?,?)`)
    .bind(id, parentStaff ? employeeId : null, bookingDate, status, now, now, completedAt).run();
  if (itemStaff) {
    await db.prepare(`INSERT INTO booking_items
      (id,booking_id,salon_id,service_id,service_name_snapshot,staff_id,quantity,unit_price_halalas,total_halalas,
       package_covered,duration_minutes,created_at,booking_date,start_time,end_time)
      VALUES (?,?,'main','svc-test','Service',?,1,0,0,0,60,?,?,'10:00','11:00')`)
      .bind(`item-${id}`, id, employeeId, now, bookingDate).run();
  }
}

async function lifecycleSnapshot(db, employeeId) {
  const [profile, employment, staff, links, fence, auditCount] = await Promise.all([
    db.prepare('SELECT status, firebase_uid, updated_at FROM employee_profiles WHERE salon_id=? AND id=?').bind('main', employeeId).first(),
    db.prepare('SELECT employment_status,end_date,updated_at FROM employee_employment WHERE salon_id=? AND employee_id=?').bind('main', employeeId).first(),
    db.prepare('SELECT active,show_on_booking,employment_status,firebase_uid,updated_at FROM staff WHERE salon_id=? AND id=?').bind('main', employeeId).first(),
    db.prepare("SELECT id,user_id,link_status,unlinked_at,updated_at FROM user_employee_links WHERE salon_id=? AND employee_id=? ORDER BY id").bind('main', employeeId).all(),
    db.prepare('SELECT * FROM employee_offboarding_fences WHERE salon_id=? AND employee_id=?').bind('main', employeeId).first(),
    db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE salon_id=? AND entity_id=? AND action='employee_offboarded'").bind('main', employeeId).first(),
  ]);
  return JSON.parse(JSON.stringify({ profile, employment, staff, links: links.results || [], fence, auditCount }));
}

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => error?.code === code);
}

async function expectRawCode(promise, code) {
  await assert.rejects(promise, (error) => String(error?.message || error).includes(code));
}

// Existing Stage 11 coverage, retained where valid.
test('offboarding requires endDate', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db);
  await expectCode(offboardHrEmployee(db,'main','emp-1',{reason:'left'},actor,OFFBOARD_OPTIONS),'core_hr:offboarding_end_date_required');
});

test('offboarding requires reason', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db);
  await expectCode(offboardHrEmployee(db,'main','emp-1',{endDate:'2026-08-20'},actor,OFFBOARD_OPTIONS),'core_hr:offboarding_reason_required');
});

test('offboarding is idempotent only after every lifecycle projection is converged', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db); await seedAccount(db); await seedSchedules(db); await seedScheduleExceptions(db);
  const first = await offboardHrEmployee(db,'main','emp-1',{endDate:'2026-08-20',reason:'contract ended'},actor,OFFBOARD_OPTIONS);
  assert.equal(first.idempotent,false);
  const visibility = await db.prepare("SELECT status,show_on_about,include_in_employee_management FROM employee_profiles WHERE id='emp-1'").first();
  assert.deepEqual(
    [visibility.status, visibility.show_on_about, visibility.include_in_employee_management],
    ['inactive', 0, 0],
    'offboarding must hide employee from directory and About page'
  );
  const second = await offboardHrEmployee(db,'main','emp-1',{endDate:'2026-08-20',reason:'contract ended'},actor,OFFBOARD_OPTIONS);
  assert.equal(second.idempotent,true);
  const staff = await db.prepare("SELECT active,show_on_booking,employment_status,firebase_uid FROM staff WHERE id='emp-1'").first();
  assert.deepEqual([staff.active,staff.show_on_booking,staff.employment_status,staff.firebase_uid],[0,0,'inactive','firebase-emp-1']);
  const account = await db.prepare("SELECT status,firebase_uid FROM app_users WHERE id='user-emp-1'").first();
  assert.deepEqual([account.status,account.firebase_uid],['disabled','firebase-emp-1']);
  const link = await db.prepare("SELECT link_status FROM user_employee_links WHERE employee_id='emp-1'").first();
  assert.equal(link.link_status,'unlinked');
  const fence = await db.prepare("SELECT status,end_date FROM employee_offboarding_fences WHERE employee_id='emp-1'").first();
  assert.deepEqual([fence.status,fence.end_date],['offboarded','2026-08-20']);
});

test('offboarding reconciles stale visibility flags on an already ended profile', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db);
  const command = { endDate: '2026-08-20', reason: 'contract ended' };
  await offboardHrEmployee(db, 'main', 'emp-1', command, actor, OFFBOARD_OPTIONS);
  await db.prepare("UPDATE employee_profiles SET show_on_about=1, include_in_employee_management=1 WHERE id='emp-1'").run();
  const repaired = await offboardHrEmployee(db, 'main', 'emp-1', command, actor, OFFBOARD_OPTIONS);
  assert.equal(repaired.idempotent, false, 'visibility drift must be corrected, not silently ignored');
  const profile = await db.prepare("SELECT show_on_about,include_in_employee_management FROM employee_profiles WHERE id='emp-1'").first();
  assert.deepEqual([profile.show_on_about, profile.include_in_employee_management], [0, 0]);
});

test('offboarding closes current schedules/assignments, disables future ones and preserves history', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db); await seedSchedules(db);
  await offboardHrEmployee(db,'main','emp-1',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  const history = await db.prepare("SELECT active,effective_to FROM hr_work_schedules WHERE id='sched-history-emp-1'").first(); assert.deepEqual([history.active,history.effective_to],[1,'2026-06-30']);
  const current = await db.prepare("SELECT effective_to FROM hr_work_schedules WHERE id='sched-current-emp-1'").first(); assert.equal(current.effective_to,'2026-08-20');
  const future = await db.prepare("SELECT active FROM hr_work_schedules WHERE id='sched-future-emp-1'").first(); assert.equal(future.active,0);
  const aCurrent = await db.prepare("SELECT effective_to,status FROM hr_shift_assignments WHERE id='assign-current-emp-1'").first(); assert.deepEqual([aCurrent.effective_to,aCurrent.status],['2026-08-20','published']);
  const aFuture = await db.prepare("SELECT status FROM hr_shift_assignments WHERE id='assign-future-emp-1'").first(); assert.equal(aFuture.status,'cancelled');
});

test('offboarding preserves historical booking/payroll/attendance and writes complete audit record', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db); await seedAccount(db);
  await db.prepare(`INSERT INTO attendance_records (id,salon_id,employee_id,date_key,record_type,recorded_at,created_at) VALUES ('att-h','main','emp-1','2026-07-01','check_in','2026-07-01T09:00:00Z','2026-07-01')`).run();
  await seedBooking(db,{id:'book-h',employeeId:'emp-1',bookingDate:'2026-07-01',status:'completed',completedAt:'2026-07-01T11:00:00Z'});
  await db.prepare(`INSERT INTO payroll_entries (id,salon_id,employee_id,payroll_month,created_at,updated_at) VALUES ('pay-h','main','emp-1','2026-07','2026-07-31','2026-07-31')`).run();
  await offboardHrEmployee(db,'main','emp-1',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  for (const [table,id] of [['attendance_records','att-h'],['bookings','book-h'],['payroll_entries','pay-h']]) {
    const row = await db.prepare(`SELECT id FROM ${table} WHERE id=?`).bind(id).first(); assert.equal(row.id,id);
  }
  const audit = await db.prepare("SELECT action,before_json,after_json,meta_json,actor_uid FROM audit_logs WHERE entity_id='emp-1' AND action='employee_offboarded' ORDER BY created_at DESC LIMIT 1").first();
  assert.equal(audit.actor_uid,'actor-1'); assert.match(audit.before_json,/profileStatus/); assert.match(audit.after_json,/endDate/); assert.match(audit.meta_json,/futureBookingCheck/); assert.match(audit.meta_json,/employeeLinks/); assert.match(audit.meta_json,/scheduleEffects/);
});

test('inactive employee cannot create attendance and cannot resolve an operational shift', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db); await seedSchedules(db);
  await offboardHrEmployee(db,'main','emp-1',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  await expectCode(recordAttendance(db,'main',{employeeId:'emp-1',type:'check_in',date:'2026-08-21'},actor),'core_attendance:employee_not_active');
  const shift = await resolveEmployeeShift(db,'main','emp-1','2026-08-21'); assert.equal(shift.source,'none'); assert.equal(shift.blocked_reason,'employee_not_active');
  const staff = await getStaff(db,'main','emp-1'); assert.equal(staffIsPubliclyBookable(staff),false);
});

test('shift-control fails closed for partial HR projections and keeps staff-only resources operational', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  const date = '2026-08-24';
  const seedShiftCase = async (id, options = {}) => {
    await seedEmployee(db,id,{
      profileStatus: options.profileStatus || 'active',
      employmentStatus: options.employmentStatus || 'active',
      endDate: options.endDate ?? null,
    });
    await seedSchedules(db,id);
    if (options.profile === false) await db.prepare('DELETE FROM employee_profiles WHERE salon_id=? AND id=?').bind('main',id).run();
    if (options.employment === false) await db.prepare('DELETE FROM employee_employment WHERE salon_id=? AND employee_id=?').bind('main',id).run();
  };

  for (const [id, options, allowed] of [
    ['v6-shift-staff-only',{profile:false,employment:false},true],
    ['v6-shift-both-active',{},true],
    ['v6-shift-profile-only',{employment:false},false],
    ['v6-shift-employment-only',{profile:false},false],
    ['v6-shift-inactive-profile',{profileStatus:'inactive'},false],
    ['v6-shift-inactive-employment',{employmentStatus:'inactive'},false],
    ['v6-shift-post-end',{endDate:'2026-08-20'},false],
  ]) {
    await seedShiftCase(id, options);
    const shift = await resolveEmployeeShift(db,'main',id,date);
    if (allowed) {
      assert.equal(shift.source,'weekly_schedule',id);
      assert.notEqual(shift.blocked_reason,'employee_not_active',id);
    } else {
      assert.equal(shift.source,'none',id);
      assert.equal(shift.blocked_reason,'employee_not_active',id);
    }
  }
});

test('HR employee save rejects active classification without canonical effective date', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await assert.rejects(upsertHrEmployee(db,'main',{id:'hr-gosi',name:'HR GOSI',employment:{baseSalaryHalalas:300000,expectedWorkDays:30,attendancePayrollMode:'exempt',attendancePayrollExemptionReason:'documented',socialInsuranceCategory:'non_saudi'}},actor),(error)=>error?.code==='core_hr:gosi_effective_date_required');
});

test('GOSI category missing -> classification_required', async (t) => { const {mf,db}=await setup();t.after(()=>mf.dispose());await seedEmployee(db,'g1',{category:null,effectiveFrom:null});await expectCode(previewPayrollEntry(db,'main',{employeeId:'g1',payrollMonth:'2026-08'},actor),'core_payroll:gosi_classification_required'); });
test('GOSI category with missing effective date -> effective_date_required', async (t) => { const {mf,db}=await setup();t.after(()=>mf.dispose());await seedEmployee(db,'g2',{category:'non_saudi',effectiveFrom:null});await expectCode(previewPayrollEntry(db,'main',{employeeId:'g2',payrollMonth:'2026-08'},actor),'core_payroll:gosi_effective_date_required'); });
test('GOSI effective date after policy date -> not_effective_for_payroll_period', async (t) => { const {mf,db}=await setup();t.after(()=>mf.dispose());await seedEmployee(db,'g3',{category:'non_saudi',effectiveFrom:'2026-08-29'});await expectCode(previewPayrollEntry(db,'main',{employeeId:'g3',payrollMonth:'2026-08'},actor),'core_payroll:gosi_not_effective_for_payroll_period'); });
test('valid GOSI category and effective date allows canonical calculation', async (t) => { const {mf,db}=await setup();t.after(()=>mf.dispose());await seedEmployee(db,'g4',{category:'non_saudi',effectiveFrom:'2026-08-01'});const p=await previewPayrollEntry(db,'main',{employeeId:'g4',payrollMonth:'2026-08'},actor);assert.equal(p.gosi_insurance_category,'non_saudi');assert.ok(p.gosi_policy_version); });
test('GCC remains extension-policy blocked', async (t) => { const {mf,db}=await setup();t.after(()=>mf.dispose());await seedEmployee(db,'g5',{category:'gcc',effectiveFrom:null});await expectCode(previewPayrollEntry(db,'main',{employeeId:'g5',payrollMonth:'2026-08'},actor),'core_payroll:gosi_gcc_extension_policy_required'); });
test('readiness INACTIVE precedence suppresses payroll/GOSI noise', () => { const r=classifyStage11PayrollReadiness({profileStatus:'inactive',employment:{employmentStatus:'inactive',baseSalaryHalalas:0,socialInsuranceCategory:null}});assert.equal(r.classification,'INACTIVE');assert.equal(r.blockers.length,1); });
test('attendance exempt with documented reason passes attendance gate only', () => { const a=payrollAttendanceReadiness({attendancePayrollMode:'exempt',attendancePayrollExemptionReason:'documented'});assert.equal(a.ready,true);const r=classifyStage11PayrollReadiness({payrollMonth:'2026-08',employment:{employmentStatus:'active',baseSalaryHalalas:300000,expectedWorkDays:30,attendancePayrollMode:'exempt',attendancePayrollExemptionReason:'documented',socialInsuranceCategory:'non_saudi',socialInsuranceEffectiveFrom:'2026-08-01'}});assert.equal(r.classification,'EXEMPT'); });
test('attendance exempt without reason blocks readiness', () => { const r=classifyStage11PayrollReadiness({payrollMonth:'2026-08',employment:{employmentStatus:'active',baseSalaryHalalas:300000,expectedWorkDays:30,attendancePayrollMode:'exempt',attendancePayrollExemptionReason:'',socialInsuranceCategory:'non_saudi',socialInsuranceEffectiveFrom:'2026-08-01'}});assert.equal(r.classification,'BLOCKED');assert.ok(r.blockers.some((b)=>b.code==='core_payroll:payroll_attendance_exemption_reason_required')); });
test('base salary <= 0 blocks payroll readiness', () => { const r=classifyStage11PayrollReadiness({payrollMonth:'2026-08',employment:{employmentStatus:'active',baseSalaryHalalas:0,expectedWorkDays:30,attendancePayrollMode:'exempt',attendancePayrollExemptionReason:'ok',socialInsuranceCategory:'non_saudi',socialInsuranceEffectiveFrom:'2026-08-01'}});assert.ok(r.blockers.some((b)=>b.code==='core_payroll:employee_not_payroll_eligible')); });
test('required attendance unconfirmed blocks readiness', () => { const r=classifyStage11PayrollReadiness({payrollMonth:'2026-08',employment:{employmentStatus:'active',baseSalaryHalalas:300000,expectedWorkDays:30,expectedWorkHours:240,dailyScheduledHours:8,attendancePayrollMode:'required',socialInsuranceCategory:'non_saudi',socialInsuranceEffectiveFrom:'2026-08-01'},attendanceSummary:{attendancePayrollMode:'required',attendanceLinkStatus:'unconfirmed',attendanceDeductionEligible:false,attendanceRecordCount:0}});assert.ok(r.blockers.some((b)=>b.code==='core_payroll:payroll_attendance_unconfirmed')); });
test('GOSI incomplete blocks official readiness and GCC gets dedicated classification', () => { const missing=classifyStage11PayrollReadiness({employment:{employmentStatus:'active',baseSalaryHalalas:300000,expectedWorkDays:30,attendancePayrollMode:'exempt',attendancePayrollExemptionReason:'ok'}});assert.equal(missing.classification,'BLOCKED');assert.ok(missing.blockers.some((b)=>b.code==='core_payroll:gosi_classification_required'));const gcc=classifyStage11PayrollReadiness({employment:{employmentStatus:'active',baseSalaryHalalas:300000,expectedWorkDays:30,attendancePayrollMode:'exempt',attendancePayrollExemptionReason:'ok',socialInsuranceCategory:'gcc'}});assert.equal(gcc.classification,'GCC_POLICY_BLOCKED'); });
test('official approval/export readiness blocks missing GOSI snapshot', () => { const r=payrollApprovalReadiness({payrollSetupComplete:true,attendanceSummary:{attendancePayrollMode:'exempt',attendancePayrollExemptionReason:'documented'},gosiSnapshot:{}});assert.equal(r.ready,false);assert.equal(r.code,'payroll_gosi_unconfigured');assert.equal(r.stage,'gosi'); });
test('browser does not own GOSI monetary authority', async () => { const source=await readFile(new URL('../src/services/CorePayrollService.ts',import.meta.url),'utf8');assert.doesNotMatch(source,/calculateGosi/);assert.doesNotMatch(source,/gosiContributoryWageHalalas\s*:/); });

// Principal Review blocker regressions.
test('partial drift: inactive projections plus unlinked historical link still converge an active staff account', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'emp-1',{profileStatus:'inactive',employmentStatus:'inactive',endDate:'2026-08-20',staffActive:false,showOnBooking:false,staffEmploymentStatus:'inactive'});
  await seedAccount(db,'emp-1',{linkStatus:'unlinked',accountStatus:'active'});
  const result = await offboardHrEmployee(db,'main','emp-1',{endDate:'2026-08-20',reason:'converge drift'},actor,OFFBOARD_OPTIONS);
  assert.equal(result.idempotent,false);
  assert.equal((await db.prepare("SELECT status FROM app_users WHERE id='user-emp-1'").first()).status,'disabled');
  assert.equal((await db.prepare("SELECT firebase_uid FROM app_users WHERE id='user-emp-1'").first()).firebase_uid,'firebase-emp-1');
  const second = await offboardHrEmployee(db,'main','emp-1',{endDate:'2026-08-20',reason:'converge drift'},actor,OFFBOARD_OPTIONS);
  assert.equal(second.idempotent,true);
});

test('partial drift: future schedule and published assignment are converged before idempotent true', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'emp-1',{profileStatus:'inactive',employmentStatus:'inactive',endDate:'2026-08-20',staffActive:false,showOnBooking:false,staffEmploymentStatus:'inactive'});
  await seedSchedules(db,'emp-1');
  const result = await offboardHrEmployee(db,'main','emp-1',{endDate:'2026-08-20',reason:'converge schedule'},actor,OFFBOARD_OPTIONS);
  assert.equal(result.idempotent,false);
  assert.equal((await db.prepare("SELECT active FROM hr_work_schedules WHERE id='sched-future-emp-1'").first()).active,0);
  assert.equal((await db.prepare("SELECT status FROM hr_shift_assignments WHERE id='assign-future-emp-1'").first()).status,'cancelled');
});

test('pending employee link is revoked and pending employee account is disabled', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db);
  await seedAccount(db,'emp-1',{role:'pending',accountStatus:'pending',linkStatus:'pending'});
  await offboardHrEmployee(db,'main','emp-1',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  assert.equal((await db.prepare("SELECT status FROM app_users WHERE id='user-emp-1'").first()).status,'disabled');
  assert.equal((await db.prepare("SELECT link_status FROM user_employee_links WHERE employee_id='emp-1'").first()).link_status,'unlinked');
});

test('schedule exceptions are temporally closed or cancelled without deleting history', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db); await seedScheduleExceptions(db);
  await offboardHrEmployee(db,'main','emp-1',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  const history = await db.prepare("SELECT status,enabled,date_to FROM hr_schedule_exceptions WHERE id='exc-history-emp-1'").first();
  assert.deepEqual([history.status,history.enabled,history.date_to],['approved',1,'2026-07-02']);
  const current = await db.prepare("SELECT status,enabled,date_to FROM hr_schedule_exceptions WHERE id='exc-current-emp-1'").first();
  assert.deepEqual([current.status,current.enabled,current.date_to],['approved',1,'2026-08-20']);
  const future = await db.prepare("SELECT status,enabled,date_to FROM hr_schedule_exceptions WHERE id='exc-future-emp-1'").first();
  assert.deepEqual([future.status,future.enabled,future.date_to],['cancelled',0,'2026-09-02']);
});

test('privileged non-owner linked account fails closed with no lifecycle mutation', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db); await seedAccount(db,'emp-1',{role:'admin'});
  const before = await lifecycleSnapshot(db,'emp-1');
  await expectCode(offboardHrEmployee(db,'main','emp-1',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS),'core_hr:offboarding_privileged_account_requires_manual_review');
  assert.deepEqual(await lifecycleSnapshot(db,'emp-1'),before);
  assert.equal((await db.prepare("SELECT status FROM app_users WHERE id='user-emp-1'").first()).status,'active');
});

test('owner linked account remains protected and fails closed with no mutation', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db); await seedAccount(db,'emp-1',{role:'owner'});
  const before = await lifecycleSnapshot(db,'emp-1');
  await expectCode(offboardHrEmployee(db,'main','emp-1',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS),'core_hr:offboarding_privileged_account_requires_manual_review');
  assert.deepEqual(await lifecycleSnapshot(db,'emp-1'),before);
});

test('repurposed account identity fails closed instead of disabling an unrelated employee account', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'emp-1'); await seedEmployee(db,'emp-2',{firebaseUid:'firebase-emp-2'});
  const shared = await seedAccount(db,'emp-1',{userId:'user-shared',firebaseUid:'firebase-emp-1',linkStatus:'unlinked'});
  await db.prepare(`INSERT INTO user_employee_links
    (id,salon_id,user_id,employee_id,link_status,linked_at,updated_at)
    VALUES ('link-shared-current','main',?,'emp-2','active','2026-08-01','2026-08-01')`).bind(shared.userId).run();
  const before = await lifecycleSnapshot(db,'emp-1');
  await expectCode(offboardHrEmployee(db,'main','emp-1',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS),'core_hr:offboarding_account_identity_conflict');
  assert.deepEqual(await lifecycleSnapshot(db,'emp-1'),before);
  assert.equal((await db.prepare("SELECT status FROM app_users WHERE id='user-shared'").first()).status,'active');
});

test('immediate offboarding accepts endDate equal to canonical Riyadh business date', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db,'today-emp');
  const result = await offboardHrEmployee(db,'main','today-emp',{endDate:TEST_BUSINESS_DATE,reason:'today'},actor,OFFBOARD_OPTIONS);
  assert.equal(result.end_date,TEST_BUSINESS_DATE); assert.equal(result.idempotent,false);
});

test('immediate offboarding accepts a past endDate', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db,'past-emp');
  const result = await offboardHrEmployee(db,'main','past-emp',{endDate:'2026-08-20',reason:'past'},actor,OFFBOARD_OPTIONS);
  assert.equal(result.end_date,'2026-08-20');
});

test('future endDate is rejected by backend authority and mutates nothing', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db,'future-emp'); await seedSchedules(db,'future-emp');
  const before = await lifecycleSnapshot(db,'future-emp');
  await expectCode(offboardHrEmployee(db,'main','future-emp',{endDate:'2026-08-26',reason:'future'},actor,OFFBOARD_OPTIONS),'core_hr:offboarding_future_end_date_not_supported');
  assert.deepEqual(await lifecycleSnapshot(db,'future-emp'),before);
});

test('completed post-end-date booking is an integrity conflict, not a future reassignment blocker', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db);
  await seedBooking(db,{id:'booking-completed-post-end',employeeId:'emp-1',bookingDate:'2026-08-21',status:'completed',completedAt:'2026-08-21T11:00:00Z'});
  const before = await lifecycleSnapshot(db,'emp-1');
  await expectCode(offboardHrEmployee(db,'main','emp-1',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS),'core_hr:offboarding_post_end_date_activity_conflict');
  assert.deepEqual(await lifecycleSnapshot(db,'emp-1'),before);
});

test('upcoming operational booking requires reassignment and mutates nothing', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db);
  await seedBooking(db,{id:'booking-upcoming',employeeId:'emp-1',bookingDate:'2026-08-26',status:'booked'});
  const before = await lifecycleSnapshot(db,'emp-1');
  await assert.rejects(
    offboardHrEmployee(db,'main','emp-1',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS),
    (error) => error?.code === 'core_hr:offboarding_future_bookings_require_reassignment' && error?.details?.count === 1 && error?.details?.bookingIds?.includes('booking-upcoming')
  );
  assert.deepEqual(await lifecycleSnapshot(db,'emp-1'),before);
});

test('SQLite fence aborts offboarding when a conflicting booking wins the write race', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db);
  await seedBooking(db,{id:'race-booking-first',employeeId:'emp-1',bookingDate:'2026-08-26',status:'booked'});
  await expectRawCode(
    db.prepare(`INSERT INTO employee_offboarding_fences
      (salon_id,employee_id,end_date,business_date,status,created_at,updated_at)
      VALUES ('main','emp-1','2026-08-20','2026-08-25','offboarded','2026-08-25','2026-08-25')`).run(),
    'core_hr:offboarding_future_bookings_require_reassignment'
  );
  assert.equal(await db.prepare("SELECT employee_id FROM employee_offboarding_fences WHERE employee_id='emp-1'").first(),null);
  assert.equal((await db.prepare("SELECT employment_status FROM employee_employment WHERE employee_id='emp-1'").first()).employment_status,'active');
});

test('SQLite fence blocks a new booking after offboarding wins the write race', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db);
  await offboardHrEmployee(db,'main','emp-1',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  await expectRawCode(seedBooking(db,{id:'race-offboard-first',employeeId:'emp-1',bookingDate:'2026-08-26',status:'booked'}),'core_booking:employee_not_active');
  assert.equal(await db.prepare("SELECT id FROM bookings WHERE id='race-offboard-first'").first(),null);
});

test('SQLite fence blocks booking-item reassignment/reschedule to an offboarded employee', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db,'emp-1'); await seedEmployee(db,'emp-2');
  await seedBooking(db,{id:'booking-other',employeeId:'emp-2',bookingDate:'2026-08-26',status:'booked',parentStaff:false,itemStaff:true});
  await offboardHrEmployee(db,'main','emp-1',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  await expectRawCode(
    db.prepare("UPDATE booking_items SET staff_id='emp-1', booking_date='2026-08-26' WHERE id='item-booking-other'").run(),
    'core_booking:employee_not_active'
  );
  assert.equal((await db.prepare("SELECT staff_id FROM booking_items WHERE id='item-booking-other'").first()).staff_id,'emp-2');
});

test('offboarding endpoint authorizes employees.delete only; employees.manage alone is insufficient', async (t) => {
  const { mf, db, env } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db,'auth-target',{startDate:null});
  await seedActorAccount(db,{uid:'uid-stage11-admin',role:'admin'});
  const before = await lifecycleSnapshot(db,'auth-target');
  let response = await worker.fetch(req('/api/core/hr/employees/auth-target/offboard',{method:'POST',uid:'uid-stage11-admin',role:'admin',body:{endDate:'2000-01-01',reason:'auth test'}}),env);
  let body = await responseJson(response);
  assert.equal(response.status,403,JSON.stringify(body));
  assert.equal(body.error,'core_auth:missing_permission');
  assert.deepEqual(await lifecycleSnapshot(db,'auth-target'),before);

  await db.prepare(`INSERT INTO user_permissions
    (id,salon_id,user_id,permission_key,effect,created_at,updated_at)
    VALUES ('perm-stage11-delete','main','user-uid-stage11-admin','employees.delete','allow','2026-01-01','2026-01-01')`).run();
  response = await worker.fetch(req('/api/core/hr/employees/auth-target/offboard',{method:'POST',uid:'uid-stage11-admin',role:'admin',body:{endDate:'2000-01-01',reason:'auth test'}}),env);
  body = await responseJson(response);
  assert.equal(response.status,200,JSON.stringify(body));
  assert.equal(body.data.status,'inactive');
});

test('Core API returns structured future-booking blocker details and leaves lifecycle untouched', async (t) => {
  const { mf, db, env } = await setup(); t.after(() => mf.dispose());
  const today = riyadhToday(); const tomorrow = addDays(today,1); const endDate = addDays(today,-1);
  await seedEmployee(db,'api-target',{startDate:null}); await seedActorAccount(db,{uid:'uid-stage11-delete',role:'staff',permissions:['employees.delete']});
  await seedBooking(db,{id:'api-future-booking',employeeId:'api-target',bookingDate:tomorrow,status:'booked'});
  const before = await lifecycleSnapshot(db,'api-target');
  const response = await worker.fetch(req('/api/core/hr/employees/api-target/offboard',{method:'POST',uid:'uid-stage11-delete',role:'staff',body:{endDate,reason:'api blocker'}}),env);
  const body = await responseJson(response);
  assert.equal(response.status,409,JSON.stringify(body));
  assert.equal(body.error,'core_hr:offboarding_future_bookings_require_reassignment');
  assert.equal(body.details.count,1);
  assert.ok(body.details.bookingIds.includes('api-future-booking'));
  assert.deepEqual(await lifecycleSnapshot(db,'api-target'),before);
});

test('disabled Core employee account cannot authenticate while Firebase UID remains stored', async (t) => {
  const { mf, db, env } = await setup(); t.after(() => mf.dispose()); await seedEmployee(db,'auth-emp');
  const account = await seedAccount(db,'auth-emp');
  await offboardHrEmployee(db,'main','auth-emp',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  assert.equal((await db.prepare('SELECT firebase_uid FROM app_users WHERE id=?').bind(account.userId).first()).firebase_uid,account.uid);
  const response = await worker.fetch(req('/api/auth/me',{uid:account.uid,role:'staff'}),env);
  const body = await responseJson(response);
  assert.equal(response.status,403,JSON.stringify(body));
  assert.equal(body.error,'ACCOUNT_DISABLED');
});

test('backend rejects future endDate through Core API with structured business-date details and no mutation', async (t) => {
  const { mf, db, env } = await setup(); t.after(() => mf.dispose());
  const today = riyadhToday(); const tomorrow = addDays(today,1);
  await seedEmployee(db,'api-future-end',{startDate:null}); await seedActorAccount(db,{uid:'uid-stage11-future',role:'staff',permissions:['employees.delete']});
  const before = await lifecycleSnapshot(db,'api-future-end');
  const response = await worker.fetch(req('/api/core/hr/employees/api-future-end/offboard',{method:'POST',uid:'uid-stage11-future',role:'staff',body:{endDate:tomorrow,reason:'future'}}),env);
  const body = await responseJson(response);
  assert.equal(response.status,409,JSON.stringify(body));
  assert.equal(body.error,'core_hr:offboarding_future_end_date_not_supported');
  assert.equal(body.details.businessDate,today);
  assert.deepEqual(await lifecycleSnapshot(db,'api-future-end'),before);
});

// Principal Review v3 regressions: booking reactivation/parent-item invariants + rehire fence.
test('v3 invariant: cancelled parent booking cannot be reactivated for an offboarded employee', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'v3-status');
  await seedBooking(db,{id:'v3-status-booking',employeeId:'v3-status',bookingDate:'2026-08-26',status:'cancelled'});
  await offboardHrEmployee(db,'main','v3-status',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  await expectRawCode(
    db.prepare("UPDATE bookings SET status='confirmed' WHERE id='v3-status-booking'").run(),
    'core_booking:employee_not_active'
  );
  const booking = await db.prepare("SELECT status FROM bookings WHERE id='v3-status-booking'").first();
  const employment = await db.prepare("SELECT employment_status FROM employee_employment WHERE employee_id='v3-status'").first();
  const fence = await db.prepare("SELECT status FROM employee_offboarding_fences WHERE employee_id='v3-status'").first();
  assert.equal(booking.status,'cancelled');
  assert.equal(employment.employment_status,'inactive');
  assert.equal(fence.status,'offboarded');
});

test('v3 invariant: parent date move checks offboarded employee assigned only through booking_items', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'v3-item-date');
  await seedBooking(db,{id:'v3-item-date-booking',employeeId:'v3-item-date',bookingDate:'2026-08-19',status:'booked',parentStaff:false,itemStaff:true});
  await offboardHrEmployee(db,'main','v3-item-date',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  await expectRawCode(
    db.prepare("UPDATE bookings SET booking_date='2026-08-26' WHERE id='v3-item-date-booking'").run(),
    'core_booking:employee_not_active'
  );
  assert.equal((await db.prepare("SELECT booking_date FROM bookings WHERE id='v3-item-date-booking'").first()).booking_date,'2026-08-19');
});

test('v3 invariant: cancelled parent cannot restore operational status when only booking_item references offboarded employee', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'v3-item-status');
  await seedBooking(db,{id:'v3-item-status-booking',employeeId:'v3-item-status',bookingDate:'2026-08-19',status:'cancelled',parentStaff:false,itemStaff:true});
  await offboardHrEmployee(db,'main','v3-item-status',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  await expectRawCode(
    db.prepare("UPDATE bookings SET status='pending' WHERE id='v3-item-status-booking'").run(),
    'core_booking:employee_not_active'
  );
  assert.equal((await db.prepare("SELECT status FROM bookings WHERE id='v3-item-status-booking'").first()).status,'cancelled');
});

test('v3 invariant: multi-item parent transition fails when any one item references offboarded employee', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'v3-multi-off'); await seedEmployee(db,'v3-multi-active');
  await seedBooking(db,{id:'v3-multi-booking',employeeId:'v3-multi-active',bookingDate:'2026-08-19',status:'cancelled',parentStaff:false,itemStaff:true});
  await db.prepare(`INSERT INTO booking_items
    (id,booking_id,salon_id,service_id,service_name_snapshot,staff_id,quantity,unit_price_halalas,total_halalas,
     package_covered,duration_minutes,created_at,booking_date,start_time,end_time)
    VALUES ('item-v3-multi-off','v3-multi-booking','main','svc-test','Service','v3-multi-off',1,0,0,0,60,'2026-01-01','2026-08-19','11:00','12:00')`).run();
  await offboardHrEmployee(db,'main','v3-multi-off',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  await expectRawCode(
    db.prepare("UPDATE bookings SET status='confirmed' WHERE id='v3-multi-booking'").run(),
    'core_booking:employee_not_active'
  );
  assert.equal((await db.prepare("SELECT status FROM bookings WHERE id='v3-multi-booking'").first()).status,'cancelled');
});

test('v3 rehire guard: generic HR reactivation is rejected and every offboarding projection stays closed', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'v3-rehire'); await seedAccount(db,'v3-rehire'); await seedSchedules(db,'v3-rehire');
  await offboardHrEmployee(db,'main','v3-rehire',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  const before = await lifecycleSnapshot(db,'v3-rehire');
  const accountBefore = await db.prepare("SELECT status,firebase_uid FROM app_users WHERE id='user-v3-rehire'").first();
  await expectCode(
    upsertHrEmployee(db,'main',{id:'v3-rehire',status:'active',employment:{employmentStatus:'active'}},actor),
    'core_hr:employee_rehire_requires_lifecycle_operation'
  );
  assert.deepEqual(await lifecycleSnapshot(db,'v3-rehire'),before);
  const accountAfter = await db.prepare("SELECT status,firebase_uid FROM app_users WHERE id='user-v3-rehire'").first();
  assert.deepEqual(accountAfter,accountBefore);
  assert.equal(accountAfter.status,'disabled');
  assert.equal((await db.prepare("SELECT link_status FROM user_employee_links WHERE employee_id='v3-rehire'").first()).link_status,'unlinked');
  assert.equal((await db.prepare("SELECT status FROM employee_offboarding_fences WHERE employee_id='v3-rehire'").first()).status,'offboarded');
});

test('v3 rehire guard: ordinary update to inactive offboarded history remains allowed without reactivation', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'v3-history'); await seedAccount(db,'v3-history');
  await offboardHrEmployee(db,'main','v3-history',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  const updated = await upsertHrEmployee(db,'main',{id:'v3-history',name:'Historical record renamed'},actor);
  assert.equal(updated.name,'Historical record renamed');
  assert.equal(updated.status,'inactive');
  assert.equal(updated.employment.employment_status,'inactive');
  const staff = await db.prepare("SELECT active,show_on_booking,employment_status FROM staff WHERE id='v3-history'").first();
  assert.deepEqual([staff.active,staff.show_on_booking,staff.employment_status],[0,0,'inactive']);
  assert.equal((await db.prepare("SELECT status FROM app_users WHERE id='user-v3-history'").first()).status,'disabled');
  assert.equal((await db.prepare("SELECT link_status FROM user_employee_links WHERE employee_id='v3-history'").first()).link_status,'unlinked');
  assert.equal((await db.prepare("SELECT status FROM employee_offboarding_fences WHERE employee_id='v3-history'").first()).status,'offboarded');
});

// Principal Review v4 hardening: close remaining cross-projection bypasses.
test('v4 invariant: booking_item cannot be reparented unchanged from finalized history into an operational parent after offboarding', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'v4-reparent'); await seedEmployee(db,'v4-other');
  await seedBooking(db,{id:'v4-old-parent',employeeId:'v4-reparent',bookingDate:'2026-08-19',status:'cancelled',parentStaff:false,itemStaff:true});
  await seedBooking(db,{id:'v4-live-parent',employeeId:'v4-other',bookingDate:'2026-08-26',status:'booked',parentStaff:false,itemStaff:false});
  await offboardHrEmployee(db,'main','v4-reparent',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  await expectRawCode(
    db.prepare("UPDATE booking_items SET booking_id='v4-live-parent' WHERE id='item-v4-old-parent'").run(),
    'core_booking:employee_not_active'
  );
  const item = await db.prepare("SELECT booking_id,staff_id FROM booking_items WHERE id='item-v4-old-parent'").first();
  assert.deepEqual([item.booking_id,item.staff_id],['v4-old-parent','v4-reparent']);
});

test('v4 invariant: parent identity cannot detach a fenced booking_item before later status restoration', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'v4-parent-id');
  await seedBooking(db,{id:'v4-parent-id-booking',employeeId:'v4-parent-id',bookingDate:'2026-08-19',status:'cancelled',parentStaff:false,itemStaff:true});
  await offboardHrEmployee(db,'main','v4-parent-id',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  await expectRawCode(
    db.prepare("UPDATE bookings SET id='v4-parent-id-detached' WHERE id='v4-parent-id-booking'").run(),
    'core_booking:employee_not_active'
  );
  assert.ok(await db.prepare("SELECT id FROM bookings WHERE id='v4-parent-id-booking'").first());
  assert.equal(await db.prepare("SELECT id FROM bookings WHERE id='v4-parent-id-detached'").first(),null);
});

test('v4 rehire guard: generic HR save cannot reopen only the staff booking projection', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'v4-staff-projection'); await seedAccount(db,'v4-staff-projection');
  await offboardHrEmployee(db,'main','v4-staff-projection',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  const before = await lifecycleSnapshot(db,'v4-staff-projection');
  await expectCode(
    upsertHrEmployee(db,'main',{id:'v4-staff-projection',bookingStaff:{active:true,showOnBooking:true,employmentStatus:'active'}},actor),
    'core_hr:employee_rehire_requires_lifecycle_operation'
  );
  assert.deepEqual(await lifecycleSnapshot(db,'v4-staff-projection'),before);
  const account = await db.prepare("SELECT status FROM app_users WHERE id='user-v4-staff-projection'").first();
  assert.equal(account.status,'disabled');
});

test('v4 rehire guard: generic inactive historical save cannot rewrite offboarding lifecycle dates', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'v4-dates'); await seedAccount(db,'v4-dates');
  await offboardHrEmployee(db,'main','v4-dates',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  const before = await lifecycleSnapshot(db,'v4-dates');
  await expectCode(
    upsertHrEmployee(db,'main',{id:'v4-dates',employment:{startDate:'2026-02-01',employmentStatus:'inactive'}},actor),
    'core_hr:offboarding_lifecycle_fields_locked'
  );
  assert.deepEqual(await lifecycleSnapshot(db,'v4-dates'),before);
  await expectCode(
    upsertHrEmployee(db,'main',{id:'v4-dates',employment:{endDate:'2026-08-19',employmentStatus:'inactive'}},actor),
    'core_hr:offboarding_lifecycle_fields_locked'
  );
  assert.deepEqual(await lifecycleSnapshot(db,'v4-dates'),before);
});

test('v4 invariant: durable offboarding fence cannot be deleted, re-keyed, or have end_date rewritten', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'v4-fence');
  await offboardHrEmployee(db,'main','v4-fence',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  for (const sql of [
    "DELETE FROM employee_offboarding_fences WHERE employee_id='v4-fence'",
    "UPDATE employee_offboarding_fences SET employee_id='v4-fence-moved' WHERE employee_id='v4-fence'",
    "UPDATE employee_offboarding_fences SET end_date='2026-08-19' WHERE employee_id='v4-fence'",
  ]) {
    await expectRawCode(db.prepare(sql).run(),'core_hr:offboarding_fence_history_immutable');
  }
  const fence = await db.prepare("SELECT employee_id,end_date,status FROM employee_offboarding_fences WHERE employee_id='v4-fence'").first();
  assert.deepEqual([fence.employee_id,fence.end_date,fence.status],['v4-fence','2026-08-20','offboarded']);
});

// Principal Review v6 hardening: D1 protects all HR operational projections after the fence exists.
test('v6 invariant: canonical offboarding transaction passes HR projection triggers', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'v6-canonical');
  const result = await offboardHrEmployee(db,'main','v6-canonical',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  assert.equal(result.idempotent,false);
  const snapshot = await lifecycleSnapshot(db,'v6-canonical');
  assert.equal(snapshot.fence.status,'offboarded');
  assert.deepEqual(
    [snapshot.profile.status,snapshot.employment.employment_status,snapshot.employment.end_date,snapshot.staff.active,snapshot.staff.show_on_booking,snapshot.staff.employment_status],
    ['inactive','inactive','2026-08-20',0,0,'inactive']
  );
});

test('v6 invariant: D1 rejects stale HR operational projection writes after offboarding commits', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'v6-sqlite-hr');
  await offboardHrEmployee(db,'main','v6-sqlite-hr',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  const before = await lifecycleSnapshot(db,'v6-sqlite-hr');

  await expectRawCode(
    db.batch([
      db.prepare("UPDATE employee_profiles SET status='active' WHERE salon_id='main' AND id='v6-sqlite-hr'"),
      db.prepare("UPDATE employee_employment SET employment_status='active', end_date=NULL WHERE salon_id='main' AND employee_id='v6-sqlite-hr'"),
      db.prepare("UPDATE staff SET active=1, show_on_booking=1, employment_status='active' WHERE salon_id='main' AND id='v6-sqlite-hr'"),
    ]),
    'core_hr:employee_rehire_requires_lifecycle_operation'
  );
  assert.deepEqual(await lifecycleSnapshot(db,'v6-sqlite-hr'),before);

  for (const sql of [
    "UPDATE employee_profiles SET status='active' WHERE salon_id='main' AND id='v6-sqlite-hr'",
    "UPDATE employee_employment SET employment_status='active' WHERE salon_id='main' AND employee_id='v6-sqlite-hr'",
    "UPDATE employee_employment SET end_date=NULL WHERE salon_id='main' AND employee_id='v6-sqlite-hr'",
    "UPDATE employee_employment SET end_date='2026-08-19' WHERE salon_id='main' AND employee_id='v6-sqlite-hr'",
    "UPDATE staff SET active=1 WHERE salon_id='main' AND id='v6-sqlite-hr'",
    "UPDATE staff SET show_on_booking=1 WHERE salon_id='main' AND id='v6-sqlite-hr'",
    "UPDATE staff SET employment_status='active' WHERE salon_id='main' AND id='v6-sqlite-hr'",
  ]) {
    await expectRawCode(db.prepare(sql).run(),'core_hr:employee_rehire_requires_lifecycle_operation');
  }

  await db.prepare("UPDATE employee_profiles SET name='Historical Employee', status='inactive' WHERE salon_id='main' AND id='v6-sqlite-hr'").run();
  await db.prepare("UPDATE employee_employment SET admin_notes='history edit', employment_status='inactive', end_date='2026-08-20' WHERE salon_id='main' AND employee_id='v6-sqlite-hr'").run();
  await db.prepare("UPDATE staff SET name='Historical Employee', active=0, show_on_booking=0, employment_status='inactive' WHERE salon_id='main' AND id='v6-sqlite-hr'").run();
  const after = await lifecycleSnapshot(db,'v6-sqlite-hr');
  assert.deepEqual(
    [after.profile.status,after.profile.updated_at,after.employment.employment_status,after.employment.end_date,after.staff.active,after.staff.show_on_booking,after.staff.employment_status],
    ['inactive',before.profile.updated_at,'inactive','2026-08-20',0,0,'inactive']
  );
});

test('v6 invariant: D1 rehire trigger errors normalize to structured 409', () => {
  const normalized = normalizeError(
    new Error('D1_ERROR: constraint failed: core_hr:employee_rehire_requires_lifecycle_operation')
  );
  assert.equal(normalized.status,409);
  assert.equal(normalized.code,'core_hr:employee_rehire_requires_lifecycle_operation');
});

// Principal Review v5 regressions: canonical STATUS must not be masked by stale completed_at metadata.
test('v5 invariant: completed with completed_at non-NULL cannot restore any operational status after offboarding', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'v5-completed-confirmed');
  await seedBooking(db,{
    id:'v5-completed-confirmed-booking',
    employeeId:'v5-completed-confirmed',
    bookingDate:'2026-08-19',
    status:'completed',
    completedAt:'2026-08-19T11:00:00.000Z',
  });
  await offboardHrEmployee(db,'main','v5-completed-confirmed',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  for (const targetStatus of ['confirmed','pending','booked']) {
    await expectRawCode(
      db.prepare(`UPDATE bookings SET status='${targetStatus}' WHERE id='v5-completed-confirmed-booking'`).run(),
      'core_booking:employee_not_active'
    );
  }
  const row = await db.prepare("SELECT status,completed_at FROM bookings WHERE id='v5-completed-confirmed-booking'").first();
  assert.equal(row.status,'completed');
  assert.equal(row.completed_at,'2026-08-19T11:00:00.000Z');
});

test('v5 invariant: item-only offboarded assignment cannot restore completed parent to operational status', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'v5-item-only');
  await seedBooking(db,{
    id:'v5-item-only-booking',
    employeeId:'v5-item-only',
    bookingDate:'2026-08-19',
    status:'completed',
    completedAt:'2026-08-19T11:00:00.000Z',
    parentStaff:false,
    itemStaff:true,
  });
  await offboardHrEmployee(db,'main','v5-item-only',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  await expectRawCode(
    db.prepare("UPDATE bookings SET status='confirmed' WHERE id='v5-item-only-booking'").run(),
    'core_booking:employee_not_active'
  );
  assert.equal((await db.prepare("SELECT status FROM bookings WHERE id='v5-item-only-booking'").first()).status,'completed');
});

test('v5 invariant: completed booking may receive harmless finalized metadata correction', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'v5-history');
  await seedBooking(db,{
    id:'v5-history-booking',
    employeeId:'v5-history',
    bookingDate:'2026-08-19',
    status:'completed',
    completedAt:'2026-08-19T11:00:00.000Z',
  });
  await offboardHrEmployee(db,'main','v5-history',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  await db.prepare(
    "UPDATE bookings SET completed_at='2026-08-19T11:05:00.000Z' WHERE id='v5-history-booking'"
  ).run();
  const row = await db.prepare("SELECT status,completed_at FROM bookings WHERE id='v5-history-booking'").first();
  assert.equal(row.status,'completed');
  assert.equal(row.completed_at,'2026-08-19T11:05:00.000Z');
});

test('v5 invariant: completed to confirmed is rejected while completed_at remains unchanged', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'v5-stale-ts');
  await seedBooking(db,{
    id:'v5-stale-ts-booking',
    employeeId:'v5-stale-ts',
    bookingDate:'2026-08-19',
    status:'completed',
    completedAt:'2026-08-19T11:00:00.000Z',
  });
  await offboardHrEmployee(db,'main','v5-stale-ts',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  await expectRawCode(
    db.prepare("UPDATE bookings SET status='confirmed' WHERE id='v5-stale-ts-booking'").run(),
    'core_booking:employee_not_active'
  );
  const row = await db.prepare("SELECT status,completed_at FROM bookings WHERE id='v5-stale-ts-booking'").first();
  assert.deepEqual([row.status,row.completed_at],['completed','2026-08-19T11:00:00.000Z']);
});

test('v5 invariant: completed to confirmed is rejected when completed_at is cleared in same update', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'v5-clear-ts');
  await seedBooking(db,{
    id:'v5-clear-ts-booking',
    employeeId:'v5-clear-ts',
    bookingDate:'2026-08-19',
    status:'completed',
    completedAt:'2026-08-19T11:00:00.000Z',
  });
  await offboardHrEmployee(db,'main','v5-clear-ts',{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
  await expectRawCode(
    db.prepare("UPDATE bookings SET status='confirmed', completed_at=NULL WHERE id='v5-clear-ts-booking'").run(),
    'core_booking:employee_not_active'
  );
  const row = await db.prepare("SELECT status,completed_at FROM bookings WHERE id='v5-clear-ts-booking'").first();
  assert.deepEqual([row.status,row.completed_at],['completed','2026-08-19T11:00:00.000Z']);
});

test('v5 invariant: cancelled and rejected status restoration protections remain enforced', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  for (const [suffix,status,target] of [
    ['cancelled','cancelled','pending'],
    ['rejected','rejected','booked'],
  ]) {
    const employeeId = `v5-${suffix}`;
    const bookingId = `v5-${suffix}-booking`;
    await seedEmployee(db,employeeId);
    await seedBooking(db,{id:bookingId,employeeId,bookingDate:'2026-08-19',status});
    await offboardHrEmployee(db,'main',employeeId,{endDate:'2026-08-20',reason:'left'},actor,OFFBOARD_OPTIONS);
    await expectRawCode(
      db.prepare(`UPDATE bookings SET status='${target}' WHERE id='${bookingId}'`).run(),
      'core_booking:employee_not_active'
    );
    assert.equal((await db.prepare('SELECT status FROM bookings WHERE id=?').bind(bookingId).first()).status,status);
  }
});


test('multi-service offboarding reports the exact blocking service and safely clears only corrected attribution', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db, 'emp-samira');
  await seedEmployee(db, 'emp-actual');
  await seedBooking(db, {
    id: 'multi-10627', employeeId: 'emp-samira', bookingDate: '2026-08-21',
    status: 'completed', completedAt: '2026-08-21T11:00:00Z',
    parentStaff: false, itemStaff: true,
  });
  await db.prepare(`INSERT INTO booking_items
    (id,booking_id,salon_id,service_id,service_name_snapshot,staff_id,quantity,unit_price_halalas,total_halalas,
     package_covered,duration_minutes,created_at,booking_date,start_time,end_time)
    VALUES ('item-eyeliner','multi-10627','main','svc-test','Eyeliner','emp-actual',1,0,0,0,60,'2026-08-21','2026-08-21','09:00','10:00')`).run();
  const old = await lifecycleSnapshot(db,'emp-samira');
  await assert.rejects(
    offboardHrEmployee(db,'main','emp-samira',{endDate:'2026-08-20',reason:'contract ended'},actor,OFFBOARD_OPTIONS),
    error => error?.code === 'core_hr:offboarding_post_end_date_activity_conflict' &&
      error?.details?.count === 1 &&
      error?.details?.conflicts?.some(row => row.bookingItemId === 'item-multi-10627' &&
        row.source === 'service_item' && row.serviceName === 'Service')
  );
  assert.deepEqual(await lifecycleSnapshot(db,'emp-samira'),old);
  const corrected = await correctCompletedBookingItemStaff(db, 'main', 'multi-10627', {
    bookingItemId: 'item-multi-10627', expectedStaffId: 'emp-samira',
    staffId: 'emp-actual', reason: 'Wrong specialist captured at reception',
  }, actor);
  assert.equal(corrected.unchanged,false);
  assert.equal((await db.prepare("SELECT staff_id FROM booking_items WHERE id='item-multi-10627'").first()).staff_id,'emp-actual');
  assert.equal((await db.prepare("SELECT staff_id FROM booking_items WHERE id='item-eyeliner'").first()).staff_id,'emp-actual');
  const logs = await db.prepare("SELECT before_json, after_json FROM audit_logs WHERE salon_id='main' AND action='booking_item_staff_attribution_corrected'").all();
  assert.equal(logs.results.length,1);
  assert.equal(JSON.parse(logs.results[0].before_json).staffId,'emp-samira');
  assert.equal(JSON.parse(logs.results[0].after_json).staffId,'emp-actual');
  await offboardHrEmployee(db,'main','emp-samira',{endDate:'2026-08-20',reason:'contract ended'},actor,OFFBOARD_OPTIONS);
  assert.equal((await db.prepare("SELECT end_date FROM employee_employment WHERE employee_id='emp-samira'").first()).end_date,'2026-08-20');
});

test('historical attribution correction is idempotent, CAS-protected and does not touch finance', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db, 'emp-before');
  await seedEmployee(db, 'emp-after');
  await seedBooking(db,{id:'historical-cas',employeeId:'emp-before',bookingDate:'2026-08-21',status:'completed',
    completedAt:'2026-08-21T11:00:00Z',parentStaff:false,itemStaff:true});
  const input = { bookingItemId:'item-historical-cas',expectedStaffId:'emp-before',
    staffId:'emp-after',reason:'Reviewed original service delivery records' };
  const beforeMoney = {};
  for (const table of ['payments','income_entries','invoices','refunds']) {
    beforeMoney[table] = (await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first()).n;
  }
  await correctCompletedBookingItemStaff(db,'main','historical-cas',input,actor);
  const replay = await correctCompletedBookingItemStaff(db,'main','historical-cas',input,actor);
  assert.equal(replay.unchanged,true);
  await expectCode(correctCompletedBookingItemStaff(db,'main','historical-cas',
    {...input,staffId:'emp-before'},actor),'core_booking_item:concurrent_staff_change');
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action='booking_item_staff_attribution_corrected'").first()).n,1);
  for(const table of ['payments','income_entries','invoices','refunds']) {
    assert.equal((await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first()).n,beforeMoney[table],table);
  }
});

test('historical attribution correction rejects fake staff, out-of-period dates and missing actor', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'emp-old');
  await seedEmployee(db,'emp-ended',{endDate:'2026-08-20'});
  await seedBooking(db,{id:'protected-attribution',employeeId:'emp-old',bookingDate:'2026-08-21',
    status:'completed',completedAt:'2026-08-21T11:00:00Z',parentStaff:false,itemStaff:true});
  const input={bookingItemId:'item-protected-attribution',expectedStaffId:'emp-old',
    staffId:'emp-ended',reason:'Reviewed source and verified work log'};
  await expectCode(correctCompletedBookingItemStaff(db,'main','protected-attribution',input,actor),
    'core_booking_item:target_not_employed_on_service_date');
  await expectCode(correctCompletedBookingItemStaff(db,'main','protected-attribution',
    {...input,staffId:'nonexistent'},actor),'core_booking_item:target_staff_not_found');
  await expectCode(correctCompletedBookingItemStaff(db,'main','protected-attribution',
    {...input,staffId:encodeURIComponent('emp-ended')},actor),'core_booking_item:target_not_employed_on_service_date');
  await expectCode(correctCompletedBookingItemStaff(db,'main','protected-attribution',
    {...input,staffId:'%2565mp-ended'},actor),'core_booking_item:noncanonical_staff_identity_requires_review');
  await expectCode(correctCompletedBookingItemStaff(db,'other-salon','protected-attribution',input,actor),
    'core_booking:not_found');
  await expectCode(correctCompletedBookingItemStaff(db,'main','protected-attribution',
    {...input,staffId:'emp-old'},{}),'core_booking_item:authenticated_actor_required');
  assert.equal((await db.prepare("SELECT staff_id FROM booking_items WHERE id='item-protected-attribution'").first()).staff_id,'emp-old');
});


test('approved payroll or closed financial day refuses retroactive staff rewrite', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'emp-from');
  await seedEmployee(db,'emp-to');
  await seedBooking(db,{id:'locked-rewrite',employeeId:'emp-from',bookingDate:'2026-08-21',
    status:'completed',completedAt:'2026-08-21T11:00:00Z',parentStaff:false,itemStaff:true});
  const correction={bookingItemId:'item-locked-rewrite', expectedStaffId:'emp-from',
    staffId:'emp-to', reason:'Corrected against signed specialist shift record'};
  await db.prepare(`INSERT INTO day_audit_closings
    (id,salon_id,audit_date,total_halalas,cash_halalas,card_halalas,transfer_halalas,
     manual_cash_halalas,cash_diff_halalas,closed_at,created_at)
    VALUES ('closing-test','main','2026-08-21',0,0,0,0,0,0,'2026-08-22','2026-08-22')`).run();
  await expectCode(correctCompletedBookingItemStaff(db,'main','locked-rewrite',correction,actor),
    'core_booking_item:closed_financial_day_requires_review');
  assert.equal((await db.prepare("SELECT staff_id FROM booking_items WHERE id='item-locked-rewrite'").first()).staff_id,'emp-from');
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action='booking_item_staff_attribution_corrected'").first()).n,0);
});


test('item-level historical correction API requires admin plus both booking and HR permissions', async (t) => {
  const { mf, db, env } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'emp-original');
  await seedEmployee(db,'emp-verified');
  await seedBooking(db,{id:'api-correction',employeeId:'emp-original',bookingDate:'2026-08-21',
    status:'completed',completedAt:'2026-08-21T11:00:00Z',parentStaff:false,itemStaff:true});
  const route='/api/core/bookings/api-correction/items/item-api-correction/staff-correction';
  const payload={expectedStaffId:'emp-original',staffId:'emp-verified',reason:'Confirmed using original shift log'};
  await seedActorAccount(db,{uid:'uid-corr-no-hr',role:'admin',permissions:['bookings.update']});
  // Admin role normally inherits HR management. A direct Core D1 deny must
  // override that fallback before historical attribution can be mutated.
  await db.prepare("INSERT INTO user_permissions (id,salon_id,user_id,permission_key,effect,created_at,updated_at) VALUES ('deny-correction-hr','main','user-uid-corr-no-hr','employees.manage','deny','2026-01-01','2026-01-01')").run();
  let response=await worker.fetch(req(route,{method:'POST',uid:'uid-corr-no-hr',role:'admin',body:payload}),env);
  assert.equal(response.status,403,JSON.stringify(await responseJson(response)));

  await seedActorAccount(db,{uid:'uid-corr-reception',role:'reception',permissions:['bookings.update','employees.manage']});
  response=await worker.fetch(req(route,{method:'POST',uid:'uid-corr-reception',role:'reception',body:payload}),env);
  assert.equal(response.status,403,JSON.stringify(await responseJson(response)));

  await seedActorAccount(db,{uid:'uid-corr-admin',role:'admin',permissions:['bookings.update','employees.manage']});
  response=await worker.fetch(req(route,{method:'POST',uid:'uid-corr-admin',role:'admin',body:payload}),env);
  const result=await responseJson(response);
  assert.equal(response.status,200,JSON.stringify(result));
  assert.equal((await db.prepare("SELECT staff_id FROM booking_items WHERE id='item-api-correction'").first()).staff_id,'emp-verified');
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action='booking_item_staff_attribution_corrected'").first()).n,1);
});

test('historical staff picker is tenant scoped, employment-date eligible, read-only and hides encoded legacy identities', async (t) => {
  const { mf, db, env } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db, 'candidate-recorded');
  await seedEmployee(db, 'candidate-eligible', { staffActive: 0, endDate: '2026-08-22' });
  await seedEmployee(db, 'candidate-future', { startDate: '2026-08-22' });
  await seedEmployee(db, 'candidate-ended', { endDate: '2026-08-20' });
  await seedEmployee(db, 'candidate-%D8%AF%D9%8A%D9%86%D8%A7%D8%B1');
  await seedBooking(db, { id: 'picker-10627', employeeId: 'candidate-recorded', bookingDate: '2026-08-21',
    status: 'completed', completedAt: '2026-08-21T11:00:00Z', parentStaff: false, itemStaff: true });

  const itemId = 'item-picker-10627';
  const result = await listBookingItemStaffCorrectionCandidates(db, 'main', 'picker-10627', itemId);
  assert.equal(result.serviceDate, '2026-08-21');
  assert.deepEqual(result.candidates.map(row => row.id).sort(), ['candidate-eligible', 'candidate-recorded']);
  assert.equal(result.excludedLegacyIdentityCount, 1);
  await assert.rejects(
    listBookingItemStaffCorrectionCandidates(db, 'other-salon', 'picker-10627', itemId),
    error => error?.status === 404
  );
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action='booking_item_staff_attribution_corrected'").first()).n, 0);

  const route = `/api/core/bookings/picker-10627/items/${itemId}/staff-correction/candidates`;
  await seedActorAccount(db, { uid: 'uid-picker-reception', role: 'reception', permissions: ['bookings.update', 'employees.manage'] });
  let response = await worker.fetch(req(route, { uid: 'uid-picker-reception', role: 'reception' }), env);
  assert.equal(response.status, 403);
  await seedActorAccount(db, { uid: 'uid-picker-no-hr', role: 'admin', permissions: ['bookings.update'] });
  await db.prepare("INSERT INTO user_permissions (id,salon_id,user_id,permission_key,effect,created_at,updated_at) VALUES ('deny-picker-hr','main','user-uid-picker-no-hr','employees.manage','deny','2026-01-01','2026-01-01')").run();
  response = await worker.fetch(req(route, { uid: 'uid-picker-no-hr', role: 'admin' }), env);
  assert.equal(response.status, 403);
  await seedActorAccount(db, { uid: 'uid-picker-admin', role: 'admin', permissions: ['bookings.update', 'employees.manage'] });
  response = await worker.fetch(req(route, { uid: 'uid-picker-admin', role: 'admin' }), env);
  const body = await responseJson(response);
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.deepEqual(body.data.candidates.map(row => row.id).sort(), ['candidate-eligible', 'candidate-recorded']);
});


test('historical correction reconciles only its own target ledger row and audits the transfer', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'target-from');
  await seedEmployee(db,'target-to');
  await seedBooking(db,{id:'target-guard-booking',employeeId:'target-from',bookingDate:'2026-08-21',
    status:'completed',completedAt:'2026-08-21T11:00:00Z',parentStaff:false,itemStaff:true});
  await db.prepare(`INSERT INTO employee_target_ledger
    (id,salon_id,employee_id,booking_id,booking_item_id,transaction_type,
     source_reference,performed_at,eligible_amount,details_json,created_at,updated_at)
    VALUES ('target-ledger-test','main','target-from','target-guard-booking','item-target-guard-booking',
      'service_completed','service:item-target-guard-booking','2026-08-21',15000,
      '{"rawEmployeeId":"target-from","bookingItemStaffId":"target-from"}','2026-08-21','2026-08-21')`).run();
  await db.prepare(`INSERT INTO employee_target_ledger
    (id,salon_id,employee_id,booking_id,booking_item_id,transaction_type,
     source_reference,performed_at,eligible_amount,created_at,updated_at)
    VALUES ('unrelated-ledger','main','different-employee','target-guard-booking','unrelated-item',
      'service_completed','service:unrelated-item','2026-08-21',3000,'2026-08-21','2026-08-21')`).run();

  const result = await correctCompletedBookingItemStaff(db,'main','target-guard-booking',{
    bookingItemId:'item-target-guard-booking',expectedStaffId:'target-from',
    staffId:'target-to',reason:'Confirmed performer with signed shift proof',
  },actor);
  assert.equal(result.targetLedgerReconciled,true);
  assert.equal((await db.prepare("SELECT staff_id FROM booking_items WHERE id='item-target-guard-booking'").first()).staff_id,'target-to');
  const ledger = await db.prepare("SELECT employee_id, eligible_amount, details_json FROM employee_target_ledger WHERE id='target-ledger-test'").first();
  assert.equal(ledger.employee_id,'target-to');
  assert.equal(ledger.eligible_amount,15000);
  assert.equal(JSON.parse(ledger.details_json).bookingItemStaffId,'target-to');
  assert.equal((await db.prepare("SELECT employee_id FROM employee_target_ledger WHERE id='unrelated-ledger'").first()).employee_id,'different-employee');
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action='booking_item_staff_attribution_corrected'").first()).n,1);
});

test('historical target correction refuses stale or approved bonus snapshots', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'snapshot-from');
  await seedEmployee(db,'snapshot-to');
  await seedBooking(db,{id:'snapshot-booking',employeeId:'snapshot-from',bookingDate:'2026-08-21',
    status:'completed',completedAt:'2026-08-21T11:00:00Z',parentStaff:false,itemStaff:true});
  await db.prepare(`INSERT INTO employee_target_ledger
    (id,salon_id,employee_id,booking_id,booking_item_id,transaction_type,
     source_reference,performed_at,created_at,updated_at)
    VALUES ('snapshot-ledger','main','snapshot-from','snapshot-booking','item-snapshot-booking',
      'service_completed','service:item-snapshot-booking','2026-08-21','2026-08-21','2026-08-21')`).run();
  await db.prepare(`INSERT INTO employee_target_period_summaries
    (id,salon_id,employee_id,period_start,period_end,status,created_at,updated_at)
    VALUES ('snapshot-test','main','snapshot-from','2026-08-01','2026-08-31','open','2026-08-22','2026-08-22')`).run();
  await expectCode(correctCompletedBookingItemStaff(db,'main','snapshot-booking',{
    bookingItemId:'item-snapshot-booking',expectedStaffId:'snapshot-from',
    staffId:'snapshot-to',reason:'Confirmed actual service provider for correction',
  },actor),'core_booking_item:target_summary_requires_review');
  assert.equal((await db.prepare("SELECT staff_id FROM booking_items WHERE id='item-snapshot-booking'").first()).staff_id,'snapshot-from');
  assert.equal((await db.prepare("SELECT employee_id FROM employee_target_ledger WHERE id='snapshot-ledger'").first()).employee_id,'snapshot-from');
});



test('draft payroll and zero-bonus snapshots reconcile a 150 SAR specialist transfer, preserving carryover', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db, 'draft-from');
  await seedEmployee(db, 'draft-to');
  await seedBooking(db, { id:'draft-target-booking', employeeId:'draft-from',
    bookingDate:'2026-08-21', status:'completed',
    completedAt:'2026-08-21T11:00:00Z', parentStaff:false, itemStaff:true });
  const now = '2026-08-22T12:00:00Z';
  await db.prepare("UPDATE booking_items SET total_halalas = 15000, unit_price_halalas = 15000 WHERE id = 'item-draft-target-booking'").run();
  await db.prepare(`INSERT INTO invoices
    (id,salon_id,booking_id,client_id,invoice_number,subtotal_halalas,discount_halalas,
     total_halalas,paid_halalas,status,issued_at,created_at,updated_at)
    VALUES ('draft-target-invoice','main','draft-target-booking','client-test','INV-DRAFT',15000,0,
      15000,15000,'paid',?,?,?)`).bind(now,now,now).run();
  await db.prepare(`INSERT INTO payroll_periods
    (id,salon_id,payroll_month,month_start,month_end,status,created_at,updated_at)
    VALUES ('draft-target-period','main','2026-08','2026-08-01','2026-08-31','open',?,?)`).bind(now,now).run();
  await db.prepare(`INSERT INTO employee_target_ledger
    (id,salon_id,employee_id,booking_id,booking_item_id,transaction_type,
     eligible_amount,source_reference,performed_at,payroll_period_id,created_at,updated_at)
    VALUES ('draft-target-ledger','main','draft-from','draft-target-booking',
      'item-draft-target-booking','service_completed',15000,'service:item-draft-target-booking',
      '2026-08-21T10:00:00','draft-target-period',?,?)`).bind(now,now).run();
  const carryover = JSON.stringify([{ sourceType:'payroll_carryover', amountHalalas:61100 }]);
  await db.prepare(`INSERT INTO payroll_entries
    (id,salon_id,employee_id,payroll_month,status,additions_json,manual_additions_halalas,
     gross_salary_halalas,final_salary_halalas,net_salary_halalas,created_at,updated_at)
    VALUES ('draft-target-payroll','main','draft-to','2026-08','draft',?,61100,
      361100,334662,334662,?,?)`).bind(carryover,now,now).run();
  await db.prepare(`INSERT INTO employee_target_period_summaries
    (id,salon_id,employee_id,payroll_period_id,payroll_month,period_start,period_end,
     total_eligible_services,net_target_amount,earned_bonus_amount,status,payroll_entry_id,created_at,updated_at)
    VALUES ('draft-from-summary','main','draft-from','draft-target-period','2026-08','2026-08-01','2026-08-31',
      15000,15000,0,'open',NULL,?,?)`).bind(now,now).run();
  await db.prepare(`INSERT INTO employee_target_period_summaries
    (id,salon_id,employee_id,payroll_period_id,payroll_month,period_start,period_end,
     total_eligible_services,net_target_amount,earned_bonus_amount,status,payroll_entry_id,created_at,updated_at)
    VALUES ('draft-to-summary','main','draft-to','draft-target-period','2026-08','2026-08-01','2026-08-31',
      0,0,0,'posted_to_payroll','draft-target-payroll',?,?)`).bind(now,now).run();

  const changed = await correctCompletedBookingItemStaff(db,'main','draft-target-booking',{
    bookingItemId:'item-draft-target-booking',expectedStaffId:'draft-from',
    staffId:'draft-to',reason:'Verified actual specialist from service record',
  },actor);
  assert.equal(changed.targetSummariesReconciled,2);
  assert.equal((await db.prepare("SELECT staff_id FROM booking_items WHERE id='item-draft-target-booking'").first()).staff_id,'draft-to');
  assert.equal((await db.prepare("SELECT employee_id FROM employee_target_ledger WHERE id='draft-target-ledger'").first()).employee_id,'draft-to');
  const sums = (await db.prepare("SELECT employee_id,net_target_amount,earned_bonus_amount,status FROM employee_target_period_summaries WHERE payroll_period_id='draft-target-period' ORDER BY employee_id").all()).results;
  assert.deepEqual(sums.map(x=>[x.employee_id,x.net_target_amount,x.earned_bonus_amount,x.status]),[
    ['draft-from',0,0,'open'],['draft-to',15000,0,'posted_to_payroll'],
  ]);
  const payroll = await db.prepare("SELECT additions_json,manual_additions_halalas,net_salary_halalas,status FROM payroll_entries WHERE id='draft-target-payroll'").first();
  assert.equal(payroll.additions_json,carryover);
  assert.equal(payroll.manual_additions_halalas,61100);
  assert.equal(payroll.net_salary_halalas,334662);
  assert.equal(payroll.status,'draft');
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action='booking_item_staff_attribution_corrected'").first()).n,1);
});

test('canonical target identity bonus snapshot prevents alias staff transfer', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db,'alias-from');
  await seedEmployee(db,'alias-to');
  await seedEmployee(db,'canonical-destination');
  // Legacy staff alias: staff has no matching canonical employee_profile ID.
  // If alias-to retained its own profile, the target index legitimately maps
  // that ID to itself and no canonical-alias condition is being exercised.
  await db.prepare("DELETE FROM employee_profiles WHERE salon_id = 'main' AND id = 'alias-to'").run();
  await db.prepare("UPDATE staff SET firebase_uid = 'firebase-canonical-destination' WHERE salon_id = 'main' AND id = 'alias-to'").run();
  await seedBooking(db,{id:'alias-target-booking',employeeId:'alias-from',bookingDate:'2026-08-21',
    status:'completed',completedAt:'2026-08-21T11:00:00Z',parentStaff:false,itemStaff:true});
  await db.prepare(`INSERT INTO employee_target_ledger
    (id,salon_id,employee_id,booking_id,booking_item_id,transaction_type,
     source_reference,performed_at,created_at,updated_at)
    VALUES ('alias-target-ledger','main','alias-from','alias-target-booking','item-alias-target-booking',
      'service_completed','service:item-alias-target-booking','2026-08-21','2026-08-21','2026-08-21')`).run();
  await db.prepare(`INSERT INTO employee_target_period_summaries
    (id,salon_id,employee_id,period_start,period_end,status,created_at,updated_at)
    VALUES ('canonical-bonus-snapshot','main','canonical-destination','2026-08-01','2026-08-31',
      'posted_to_payroll','2026-08-22','2026-08-22')`).run();
  await expectCode(correctCompletedBookingItemStaff(db,'main','alias-target-booking',{
    bookingItemId:'item-alias-target-booking',expectedStaffId:'alias-from',
    staffId:'alias-to',reason:'Verified actual specialist from attendance notes',
  },actor),'core_booking_item:target_summary_requires_review');
  assert.equal((await db.prepare("SELECT staff_id FROM booking_items WHERE id='item-alias-target-booking'").first()).staff_id,'alias-from');
  assert.equal((await db.prepare("SELECT employee_id FROM employee_target_ledger WHERE id='alias-target-ledger'").first()).employee_id,'alias-from');
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action='booking_item_staff_attribution_corrected'").first()).n,0);
});

test('historical staff CAS rejects payroll approved after precheck but before atomic UPDATE', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  await seedEmployee(db, 'payroll-race-from');
  await seedEmployee(db, 'payroll-race-to');
  await seedBooking(db, {
    id: 'payroll-race-booking', employeeId: 'payroll-race-from',
    bookingDate: '2026-08-21', status: 'completed',
    completedAt: '2026-08-21T11:00:00Z', parentStaff: false, itemStaff: true,
  });

  let approvalInterleaved = false;
  const competingPayrollDb = {
    prepare: (...args) => db.prepare(...args),
    batch: async (statements) => {
      // Simulate payroll finalization after the initial SELECT but before
      // the atomic UPDATE: the SQL write guard must independently refuse it.
      approvalInterleaved = true;
      const draft = await upsertPayrollEntry(db, 'main', {
        id: 'approved-between-checks',
        employeeId: 'payroll-race-from',
        payrollMonth: '2026-08',
      }, actor);

      const approved = await approvePayrollEntry(
        db,
        'main',
        draft.id,
        actor
      );

      assert.equal(approved.status, 'approved');
      return db.batch(statements);
    },
  };

  await expectCode(correctCompletedBookingItemStaff(
    competingPayrollDb, 'main', 'payroll-race-booking', {
      bookingItemId: 'item-payroll-race-booking',
      expectedStaffId: 'payroll-race-from',
      staffId: 'payroll-race-to',
      reason: 'Signed specialist evidence checked independently',
    }, actor
  ), 'core_booking_item:concurrent_staff_change');

  assert.equal(approvalInterleaved, true, 'the payroll must be locked between the two checks');
  assert.equal((await db.prepare(
    "SELECT staff_id FROM booking_items WHERE id='item-payroll-race-booking'"
  ).first()).staff_id, 'payroll-race-from');
  assert.equal((await db.prepare(
    "SELECT status FROM payroll_entries WHERE id='approved-between-checks'"
  ).first()).status, 'approved');
  assert.equal((await db.prepare(
    "SELECT COUNT(*) AS n FROM audit_logs WHERE action='booking_item_staff_attribution_corrected'"
  ).first()).n, 0);
});

async function seedConfirmedStaffChangeFixture(db, suffix = 'sample') {
  const bookingId = `confirmed-change-${suffix}`;
  const oldId = `confirmed-old-${suffix}`;
  const targetId = `confirmed-new-${suffix}`;
  const date = '2026-08-24';
  await seedEmployee(db, oldId);
  await seedEmployee(db, targetId);
  await seedSchedules(db, targetId);
  await seedBooking(db, { id: bookingId, employeeId: oldId, bookingDate: date,
    status: 'confirmed', parentStaff: true, itemStaff: true });
  await db.prepare(`INSERT INTO staff_services (salon_id, staff_id, service_id, active)
    VALUES ('main',?, 'svc-test', 1)`).bind(targetId).run();
  const itemId = `item-${bookingId}`;
  for (let i = 0; i < 60; i += 5) {
    const time = `10:${String(i).padStart(2, '0')}`;
    await db.prepare(`INSERT INTO booking_slot_locks
      (salon_id, staff_id, booking_date, slot_time, booking_id, booking_item_id, created_at)
      VALUES ('main',?,?,?,?,?,'2026-08-01')`)
      .bind(oldId, date, time, bookingId, itemId).run();
  }
  return { bookingId, itemId, oldId, targetId, date };
}

test('confirmed item staff change transfers only that item and its locks atomically', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  const f = await seedConfirmedStaffChangeFixture(db, 'happy');
  await seedEmployee(db, 'other-specialist');
  await db.prepare(`INSERT INTO booking_items
    (id,booking_id,salon_id,service_id,service_name_snapshot,staff_id,quantity,unit_price_halalas,total_halalas,
     package_covered,duration_minutes,created_at,booking_date,start_time,end_time)
    VALUES ('other-item',?,'main','svc-test','Second service','other-specialist',1,0,0,0,60,'2026-08-01',?,'11:00','12:00')`)
    .bind(f.bookingId,f.date).run();
  const other = await db.prepare("SELECT staff_id FROM booking_items WHERE id='other-item'").first();
  const candidates = await listConfirmedBookingItemStaffCandidates(db,'main',f.bookingId,f.itemId);
  assert.ok(candidates.candidates.some(r => r.id === f.targetId));
  const result = await changeConfirmedBookingItemStaff(db,'main',f.bookingId,{
    bookingItemId:f.itemId,expectedStaffId:f.oldId,staffId:f.targetId,
    reason:'Coverage change verified by administration'
  },actor);
  assert.equal(result.unchanged,false);
  assert.equal((await db.prepare("SELECT staff_id FROM booking_items WHERE id=?").bind(f.itemId).first()).staff_id,f.targetId);
  assert.equal((await db.prepare("SELECT staff_id FROM booking_items WHERE id='other-item'").first()).staff_id,other.staff_id);
  const locks=await db.prepare("SELECT staff_id FROM booking_slot_locks WHERE booking_item_id=?").bind(f.itemId).all();
  assert.equal(locks.results.length,12);
  assert.ok(locks.results.every(r => r.staff_id === f.targetId));
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action='booking_item_staff_operational_changed'").first()).n,1);
});

test('confirmed item staff change supports booked alias with intact locks and rejects missing locks', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  const f = await seedConfirmedStaffChangeFixture(db, 'legacy-booked');
  await db.prepare("UPDATE bookings SET status='booked' WHERE id=?").bind(f.bookingId).run();
  const candidates = await listConfirmedBookingItemStaffCandidates(db,'main',f.bookingId,f.itemId);
  assert.ok(candidates.candidates.some(row => row.id === f.targetId));
  const result = await changeConfirmedBookingItemStaff(db,'main',f.bookingId,{
    bookingItemId:f.itemId,expectedStaffId:f.oldId,staffId:f.targetId,
    reason:'Verified legacy booked service staff replacement'
  },actor);
  assert.equal(result.unchanged,false);
  assert.equal((await db.prepare("SELECT staff_id FROM booking_items WHERE id=?").bind(f.itemId).first()).staff_id,f.targetId);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action='booking_item_staff_operational_changed'").first()).n,1);

  const broken = await seedConfirmedStaffChangeFixture(db, 'legacy-no-locks');
  await db.prepare("UPDATE bookings SET status='booked' WHERE id=?").bind(broken.bookingId).run();
  await db.prepare("DELETE FROM booking_slot_locks WHERE booking_id=?").bind(broken.bookingId).run();
  await expectCode(changeConfirmedBookingItemStaff(db,'main',broken.bookingId,{
    bookingItemId:broken.itemId,expectedStaffId:broken.oldId,staffId:broken.targetId,
    reason:'Verified legacy booked service staff replacement'
  },actor),'core_booking_item:slot_integrity_requires_review');
  assert.equal((await db.prepare("SELECT staff_id FROM booking_items WHERE id=?").bind(broken.itemId).first()).staff_id,broken.oldId);
});

test('confirmed item staff change refuses a slot collision without a partial rewrite', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  const f = await seedConfirmedStaffChangeFixture(db, 'collision');
  await db.prepare(`INSERT INTO booking_slot_locks
    (salon_id, staff_id, booking_date, slot_time, booking_id, booking_item_id, created_at)
    VALUES ('main',?,?,?,?,?,'2026-08-01')`)
    .bind(f.targetId,f.date,'10:05','different-booking','different-item').run();
  await expectCode(changeConfirmedBookingItemStaff(db,'main',f.bookingId,{
    bookingItemId:f.itemId,expectedStaffId:f.oldId,staffId:f.targetId,
    reason:'Coverage change verified by administration'
  },actor),'core_booking:staff_slot_conflict');
  assert.equal((await db.prepare("SELECT staff_id FROM booking_items WHERE id=?").bind(f.itemId).first()).staff_id,f.oldId);
  const locks=await db.prepare("SELECT DISTINCT staff_id FROM booking_slot_locks WHERE booking_item_id=?").bind(f.itemId).all();
  assert.deepEqual(locks.results.map(r=>r.staff_id),[f.oldId]);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action='booking_item_staff_operational_changed'").first()).n,0);
});

test('confirmed item staff change rejects stale CAS and non-confirmed bookings', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  const f=await seedConfirmedStaffChangeFixture(db,'cas');
  const payload={bookingItemId:f.itemId,expectedStaffId:'incorrect-id',staffId:f.targetId,
    reason:'Coverage change verified by administration'};
  await expectCode(changeConfirmedBookingItemStaff(db,'main',f.bookingId,payload,actor),
    'core_booking_item:concurrent_staff_change');
  await db.prepare("UPDATE bookings SET status='completed' WHERE id=?").bind(f.bookingId).run();
  await expectCode(changeConfirmedBookingItemStaff(db,'main',f.bookingId,{
    ...payload,expectedStaffId:f.oldId},actor),'core_booking_item:confirmed_booking_required');
  assert.equal((await db.prepare("SELECT staff_id FROM booking_items WHERE id=?").bind(f.itemId).first()).staff_id,f.oldId);
});

test('confirmed item staff change API is admin-only and requires both permissions', async (t) => {
  const { mf, db, env } = await setup(); t.after(() => mf.dispose());
  const f=await seedConfirmedStaffChangeFixture(db,'auth');
  const route=`/api/core/bookings/${f.bookingId}/items/${f.itemId}/staff-change`;
  const payload={expectedStaffId:f.oldId,staffId:f.targetId,reason:'Coverage change verified by administration'};
  await seedActorAccount(db,{uid:'uid-confirmed-reception',role:'reception',permissions:['bookings.update','employees.manage']});
  let resp=await worker.fetch(req(route,{method:'POST',uid:'uid-confirmed-reception',role:'reception',body:payload}),env);
  assert.equal(resp.status,403);
  await seedActorAccount(db,{uid:'uid-confirmed-deny',role:'admin',permissions:['bookings.update']});
  await db.prepare(`INSERT INTO user_permissions
    (id,salon_id,user_id,permission_key,effect,created_at,updated_at)
    VALUES ('confirmed-hr-deny','main','user-uid-confirmed-deny','employees.manage','deny','2026-01-01','2026-01-01')`).run();
  resp=await worker.fetch(req(route,{method:'POST',uid:'uid-confirmed-deny',role:'admin',body:payload}),env);
  assert.equal(resp.status,403);
  await seedActorAccount(db,{uid:'uid-confirmed-owner',role:'admin',permissions:['bookings.update','employees.manage']});
  resp=await worker.fetch(req(route,{method:'POST',uid:'uid-confirmed-owner',role:'admin',body:payload}),env);
  assert.equal(resp.status,200,JSON.stringify(await responseJson(resp)));
  assert.equal((await db.prepare("SELECT staff_id FROM booking_items WHERE id=?").bind(f.itemId).first()).staff_id,f.targetId);
});

test('confirmed item staff change rolls back locks and item if the audit insertion fails', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  const f = await seedConfirmedStaffChangeFixture(db, 'audit-failure');
  await db.prepare(`CREATE TRIGGER block_confirmed_staff_change_audit
    BEFORE INSERT ON audit_logs
    WHEN NEW.action = 'booking_item_staff_operational_changed'
    BEGIN SELECT RAISE(ABORT, 'INJECTED_AUDIT_FAILURE'); END`).run();
  await assert.rejects(changeConfirmedBookingItemStaff(db,'main',f.bookingId,{
    bookingItemId:f.itemId,expectedStaffId:f.oldId,staffId:f.targetId,
    reason:'Coverage change verified by administration'
  },actor));
  assert.equal((await db.prepare('SELECT staff_id FROM booking_items WHERE id=?').bind(f.itemId).first()).staff_id,f.oldId);
  const locks=await db.prepare('SELECT DISTINCT staff_id FROM booking_slot_locks WHERE booking_item_id=?').bind(f.itemId).all();
  assert.deepEqual(locks.results.map(r=>r.staff_id),[f.oldId]);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action='booking_item_staff_operational_changed'").first()).n,0);
});

test('confirmed item staff change concurrent CAS allows only one transfer and one audit', async (t) => {
  const { mf, db } = await setup(); t.after(() => mf.dispose());
  const f=await seedConfirmedStaffChangeFixture(db,'race');
  const data={bookingItemId:f.itemId,expectedStaffId:f.oldId,staffId:f.targetId,
    reason:'Coverage change verified by administration'};
  const results=await Promise.allSettled([
    changeConfirmedBookingItemStaff(db,'main',f.bookingId,data,actor),
    changeConfirmedBookingItemStaff(db,'main',f.bookingId,data,actor)
  ]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.filter(r=>r.status==='rejected').length,1);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action='booking_item_staff_operational_changed'").first()).n,1);
  const locks=await db.prepare('SELECT DISTINCT staff_id FROM booking_slot_locks WHERE booking_item_id=?').bind(f.itemId).all();
  assert.deepEqual(locks.results.map(r=>r.staff_id),[f.targetId]);
});


for (const order of ['revoke-first', 'booking-first']) {
  test(`ARC-113 reassignment revocation race: ${order}`, async t => {
    const { mf, db } = await setup();
    t.after(() => mf.dispose());

    const f = await seedConfirmedStaffChangeFixture(
      db,
      `arc113-${order}`
    );

    const { executeStatutoryOvertimeRequest } =
      await import('./core/repositories/employee-request-overtime.js');

    const { revokeOvertimeBookingAuthorization } =
      await import('./core/repositories/overtime-booking-revocations.js');

    const { readBookingAvailabilityRevision } =
      await import('./core/repositories/booking-availability-revision.js');

    // Target employee normally works until 10:00.
    // The existing booking occupies 10:00-11:00.

    await db.prepare(`
      UPDATE hr_work_schedules
         SET end_time = '10:00'
       WHERE salon_id = 'main'
         AND employee_id = ?
    `).bind(f.targetId).run();

    const command = {
      bookingItemId: f.itemId,
      expectedStaffId: f.oldId,
      staffId: f.targetId,
      reason: 'Synthetic ARC-113 administrative coverage change',
    };

    // Prove overtime is genuinely necessary.

    const beforeCandidates =
      await listConfirmedBookingItemStaffCandidates(
        db, 'main', f.bookingId, f.itemId
      );

    assert.equal(
      beforeCandidates.candidates.some(row => row.id === f.targetId),
      false,
      'Target must be unavailable before overtime execution'
    );

    const requestId = `arc113-overtime-${order}`;
    const now = new Date().toISOString();

    await db.prepare(`
      INSERT INTO employee_requests (
        id, request_number, salon_id, employee_id,
        employee_uid, employee_name_snapshot,
        request_type, status, priority, title,
        payload_json, execution_status, execution_attempts,
        idempotency_key, version, submitted_at,
        approved_at, created_at, updated_at
      ) VALUES (
        ?, ?, 'main', ?, ?, 'Synthetic employee',
        'overtime', 'approved', 'normal', 'ARC-113 race',
        ?, 'not_started', 0, ?, 3, ?, ?, ?, ?
      )
    `).bind(
      requestId,
      `REQ-${requestId}`,
      f.targetId,
      `firebase-${f.targetId}`,
      JSON.stringify({
        date: f.date,
        startTime: '10:00',
        endTime: '11:00',
        requestedMinutes: 60,
        reason: 'Synthetic operational overtime',
      }),
      `key-${requestId}`,
      now, now, now, now
    ).run();

    const executed = await executeStatutoryOvertimeRequest(
      db,
      'main',
      requestId,
      {
        version: 3,
        approvedMinutes: 60,
        approvedStartTime: '10:00',
        approvedEndTime: '11:00',
        compensationMode: 'cash_overtime',
      },
      { ...actor, role: 'hr' }
    );

    assert.equal(executed.status, 'completed');

    const candidates =
      await listConfirmedBookingItemStaffCandidates(
        db, 'main', f.bookingId, f.itemId
      );

    assert.ok(
      candidates.candidates.some(row => row.id === f.targetId),
      'Executed overtime must authorize the target employee'
    );

    async function snapshot() {
      const result = {};

      for (const table of [
        'bookings',
        'booking_items',
        'booking_slot_locks',
        'audit_logs',
        'invoices',
        'payments',
        'income_entries',
        'refunds',
        'payroll_entries',
      ]) {
        const rows = await db.prepare(`
          SELECT * FROM ${table}
           WHERE salon_id = 'main'
        `).all();

        result[table] = rows.results
          .map(row => JSON.stringify(row))
          .sort();
      }

      return result;
    }

    const revisionBefore =
      await readBookingAvailabilityRevision(db, 'main');

    async function revoke() {
      const result = await revokeOvertimeBookingAuthorization(
        db,
        'main',
        requestId,
        { reason: 'Synthetic overtime authorization withdrawn' },
        actor
      );

      assert.equal(result.idempotent, false);

      assert.equal(
        await readBookingAvailabilityRevision(db, 'main'),
        revisionBefore + 1
      );
    }

    if (order === 'revoke-first') {
      const before = await snapshot();
      let intercepted = false;

      const competingDb = {
        prepare: (...args) => db.prepare(...args),

        batch: async statements => {
          assert.equal(intercepted, false);
          intercepted = true;

          // Revoke after booking preflight, before its atomic commit.

          await revoke();

          return db.batch(statements);
        },
      };

      await expectCode(
        changeConfirmedBookingItemStaff(
          competingDb,
          'main',
          f.bookingId,
          command,
          actor
        ),
        'core_booking:concurrent_modification'
      );

      assert.equal(intercepted, true);

      assert.deepEqual(
        await snapshot(),
        before,
        'Rejected reassignment must leave no partial effects'
      );

      // A new attempt must also fail against current availability.

      await expectCode(
        changeConfirmedBookingItemStaff(
          db,
          'main',
          f.bookingId,
          command,
          actor
        ),
        'core_booking:staff_unavailable'
      );

      assert.deepEqual(await snapshot(), before);

    } else {
      const changed = await changeConfirmedBookingItemStaff(
        db,
        'main',
        f.bookingId,
        command,
        actor
      );

      assert.equal(changed.unchanged, false);

      const item = await db.prepare(`
        SELECT staff_id
          FROM booking_items
         WHERE id = ?
      `).bind(f.itemId).first();

      assert.equal(item.staff_id, f.targetId);

      const committed = await snapshot();

      // Revocation must not undo a previously committed booking.

      await revoke();

      assert.deepEqual(
        await snapshot(),
        committed,
        'Existing bookings and financial records must survive revocation'
      );
    }

    const storedRevocation = await db.prepare(`
      SELECT *
        FROM employee_overtime_booking_revocations
       WHERE salon_id = 'main'
         AND request_id = ?
    `).bind(requestId).first();

    assert.ok(storedRevocation);
  });
}
