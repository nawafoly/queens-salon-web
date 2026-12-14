import { recordAutomaticAttendanceAbsence, clearAutomaticAttendanceAbsence } from './attendance-policy.js';

// CORE D1 ONLY - reusable shift templates and date-effective assignments.
import {
  activeFlag,
  cleanText,
  dbAll,
  dbBatch,
  dbFirst,
  generatedId,
  integer,
  nowIso,
  optionalText,
  placeholders,
  requiredId,
  requiredText,
  rowNotFound,
} from '../d1.js';

function dateKey(value, field) {
  const text = cleanText(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const error = new Error(`${field}_invalid`);
    error.code = 'core_hr:invalid_date';
    throw error;
  }
  return text;
}

function timeValue(value, field, nullable = true) {
  const text = cleanText(value);
  if (!text && nullable) return null;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) {
    const error = new Error(`${field}_invalid`);
    error.code = 'core_hr:invalid_time';
    throw error;
  }
  return text;
}

function jsonObject(value) {
  if (typeof value === 'string') {
    try { return JSON.stringify(JSON.parse(value)); } catch {}
  }
  return JSON.stringify(value && typeof value === 'object' ? value : {});
}

function addDays(dateKeyValue, days) {
  const [year, month, day] = String(dateKeyValue).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

function weekdayNumber(dateKeyValue) {
  const [year, month, day] = String(dateKeyValue).split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day, 12)).getUTCDay();
}

function shiftLockPolicy(data = {}, fallback = {}) {
  const lateGraceMinutes = integer(
    data.lateGraceMinutes ?? data.late_grace_minutes ?? fallback.late_grace_minutes ?? 0,
    'lateGraceMinutes',
    { min: 0, max: 240 }
  );
  const attendanceLockEnabled = activeFlag(
    data.attendanceLockEnabled ?? data.attendance_lock_enabled ?? fallback.attendance_lock_enabled,
    0
  );
  const attendanceLockAfterMinutes = integer(
    data.attendanceLockAfterMinutes ?? data.attendance_lock_after_minutes ?? fallback.attendance_lock_after_minutes ?? 30,
    'attendanceLockAfterMinutes',
    { min: 0, max: 1440 }
  );
  if (attendanceLockEnabled && attendanceLockAfterMinutes < lateGraceMinutes) {
    throw Object.assign(new Error('attendance_lock_before_late_grace'), {
      code: 'core_hr:attendance_lock_before_late_grace',
    });
  }
  return { lateGraceMinutes, attendanceLockEnabled, attendanceLockAfterMinutes };
}


function daysBetweenInclusive(fromValue, toValue) {
  const from = dateKey(fromValue, 'dateFrom');
  const to = dateKey(toValue || from, 'dateTo');
  const start = Date.parse(`${from}T00:00:00.000Z`);
  const end = Date.parse(`${to}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0;
  return Math.floor((end - start) / 86400000) + 1;
}

function payrollMonthOf(dateText) {
  return String(dateText || '').slice(0, 7);
}

async function lockedPayrollPeriodsForRange(db, salonId, from, to) {
  const locks = await dbAll(db, `SELECT * FROM hr_payroll_period_locks
    WHERE salon_id=? AND status='locked' AND period_start<=? AND period_end>=?
    ORDER BY period_start`, [salonId, to, from]);
  const payrollPeriods = await dbAll(db, `SELECT * FROM payroll_periods
    WHERE salon_id=? AND status IN ('closed','approved','paid','locked') AND month_start<=? AND month_end>=?
    ORDER BY month_start`, [salonId, to, from]);
  return [
    ...locks.map((row) => ({ source: 'shift_period_lock', ...row })),
    ...payrollPeriods.map((row) => ({ source: 'payroll_period', ...row, period_start: row.month_start, period_end: row.month_end })),
  ];
}

async function assertUnlockedOrAdjustmentAllowed(db, salonId, from, to, data) {
  const locks = await lockedPayrollPeriodsForRange(db, salonId, from, to);
  if (!locks.length) return locks;
  if (activeFlag(data.allowLockedPeriodAdjustment ?? data.allow_locked_period_adjustment, 0) === 1) return locks;
  throw Object.assign(new Error('payroll_period_locked'), { code: 'core_hr:payroll_period_locked', lockedPeriods: locks });
}

async function recordShiftPayrollAdjustment(db, salonId, payload, actor = {}) {
  const locks = Array.isArray(payload.lockedPeriods) ? payload.lockedPeriods : [];
  if (!locks.length) return null;
  const now = nowIso();
  const id = generatedId('shift_payroll_adjustment');
  await dbBatch(db, [{
    sql: `INSERT INTO hr_shift_payroll_adjustments
      (id,salon_id,employee_id,change_type,source_entity_type,source_entity_id,date_from,date_to,
       locked_periods_json,before_json,after_json,reason,status,created_by_uid,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    params: [id, salonId, payload.employeeId, payload.changeType, payload.sourceEntityType, payload.sourceEntityId,
      payload.dateFrom, payload.dateTo, JSON.stringify(locks),
      payload.before ? JSON.stringify(payload.before) : null,
      payload.after ? JSON.stringify(payload.after) : null,
      optionalText(payload.reason) || null, 'pending', optionalText(actor.uid) || null, now, now],
  }]);
  return dbFirst(db, 'SELECT * FROM hr_shift_payroll_adjustments WHERE salon_id=? AND id=?', [salonId, id]);
}

export async function listShiftPayrollPeriodLocks(db, salonId, query = {}) {
  const from = optionalText(query.from || query.periodStart || query.period_start) || '0000-01-01';
  const to = optionalText(query.to || query.periodEnd || query.period_end) || '9999-12-31';
  return dbAll(db, `SELECT * FROM hr_payroll_period_locks
    WHERE salon_id=? AND period_start<=? AND period_end>=?
    ORDER BY period_start DESC LIMIT 120`, [salonId, to, from]);
}

export async function saveShiftPayrollPeriodLock(db, salonId, data, actor = {}) {
  const periodStart = dateKey(data.periodStart || data.period_start, 'periodStart');
  const periodEnd = dateKey(data.periodEnd || data.period_end, 'periodEnd');
  if (periodEnd < periodStart) throw Object.assign(new Error('period_range_invalid'), { code: 'core_hr:invalid_date_range' });
  const now = nowIso();
  const existing = await dbFirst(db, 'SELECT * FROM hr_payroll_period_locks WHERE salon_id=? AND period_start=? AND period_end=?', [salonId, periodStart, periodEnd]);
  const status = cleanText(data.status || existing?.status || 'locked');
  const id = existing?.id || generatedId('shift_period_lock');
  await dbBatch(db, [{
    sql: `INSERT INTO hr_payroll_period_locks
      (id,salon_id,period_start,period_end,status,reason,locked_by_uid,locked_at,unlocked_by_uid,unlocked_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(salon_id, period_start, period_end) DO UPDATE SET
        status=excluded.status, reason=excluded.reason,
        locked_by_uid=CASE WHEN excluded.status='locked' THEN excluded.locked_by_uid ELSE hr_payroll_period_locks.locked_by_uid END,
        locked_at=CASE WHEN excluded.status='locked' THEN excluded.locked_at ELSE hr_payroll_period_locks.locked_at END,
        unlocked_by_uid=CASE WHEN excluded.status!='locked' THEN excluded.unlocked_by_uid ELSE NULL END,
        unlocked_at=CASE WHEN excluded.status!='locked' THEN excluded.unlocked_at ELSE NULL END,
        updated_at=excluded.updated_at`,
    params: [id, salonId, periodStart, periodEnd, status, optionalText(data.reason) || null,
      status === 'locked' ? optionalText(actor.uid) || null : existing?.locked_by_uid || null,
      status === 'locked' ? now : existing?.locked_at || now,
      status !== 'locked' ? optionalText(actor.uid) || null : null,
      status !== 'locked' ? now : null,
      existing?.created_at || now, now],
  }]);
  const saved = await dbFirst(db, 'SELECT * FROM hr_payroll_period_locks WHERE salon_id=? AND id=?', [salonId, id]);
  await audit(db, salonId, actor, existing ? 'update' : 'create', 'payroll_period_lock', id, existing, saved, data.reason);
  return saved;
}

export async function listShiftPayrollAdjustments(db, salonId, query = {}) {
  const employeeId = optionalText(query.employeeId || query.employee_id);
  return dbAll(db, `SELECT * FROM hr_shift_payroll_adjustments WHERE salon_id=? ${employeeId ? 'AND employee_id=?' : ''}
    ORDER BY created_at DESC LIMIT 200`, employeeId ? [salonId, employeeId] : [salonId]);
}

export async function previewShiftChange(db, salonId, data) {
  const employeeId = requiredId(data.employeeId || data.employee_id, 'employeeId');
  const changeType = cleanText(data.changeType || data.change_type || 'assignment');
  const dateFrom = dateKey(data.dateFrom || data.effectiveFrom || data.date_from || data.effective_from, 'dateFrom');
  const dateTo = dateKey(data.dateTo || data.effectiveTo || data.date_to || data.effective_to || dateFrom, 'dateTo');
  if (dateTo < dateFrom) throw Object.assign(new Error('preview_range_invalid'), { code: 'core_hr:invalid_date_range' });
  const lockedPeriods = await lockedPayrollPeriodsForRange(db, salonId, dateFrom, dateTo);
  const overlappingAssignments = await dbAll(db, `SELECT id, effective_from, effective_to, status FROM hr_shift_assignments
    WHERE salon_id=? AND employee_id=? AND status!='cancelled'
      AND effective_from<=? AND COALESCE(effective_to,'9999-12-31')>=?`, [salonId, employeeId, dateTo, dateFrom]);
  const overlappingExceptions = await dbAll(db, `SELECT id, date_from, date_to, status FROM hr_schedule_exceptions
    WHERE salon_id=? AND employee_id=? AND status IN ('approved','active') AND date_from<=? AND date_to>=?`, [salonId, employeeId, dateTo, dateFrom]);
  return {
    employee_id: employeeId,
    change_type: changeType,
    date_from: dateFrom,
    date_to: dateTo,
    affected_days: daysBetweenInclusive(dateFrom, dateTo),
    locked_periods_count: lockedPeriods.length,
    locked_periods: lockedPeriods,
    overlapping_assignments_count: overlappingAssignments.length,
    overlapping_assignments: overlappingAssignments,
    overlapping_exceptions_count: overlappingExceptions.length,
    overlapping_exceptions: overlappingExceptions,
    requires_adjustment: lockedPeriods.length > 0,
    payroll_months: Array.from(new Set([payrollMonthOf(dateFrom), payrollMonthOf(dateTo)].filter(Boolean))),
  };
}

async function audit(db, salonId, actor, action, entityType, entityId, before, after, reason) {
  await dbBatch(db, [{
    sql: `INSERT INTO hr_shift_audit_log
      (id, salon_id, actor_uid, action, entity_type, entity_id, before_json, after_json, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [generatedId('shift_audit'), salonId, optionalText(actor?.uid) || null, action,
      entityType, entityId, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null,
      optionalText(reason) || null, nowIso()],
  }]);
}

export async function listShiftTemplates(db, salonId, query = {}) {
  const rows = await dbAll(db,
    `SELECT * FROM hr_shift_templates WHERE salon_id = ?
     ${cleanText(query.active) === 'all' ? '' : 'AND active = 1'} ORDER BY name`, [salonId]);
  return rows;
}

export async function saveShiftTemplate(db, salonId, data, actor = {}) {
  const now = nowIso();
  const id = requiredId(data.id || generatedId('shift'));
  const before = await dbFirst(db, 'SELECT * FROM hr_shift_templates WHERE salon_id = ? AND id = ?', [salonId, id]);
  const lockPolicy = shiftLockPolicy(data, before || {});
  const row = {
    id,
    salon_id: salonId,
    name: requiredText(data.name, 'name'),
    code: optionalText(data.code) || null,
    start_time: timeValue(data.startTime ?? data.start_time, 'startTime'),
    end_time: timeValue(data.endTime ?? data.end_time, 'endTime'),
    crosses_midnight: activeFlag(data.crossesMidnight ?? data.crosses_midnight, 0),
    break_minutes: integer(data.breakMinutes ?? data.break_minutes ?? 0, 'breakMinutes', { min: 0, max: 720 }),
    break_paid: activeFlag(data.breakPaid ?? data.break_paid, 0),
    late_grace_minutes: lockPolicy.lateGraceMinutes,
    // Legacy column intentionally forced to zero. Early departure is counted from the first minute.
    early_leave_grace_minutes: 0,
    attendance_lock_enabled: lockPolicy.attendanceLockEnabled,
    attendance_lock_after_minutes: lockPolicy.attendanceLockAfterMinutes,
    overtime_after_minutes: integer(data.overtimeAfterMinutes ?? data.overtime_after_minutes ?? 0, 'overtimeAfterMinutes', { min: 0, max: 1440 }),
    active: activeFlag(data.active, 1),
    created_at: before?.created_at || now,
    updated_at: now,
  };
  await dbBatch(db, [{
    sql: `INSERT INTO hr_shift_templates
      (id, salon_id, name, code, start_time, end_time, crosses_midnight, break_minutes, break_paid,
       late_grace_minutes, early_leave_grace_minutes, attendance_lock_enabled, attendance_lock_after_minutes,
       overtime_after_minutes, active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, code=excluded.code, start_time=excluded.start_time,
       end_time=excluded.end_time, crosses_midnight=excluded.crosses_midnight, break_minutes=excluded.break_minutes,
       break_paid=excluded.break_paid, late_grace_minutes=excluded.late_grace_minutes,
       early_leave_grace_minutes=0,
       attendance_lock_enabled=excluded.attendance_lock_enabled,
       attendance_lock_after_minutes=excluded.attendance_lock_after_minutes,
       overtime_after_minutes=excluded.overtime_after_minutes, active=excluded.active, updated_at=excluded.updated_at`,
    params: Object.values(row),
  }]);
  const saved = await dbFirst(db, 'SELECT * FROM hr_shift_templates WHERE salon_id = ? AND id = ?', [salonId, id]);
  await audit(db, salonId, actor, before ? 'update' : 'create', 'shift_template', id, before, saved, data.reason);
  return saved;
}

export async function listShiftAssignments(db, salonId, query = {}) {
  const employeeId = optionalText(query.employeeId || query.employee_id);
  return dbAll(db,
    `SELECT a.*, t.name AS shift_name, t.code AS shift_code,
      t.start_time AS template_start_time, t.end_time AS template_end_time, t.crosses_midnight,
      t.break_minutes, t.late_grace_minutes, 0 AS early_leave_grace_minutes,
      t.attendance_lock_enabled, t.attendance_lock_after_minutes, t.overtime_after_minutes
       FROM hr_shift_assignments a LEFT JOIN hr_shift_templates t ON t.id = a.shift_template_id AND t.salon_id=a.salon_id
      WHERE a.salon_id = ? ${employeeId ? 'AND a.employee_id = ?' : ''}
      ORDER BY a.employee_id, a.effective_from DESC`, employeeId ? [salonId, employeeId] : [salonId]);
}


function shiftAssignmentAuditStatement(
  salonId, actor, action, before, after, reason
) {
  return {
    sql: `INSERT INTO hr_shift_audit_log
      (id, salon_id, actor_uid, action, entity_type,
       entity_id, before_json, after_json, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      generatedId('shift_audit'),
      salonId,
      optionalText(actor?.uid) || null,
      action,
      'shift_assignment',
      after.id,
      before ? JSON.stringify(before) : null,
      JSON.stringify(after),
      optionalText(reason) || null,
      nowIso(),
    ],
  };
}

function shiftAssignmentAdjustmentStatement(
  salonId, payload, actor
) {
  if (!payload.lockedPeriods.length) return null;

  const now = nowIso();

  return {
    sql: `INSERT INTO hr_shift_payroll_adjustments
      (id,salon_id,employee_id,change_type,source_entity_type,
       source_entity_id,date_from,date_to,locked_periods_json,
       before_json,after_json,reason,status,created_by_uid,
       created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    params: [
      generatedId('shift_payroll_adjustment'),
      salonId,
      payload.employeeId,
      payload.changeType,
      'shift_assignment',
      payload.after.id,
      payload.dateFrom,
      payload.dateTo,
      JSON.stringify(payload.lockedPeriods),
      payload.before ? JSON.stringify(payload.before) : null,
      JSON.stringify(payload.after),
      optionalText(payload.reason) || null,
      'pending',
      optionalText(actor.uid) || null,
      now,
      now,
    ],
  };
}

const assignmentSnapshotFields = [
  'employee_id',
  'shift_template_id',
  'effective_from',
  'effective_to',
  'assignment_type',
  'status',
  'reason',
  'snapshot_json',
  'created_by_uid',
  'created_at',
  'updated_at',
];

function assignmentSnapshotCondition(db, row) {
  if (db.__fakeD1) return { sql: '', params: [] };

  return {
    sql: assignmentSnapshotFields
      .map(field => ' AND ' + field + ' IS ?')
      .join(''),
    params: assignmentSnapshotFields.map(
      field => row[field] ?? null
    ),
  };
}

async function planShiftAssignmentReplacement(
  db, salonId, employeeId, excludedId,
  effectiveFrom, effectiveTo, data, actor, now
) {
  const condition = `salon_id=? AND employee_id=?
    AND id<>? AND status!='cancelled'
    AND effective_from<=COALESCE(?, '9999-12-31')
    AND COALESCE(effective_to, '9999-12-31')>=?`;

  const params = [
    salonId, employeeId, excludedId,
    effectiveTo, effectiveFrom,
  ];

  const overlappingRows = await dbAll(
    db,
    'SELECT * FROM hr_shift_assignments WHERE ' +
      condition + ' ORDER BY effective_from',
    params
  );

  const replace = activeFlag(
    data.replaceOverlaps ??
    data.closeExisting ??
    data.closeOpenAssignments,
    1
  ) === 1;

  if (overlappingRows.length && !replace) {
    throw Object.assign(
      new Error('shift_assignment_overlap'),
      { code: 'core_hr:shift_assignment_overlap' }
    );
  }

  const statements = [];

  for (const existing of overlappingRows) {
    const close = existing.effective_from < effectiveFrom;

    const after = {
      ...existing,
      ...(close
        ? { effective_to: addDays(effectiveFrom, -1) }
        : { status: 'cancelled' }),
      updated_at: now,
    };

    const cas = assignmentSnapshotCondition(db, existing);

    statements.push({
      sql: close
        ? 'UPDATE hr_shift_assignments SET effective_to=?, updated_at=? WHERE salon_id=? AND id=?' + cas.sql
        : "UPDATE hr_shift_assignments SET status='cancelled', updated_at=? WHERE salon_id=? AND id=?" + cas.sql,
      params: [
        ...(close ? [after.effective_to] : []),
        now, salonId, existing.id, ...cas.params,
      ],
    });

    statements.push(
      shiftAssignmentAuditStatement(
        salonId, actor, close ? 'close' : 'cancel',
        existing, after, data.reason || 'replace_overlap'
      )
    );
  }

  return { statements, condition, params, overlappingRows };
}


function shiftAssignmentPayrollRange(
  effectiveFrom, effectiveTo, before, overlappingRows
) {
  const starts = [effectiveFrom];
  const ends = [effectiveTo || '9999-12-31'];

  if (before) {
    starts.push(before.effective_from);
    ends.push(before.effective_to || '9999-12-31');
  }

  for (const existing of overlappingRows) {
    starts.push(
      existing.effective_from < effectiveFrom
        ? effectiveFrom
        : existing.effective_from
    );
    ends.push(existing.effective_to || '9999-12-31');
  }

  return {
    rangeFrom: starts.sort()[0],
    rangeTo: ends.sort().at(-1),
  };
}

function shiftAssignmentPayrollGuard(
  salonId, rangeFrom, rangeTo, lockedPeriods
) {
  const expected = lockedPeriods.map(row => [
    row.source,
    row.id,
    row.status,
    row.period_start,
    row.period_end,
    row.updated_at ?? null,
  ]);

  return {
    sql: `
      WITH actual AS (
        SELECT
          'shift_period_lock' AS source,
          id, status, period_start, period_end, updated_at
        FROM hr_payroll_period_locks
        WHERE salon_id=?
          AND status='locked'
          AND period_start<=?
          AND period_end>=?

        UNION ALL

        SELECT
          'payroll_period',
          id, status, month_start, month_end, updated_at
        FROM payroll_periods
        WHERE salon_id=?
          AND status IN ('closed','approved','paid','locked')
          AND month_start<=?
          AND month_end>=?
      ),
      expected AS (
        SELECT
          json_extract(value, '$[0]'),
          json_extract(value, '$[1]'),
          json_extract(value, '$[2]'),
          json_extract(value, '$[3]'),
          json_extract(value, '$[4]'),
          json_extract(value, '$[5]')
        FROM json_each(?)
      )
      INSERT INTO booking_availability_cas_guard (id)
      SELECT NULL
      WHERE EXISTS (
        SELECT * FROM actual
        EXCEPT SELECT * FROM expected
      )
      OR EXISTS (
        SELECT * FROM expected
        EXCEPT SELECT * FROM actual
      )
    `,
    params: [
      salonId, rangeTo, rangeFrom,
      salonId, rangeTo, rangeFrom,
      JSON.stringify(expected),
    ],
  };
}

async function commitShiftAssignmentPlan(
  db, salonId, revision, plan, mutation, auditStatement,
  adjustmentStatement, payrollGuard
) {
  const statements = [];

  function appendMutation(statement) {
    if (!statement) return;

    statements.push(statement);

    if (!db.__fakeD1) {
      statements.push({
        sql: `INSERT INTO booking_availability_cas_guard (id)
              SELECT NULL WHERE changes() <> 1`,
        params: [],
      });
    }
  }

  if (!db.__fakeD1) {
    statements.push({
      sql: `INSERT INTO booking_availability_cas_guard (id)
        SELECT NULL WHERE COALESCE((
          SELECT revision FROM booking_availability_revisions
          WHERE salon_id=?
        ), 0) <> ?`,
      params: [salonId, revision],
    });
  }

  if (!db.__fakeD1) {
    statements.push(payrollGuard);
  }

  for (const statement of plan.statements) {
    appendMutation(statement);
  }

  if (!db.__fakeD1) {
    statements.push({
      sql: `INSERT INTO booking_availability_cas_guard (id)
        SELECT NULL WHERE EXISTS (
          SELECT 1 FROM hr_shift_assignments
          WHERE ${plan.condition}
        )`,
      params: plan.params,
    });
  }

  appendMutation(mutation);
  appendMutation(adjustmentStatement);
  appendMutation(auditStatement);

  try {
    await dbBatch(db, statements);
  } catch (error) {
    if (/booking_availability_cas_guard/i.test(
      String(error?.message || '')
    )) {
      const conflict = new Error('shift_assignment_concurrent_modification');
      conflict.status = 409;
      conflict.code = 'core_hr:concurrent_modification';
      throw conflict;
    }

    throw error;
  }
}

async function shiftAssignmentRevision(db, salonId) {
  if (db.__fakeD1) return null;

  const row = await dbFirst(
    db,
    'SELECT revision FROM booking_availability_revisions WHERE salon_id=?',
    [salonId]
  );

  return Number(row?.revision ?? 0);
}

export async function createShiftAssignment(db, salonId, data, actor = {}) {
  const revision = await shiftAssignmentRevision(db, salonId);
  const now = nowIso();
  const id = requiredId(data.id || generatedId('shift_assignment'));
  const employeeId = requiredId(data.employeeId || data.employee_id, 'employeeId');
  const effectiveFrom = dateKey(data.effectiveFrom || data.effective_from, 'effectiveFrom');
  const effectiveToRaw = optionalText(data.effectiveTo || data.effective_to);
  const effectiveTo = effectiveToRaw ? dateKey(effectiveToRaw, 'effectiveTo') : null;
  if (effectiveTo && effectiveTo < effectiveFrom) throw Object.assign(new Error('effective_range_invalid'), { code: 'core_hr:invalid_date_range' });
  const templateId = optionalText(data.shiftTemplateId || data.shift_template_id) || null;
  const template = templateId ? await dbFirst(db, 'SELECT * FROM hr_shift_templates WHERE salon_id=? AND id=?', [salonId, templateId]) : null;
  if (templateId && !template) rowNotFound('shift_template');
  const snapshot = data.snapshot || template || {};
  const row = [id, salonId, employeeId, templateId, effectiveFrom, effectiveTo,
    cleanText(data.assignmentType || data.assignment_type || 'permanent'),
    cleanText(data.status || 'published'), optionalText(data.reason) || null, jsonObject(snapshot),
    optionalText(actor.uid) || null, now, now];

  const saved = Object.fromEntries([
    'id','salon_id','employee_id','shift_template_id',
    'effective_from','effective_to','assignment_type',
    'status','reason','snapshot_json','created_by_uid',
    'created_at','updated_at',
  ].map((key, index) => [key, row[index]]));

  const plan = await planShiftAssignmentReplacement(
    db, salonId, employeeId, id,
    effectiveFrom, effectiveTo, data, actor, now
  );

  const mutation = {
    sql: `INSERT INTO hr_shift_assignments
      (id,salon_id,employee_id,shift_template_id,
       effective_from,effective_to,assignment_type,
       status,reason,snapshot_json,created_by_uid,
       created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    params: row,
  };

  const { rangeFrom, rangeTo } = shiftAssignmentPayrollRange(
    effectiveFrom, effectiveTo, null,
    plan.overlappingRows
  );

  const lockedPeriods = await assertUnlockedOrAdjustmentAllowed(
    db, salonId, rangeFrom, rangeTo, data
  );

  const payrollGuard = shiftAssignmentPayrollGuard(
    salonId, rangeFrom, rangeTo, lockedPeriods
  );

  const adjustment = shiftAssignmentAdjustmentStatement(
    salonId,
    {
      lockedPeriods,
      employeeId,
      changeType: 'shift_assignment_after_payroll_lock',
      dateFrom: rangeFrom,
      dateTo: rangeTo,
      before: null,
      after: saved,
      reason: data.reason,
    },
    actor
  );

  await commitShiftAssignmentPlan(
    db, salonId, revision, plan, mutation,
    shiftAssignmentAuditStatement(
      salonId, actor, 'create', null, saved, data.reason
    ),
    adjustment,
    payrollGuard
  );

  return saved;
}

export async function updateShiftAssignment(db, salonId, idValue, data, actor = {}) {
  const revision = await shiftAssignmentRevision(db, salonId);
  const id = requiredId(idValue, 'id');
  const before = await dbFirst(db, 'SELECT * FROM hr_shift_assignments WHERE salon_id=? AND id=?', [salonId, id]);
  if (!before) rowNotFound('shift_assignment');
  const now = nowIso();
  const effectiveFromRaw = data.effectiveFrom ?? data.effective_from;
  const effectiveToRaw = data.effectiveTo ?? data.effective_to;
  const effectiveFrom = effectiveFromRaw === undefined ? before.effective_from : dateKey(effectiveFromRaw, 'effectiveFrom');
  const effectiveTo = effectiveToRaw === undefined
    ? before.effective_to
    : (effectiveToRaw === null || effectiveToRaw === '' ? null : dateKey(effectiveToRaw, 'effectiveTo'));
  if (effectiveTo && effectiveTo < effectiveFrom) throw Object.assign(new Error('shift_assignment_range_invalid'), { code: 'core_hr:invalid_date_range' });

  const status = optionalText(data.status) || before.status;
  const assignmentType = optionalText(data.assignmentType || data.assignment_type) || before.assignment_type;
  const templateIdRaw = data.shiftTemplateId ?? data.shift_template_id;
  const shiftTemplateId = templateIdRaw === undefined ? before.shift_template_id : (optionalText(templateIdRaw) || null);
  let template = null;
  if (shiftTemplateId) {
    template = await dbFirst(db, 'SELECT * FROM hr_shift_templates WHERE salon_id=? AND id=?', [salonId, shiftTemplateId]);
    if (!template) rowNotFound('shift_template');
  }
  const snapshotJson = data.snapshot === undefined ? before.snapshot_json : jsonObject(data.snapshot || template || {});


  const saved = {
    ...before,
    shift_template_id: shiftTemplateId,
    effective_from: effectiveFrom,
    effective_to: effectiveTo,
    assignment_type: assignmentType,
    status,
    reason: optionalText(data.reason) || before.reason,
    snapshot_json: snapshotJson,
    updated_at: now,
  };

  const plan = await planShiftAssignmentReplacement(
    db, salonId, before.employee_id, id,
    effectiveFrom, effectiveTo, data, actor, now
  );

  const cas = assignmentSnapshotCondition(db, before);

  const mutation = {
    sql: `UPDATE hr_shift_assignments
      SET shift_template_id=?, effective_from=?, effective_to=?,
          assignment_type=?, status=?, reason=COALESCE(?, reason),
          snapshot_json=?, updated_at=?
      WHERE salon_id=? AND id=?` + cas.sql,
    params: [
      shiftTemplateId, effectiveFrom, effectiveTo,
      assignmentType, status,
      optionalText(data.reason) || null,
      snapshotJson, now, salonId, id, ...cas.params,
    ],
  };

  const { rangeFrom, rangeTo } = shiftAssignmentPayrollRange(
    effectiveFrom, effectiveTo, before,
    plan.overlappingRows
  );

  const lockedPeriods = await assertUnlockedOrAdjustmentAllowed(
    db, salonId, rangeFrom, rangeTo, data
  );

  const payrollGuard = shiftAssignmentPayrollGuard(
    salonId, rangeFrom, rangeTo, lockedPeriods
  );

  const adjustment = shiftAssignmentAdjustmentStatement(
    salonId,
    {
      lockedPeriods,
      employeeId: before.employee_id,
      changeType: 'shift_assignment_update_after_payroll_lock',
      dateFrom: rangeFrom,
      dateTo: rangeTo,
      before,
      after: saved,
      reason: data.reason,
    },
    actor
  );

  await commitShiftAssignmentPlan(
    db, salonId, revision, plan, mutation,
    shiftAssignmentAuditStatement(
      salonId, actor, 'update', before, saved, data.reason
    ),
    adjustment,
    payrollGuard
  );

  return saved;
}


export async function cancelShiftAssignment(db, salonId, idValue, data = {}, actor = {}) {
  const payload = {
    status: 'cancelled',
    reason: data.reason || 'cancelled',
    allowLockedPeriodAdjustment: data.allowLockedPeriodAdjustment ?? data.allow_locked_period_adjustment,
  };
  if (data.effectiveTo !== undefined || data.effective_to !== undefined) {
    payload.effectiveTo = data.effectiveTo ?? data.effective_to;
  }
  return updateShiftAssignment(db, salonId, idValue, payload, actor);
}

function isOperationalScheduleExceptionStatus(status) {
  return status === 'approved' || status === 'active';
}

async function assertNoOperationalScheduleExceptionOverlap(db, salonId, employeeId, dateFrom, dateTo, excludeId = null) {
  const overlap = await dbFirst(db,
    `SELECT id, date_from, date_to, exception_type, status
       FROM hr_schedule_exceptions
      WHERE salon_id=? AND employee_id=? AND status IN ('approved','active')
        ${excludeId ? 'AND id!=?' : ''}
        AND date_from<=? AND date_to>=?
      LIMIT 1`,
    excludeId
      ? [salonId, employeeId, excludeId, dateTo, dateFrom]
      : [salonId, employeeId, dateTo, dateFrom]);
  if (overlap) {
    throw Object.assign(new Error('schedule_exception_conflict'), {
      code: 'core_hr:schedule_exception_conflict',
      details: { overlappingExceptionId: overlap.id },
    });
  }
}

export async function createScheduleException(db, salonId, data, actor = {}) {
  const now = nowIso();
  const id = requiredId(data.id || generatedId('schedule_exception'));
  const employeeId = requiredId(data.employeeId || data.employee_id, 'employeeId');
  const from = dateKey(data.dateFrom || data.date_from, 'dateFrom');
  const to = dateKey(data.dateTo || data.date_to || from, 'dateTo');
  if (to < from) throw Object.assign(new Error('exception_range_invalid'), { code: 'core_hr:invalid_date_range' });
  const lockedPeriods = await assertUnlockedOrAdjustmentAllowed(db, salonId, from, to, data);
  const status = cleanText(data.status || 'approved');
  if (isOperationalScheduleExceptionStatus(status)) {
    await assertNoOperationalScheduleExceptionOverlap(db, salonId, employeeId, from, to);
  }
  const row = [id, salonId, employeeId, from, to, requiredText(data.exceptionType || data.exception_type, 'exceptionType'),
    optionalText(data.shiftTemplateId || data.shift_template_id) || null, activeFlag(data.enabled, 1),
    timeValue(data.startTime || data.start_time, 'startTime'), timeValue(data.endTime || data.end_time, 'endTime'),
    optionalText(data.note) || null, status, optionalText(data.approvedByUid || actor.uid) || null,
    optionalText(actor.uid) || null, now, now];
  await dbBatch(db, [{ sql: `INSERT INTO hr_schedule_exceptions
    (id,salon_id,employee_id,date_from,date_to,exception_type,shift_template_id,enabled,start_time,end_time,note,status,approved_by_uid,created_by_uid,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, params: row }]);
  const saved = await dbFirst(db, 'SELECT * FROM hr_schedule_exceptions WHERE salon_id=? AND id=?', [salonId, id]);
  await recordShiftPayrollAdjustment(db, salonId, {
    lockedPeriods, employeeId, changeType: 'schedule_exception_after_payroll_lock', sourceEntityType: 'schedule_exception',
    sourceEntityId: id, dateFrom: from, dateTo: to, before: null, after: saved, reason: data.note,
  }, actor);
  await audit(db, salonId, actor, 'create', 'schedule_exception', id, null, saved, data.note);
  return saved;
}

export async function listScheduleExceptions(db, salonId, query = {}) {
  const employeeId = optionalText(query.employeeId || query.employee_id);
  return dbAll(db, `SELECT * FROM hr_schedule_exceptions WHERE salon_id=? ${employeeId ? 'AND employee_id=?' : ''}
    ORDER BY date_from DESC`, employeeId ? [salonId, employeeId] : [salonId]);
}


export async function updateScheduleException(db, salonId, idValue, data, actor = {}) {
  const id = requiredId(idValue, 'id');
  const before = await dbFirst(db, 'SELECT * FROM hr_schedule_exceptions WHERE salon_id=? AND id=?', [salonId, id]);
  if (!before) rowNotFound('schedule_exception');
  const now = nowIso();
  const lockedPeriods = await assertUnlockedOrAdjustmentAllowed(db, salonId, before.date_from, before.date_to, data);
  const status = optionalText(data.status) || before.status;
  const enabled = data.enabled === undefined ? before.enabled : activeFlag(data.enabled, before.enabled);
  if (isOperationalScheduleExceptionStatus(status)) {
    await assertNoOperationalScheduleExceptionOverlap(
      db,
      salonId,
      before.employee_id,
      before.date_from,
      before.date_to,
      id
    );
  }
  await dbBatch(db, [{
    sql: `UPDATE hr_schedule_exceptions SET status=?, enabled=?, note=COALESCE(?, note), updated_at=? WHERE salon_id=? AND id=?`,
    params: [status, enabled, optionalText(data.note) || null, now, salonId, id],
  }]);
  const saved = await dbFirst(db, 'SELECT * FROM hr_schedule_exceptions WHERE salon_id=? AND id=?', [salonId, id]);
  await recordShiftPayrollAdjustment(db, salonId, {
    lockedPeriods, employeeId: before.employee_id, changeType: 'schedule_exception_update_after_payroll_lock', sourceEntityType: 'schedule_exception',
    sourceEntityId: id, dateFrom: before.date_from, dateTo: before.date_to, before, after: saved, reason: data.note,
  }, actor);
  await audit(db, salonId, actor, 'update', 'schedule_exception', id, before, saved, data.note);
  return saved;
}


function normalizeWorkingHourOverrideRows(
  rows
) {
  const byDate =
    new Map();

  for (
    const input of
    Array.isArray(rows)
      ? rows
      : []
  ) {
    const date =
      dateKey(
        input?.date,
        'date'
      );

    const enabled =
      activeFlag(
        input?.enabled,
        1
      ) === 1;

    const startTime =
      enabled
        ? timeValue(
            input?.start ??
              input?.startTime ??
              input?.start_time,
            'startTime',
            false
          )
        : null;

    const endTime =
      enabled
        ? timeValue(
            input?.end ??
              input?.endTime ??
              input?.end_time,
            'endTime',
            false
          )
        : null;

    byDate.set(
      date,
      {
        date,
        enabled,
        startTime,
        endTime,
        note:
          optionalText(
            input?.note
          ) || null,
      }
    );
  }

  return Array
    .from(
      byDate.values()
    )
    .sort(
      (left, right) =>
        left.date.localeCompare(
          right.date
        )
    );
}

function workingHourOverrideSignature(
  row
) {
  if (!row) {
    return '';
  }

  return JSON.stringify({
    enabled:
      row.enabled === true,

    startTime:
      row.enabled
        ? cleanText(
            row.startTime
          )
        : '',

    endTime:
      row.enabled
        ? cleanText(
            row.endTime
          )
        : '',

    note:
      cleanText(
        row.note
      ),
  });
}

function workingHourOverrideMap(
  rows
) {
  return new Map(
    normalizeWorkingHourOverrideRows(
      rows
    ).map(
      (row) => [
        row.date,
        row,
      ]
    )
  );
}

function workingHourOverrideRowsEqual(
  left,
  right
) {
  const a =
    normalizeWorkingHourOverrideRows(
      left
    );

  const b =
    normalizeWorkingHourOverrideRows(
      right
    );

  if (
    a.length !==
    b.length
  ) {
    return false;
  }

  return a.every(
    (row, index) =>
      row.date ===
        b[index]?.date &&
      workingHourOverrideSignature(
        row
      ) ===
        workingHourOverrideSignature(
          b[index]
        )
  );
}

function isApprovedWorkingHourException(
  row
) {
  const type =
    cleanText(
      row?.exception_type
    ).toLowerCase();

  return (
    cleanText(
      row?.status
    ).toLowerCase() ===
      'approved' &&
    (
      type === 'custom' ||
      type === 'off'
    )
  );
}

function exceptionRangeBounds(
  row
) {
  const from =
    dateKey(
      row?.date_from,
      'dateFrom'
    );

  const to =
    dateKey(
      row?.date_to ||
        row?.date_from,
      'dateTo'
    );

  if (
    to < from
  ) {
    throw Object.assign(
      new Error(
        'exception_range_invalid'
      ),
      {
        code:
          'core_hr:invalid_date_range',
      }
    );
  }

  return {
    from,
    to,
  };
}

function exceptionRangeContainsAny(
  row,
  dates
) {
  const {
    from,
    to,
  } =
    exceptionRangeBounds(
      row
    );

  for (
    const date of dates
  ) {
    if (
      date >= from &&
      date <= to
    ) {
      return true;
    }
  }

  return false;
}

function expandExceptionRangeDates(
  row
) {
  const {
    from,
    to,
  } =
    exceptionRangeBounds(
      row
    );

  const dates = [];

  let cursor =
    from;

  let guard =
    0;

  while (
    cursor <= to
  ) {
    dates.push(
      cursor
    );

    cursor =
      addDays(
        cursor,
        1
      );

    guard += 1;

    if (
      guard > 3700
    ) {
      throw Object.assign(
        new Error(
          'working_hour_exception_range_too_large'
        ),
        {
          code:
            'core_hr:working_hour_exception_range_too_large',
        }
      );
    }
  }

  return dates;
}

function projectWorkingHourScheduleExceptions(
  rows
) {
  const projected =
    new Map();

  const operational =
    (
      Array.isArray(rows)
        ? rows
        : []
    )
      .filter(
        isApprovedWorkingHourException
      )
      .slice()
      .sort(
        (left, right) => {
          const created =
            cleanText(
              left?.created_at
            ).localeCompare(
              cleanText(
                right?.created_at
              )
            );

          if (created) {
            return created;
          }

          const updated =
            cleanText(
              left?.updated_at
            ).localeCompare(
              cleanText(
                right?.updated_at
              )
            );

          if (updated) {
            return updated;
          }

          return cleanText(
            left?.id
          ).localeCompare(
            cleanText(
              right?.id
            )
          );
        }
      );

  for (
    const row of operational
  ) {
    const type =
      cleanText(
        row.exception_type
      ).toLowerCase();

    if (
      type === 'custom' &&
      activeFlag(
        row.enabled,
        0
      ) !== 1
    ) {
      continue;
    }

    const dates =
      expandExceptionRangeDates(
        row
      );

    for (
      const date of dates
    ) {
      if (
        type === 'off'
      ) {
        projected.set(
          date,
          {
            date,
            enabled: false,
            startTime: null,
            endTime: null,
            note:
              optionalText(
                row.note
              ) || null,
          }
        );

        continue;
      }

      projected.set(
        date,
        {
          date,
          enabled: true,
          startTime:
            timeValue(
              row.start_time,
              'startTime',
              false
            ),
          endTime:
            timeValue(
              row.end_time,
              'endTime',
              false
            ),
          note:
            optionalText(
              row.note
            ) || null,
        }
      );
    }
  }

  return Array
    .from(
      projected.values()
    )
    .sort(
      (left, right) =>
        left.date.localeCompare(
          right.date
        )
    );
}

export async function syncWorkingHourScheduleExceptions(
  db,
  salonId,
  data,
  actor = {}
) {
  const employeeId =
    requiredId(
      data.employeeId ||
        data.employee_id,
      'employeeId'
    );

  const expected =
    normalizeWorkingHourOverrideRows(
      data.expectedOverrides ||
        data.expected_overrides ||
        []
    );

  const desired =
    normalizeWorkingHourOverrideRows(
      data.desiredOverrides ||
        data.desired_overrides ||
        []
    );

  const currentRows =
    await dbAll(
      db,
      `SELECT *
       FROM hr_schedule_exceptions e
       WHERE e.salon_id=?
         AND e.employee_id=?
         AND NOT EXISTS (
           SELECT 1
             FROM employee_weekly_rest_rescheduling r
            WHERE r.salon_id=e.salon_id
              AND r.employee_id=e.employee_id
              AND r.status='active'
              AND r.original_rest_exception_id=e.id
         )
       ORDER BY e.date_from DESC`,
      [
        salonId,
        employeeId,
      ]
    );

  const currentProjection =
    projectWorkingHourScheduleExceptions(
      currentRows
    );

  // WORKING_HOUR_SYNC_SEMANTIC_IDEMPOTENCY_V1
  // If Core already equals the requested desired state, this is a safe replay
  // of the same logical operation. Return success before the stale-expected
  // check; divergent current state still goes through the concurrency guard.
  if (
    workingHourOverrideRowsEqual(
      currentProjection,
      desired
    )
  ) {
    return {
      employee_id:
        employeeId,

      changed:
        false,

      created_count:
        0,

      cancelled_count:
        0,

      rows:
        currentRows,

      overrides:
        currentProjection,

      idempotent_replay:
        true,
    };
  }

  if (
    !workingHourOverrideRowsEqual(
      currentProjection,
      expected
    )
  ) {
    throw Object.assign(
      new Error(
        'working_hour_exceptions_changed'
      ),
      {
        code:
          'core_hr:working_hour_exceptions_changed',
      }
    );
  }

  const currentMap =
    workingHourOverrideMap(
      currentProjection
    );

  const desiredMap =
    workingHourOverrideMap(
      desired
    );

  const allDates =
    new Set([
      ...currentMap.keys(),
      ...desiredMap.keys(),
    ]);

  const changedDates =
    new Set(
      Array
        .from(
          allDates
        )
        .filter(
          (date) =>
            workingHourOverrideSignature(
              currentMap.get(
                date
              )
            ) !==
            workingHourOverrideSignature(
              desiredMap.get(
                date
              )
            )
        )
    );

  if (
    !changedDates.size
  ) {
    return {
      employee_id:
        employeeId,

      changed:
        false,

      created_count:
        0,

      cancelled_count:
        0,

      rows:
        currentRows,

      overrides:
        currentProjection,
    };
  }

  const managedRows =
    currentRows.filter(
      isApprovedWorkingHourException
    );

  const touched =
    new Map();

  const expandedDates =
    new Set(
      changedDates
    );

  let expanded = true;

  while (expanded) {
    expanded = false;

    for (
      const row of managedRows
    ) {
      const id =
        cleanText(
          row.id
        );

      if (
        !id ||
        touched.has(id) ||
        !exceptionRangeContainsAny(
          row,
          expandedDates
        )
      ) {
        continue;
      }

      touched.set(
        id,
        row
      );

      for (
        const date of
        expandExceptionRangeDates(
          row
        )
      ) {
        if (
          !expandedDates.has(
            date
          )
        ) {
          expandedDates.add(
            date
          );

          expanded = true;
        }
      }
    }
  }

  const shiftConflicts =
    currentRows.filter(
      (row) =>
        cleanText(
          row.status
        ).toLowerCase() ===
          'approved' &&
        cleanText(
          row.exception_type
        ).toLowerCase() ===
          'shift' &&
        exceptionRangeContainsAny(
          row,
          expandedDates
        )
    );

  if (
    shiftConflicts.length
  ) {
    throw Object.assign(
      new Error(
        'working_hour_exception_shift_conflict'
      ),
      {
        code:
          'core_hr:working_hour_exception_shift_conflict',

        conflictingExceptionIds:
          shiftConflicts
            .map(
              (row) =>
                cleanText(
                  row.id
                )
            )
            .filter(Boolean),
      }
    );
  }

  const touchedDates =
    new Set();

  for (
    const row of
    touched.values()
  ) {
    const {
      from,
      to,
    } =
      exceptionRangeBounds(
        row
      );

    await assertUnlockedOrAdjustmentAllowed(
      db,
      salonId,
      from,
      to,
      {}
    );

    for (
      const date of
      expandExceptionRangeDates(
        row
      )
    ) {
      touchedDates.add(
        date
      );
    }
  }

  for (
    const date of changedDates
  ) {
    if (
      touchedDates.has(
        date
      )
    ) {
      continue;
    }

    await assertUnlockedOrAdjustmentAllowed(
      db,
      salonId,
      date,
      date,
      {}
    );
  }

  const finalRows = [];

  for (
    const date of
    Array
      .from(
        expandedDates
      )
      .sort()
  ) {
    const source =
      changedDates.has(
        date
      )
        ? desiredMap.get(
            date
          )
        : currentMap.get(
            date
          );

    if (!source) {
      continue;
    }

    finalRows.push({
      ...source,
      date,
    });
  }

  const now =
    nowIso();

  const statements = [];

  const createdRows = [];

  for (
    const override of finalRows
  ) {
    const id =
      generatedId(
        'schedule_exception'
      );

    const exceptionType =
      override.enabled
        ? 'custom'
        : 'off';

    const row = {
      id,
      salon_id:
        salonId,
      employee_id:
        employeeId,
      date_from:
        override.date,
      date_to:
        override.date,
      exception_type:
        exceptionType,
      shift_template_id:
        null,
      enabled:
        1,
      start_time:
        override.enabled
          ? override.startTime
          : null,
      end_time:
        override.enabled
          ? override.endTime
          : null,
      note:
        override.note ||
        null,
      status:
        'approved',
      approved_by_uid:
        optionalText(
          actor.uid
        ) || null,
      created_by_uid:
        optionalText(
          actor.uid
        ) || null,
      created_at:
        now,
      updated_at:
        now,
    };

    createdRows.push(
      row
    );

    statements.push({
      sql:
        `INSERT INTO hr_schedule_exceptions
         (id,salon_id,employee_id,date_from,date_to,exception_type,shift_template_id,enabled,start_time,end_time,note,status,approved_by_uid,created_by_uid,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,

      params: [
        row.id,
        row.salon_id,
        row.employee_id,
        row.date_from,
        row.date_to,
        row.exception_type,
        row.shift_template_id,
        row.enabled,
        row.start_time,
        row.end_time,
        row.note,
        row.status,
        row.approved_by_uid,
        row.created_by_uid,
        row.created_at,
        row.updated_at,
      ],
    });

    statements.push({
      sql:
        `INSERT INTO hr_shift_audit_log
         (id,salon_id,actor_uid,action,entity_type,entity_id,before_json,after_json,reason,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,

      params: [
        generatedId(
          'shift_audit'
        ),
        salonId,
        optionalText(
          actor.uid
        ) || null,
        'create',
        'schedule_exception',
        row.id,
        null,
        JSON.stringify(
          row
        ),
        'sync_working_hour_overrides',
        now,
      ],
    });
  }

  for (
    const before of
    touched.values()
  ) {
    const after = {
      ...before,
      status:
        'cancelled',
      enabled:
        0,
      updated_at:
        now,
    };

    statements.push({
      sql:
        `UPDATE hr_schedule_exceptions
         SET status='cancelled',
             enabled=0,
             updated_at=?
         WHERE salon_id=?
           AND id=?`,

      params: [
        now,
        salonId,
        before.id,
      ],
    });

    statements.push({
      sql:
        `INSERT INTO hr_shift_audit_log
         (id,salon_id,actor_uid,action,entity_type,entity_id,before_json,after_json,reason,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,

      params: [
        generatedId(
          'shift_audit'
        ),
        salonId,
        optionalText(
          actor.uid
        ) || null,
        'cancel',
        'schedule_exception',
        before.id,
        JSON.stringify(
          before
        ),
        JSON.stringify(
          after
        ),
        'sync_working_hour_overrides',
        now,
      ],
    });
  }

  if (
    statements.length
  ) {
    await dbBatch(
      db,
      statements
    );
  }

  const refreshedRows =
    await dbAll(
      db,
      `SELECT *
       FROM hr_schedule_exceptions e
       WHERE e.salon_id=?
         AND e.employee_id=?
         AND NOT EXISTS (
           SELECT 1
             FROM employee_weekly_rest_rescheduling r
            WHERE r.salon_id=e.salon_id
              AND r.employee_id=e.employee_id
              AND r.status='active'
              AND r.original_rest_exception_id=e.id
         )
       ORDER BY e.date_from DESC`,
      [
        salonId,
        employeeId,
      ]
    );

  const refreshedProjection =
    projectWorkingHourScheduleExceptions(
      refreshedRows
    );

  if (
    !workingHourOverrideRowsEqual(
      refreshedProjection,
      desired
    )
  ) {
    throw Object.assign(
      new Error(
        'working_hour_exception_verification_failed'
      ),
      {
        code:
          'core_hr:working_hour_exception_verification_failed',
      }
    );
  }

  return {
    employee_id:
      employeeId,

    changed:
      true,

    created_count:
      createdRows.length,

    cancelled_count:
      touched.size,

    rows:
      refreshedRows,

    overrides:
      refreshedProjection,
  };
}

function employeeOperationalOnDate(row, date) {
  // Canonical staff resources predate the HR projection and remain a supported
  // booking resource when no HR row exists. Absence of an HR projection is not
  // evidence of inactivity; once HR lifecycle evidence exists it is authoritative.
  if (!row) return true;
  const hasProfile =
    Number(row.has_profile) === 1 ||
    cleanText(row.profile_status) !== "";
  const hasEmployment =
    Number(row.has_employment) === 1 ||
    cleanText(row.employment_status) !== "" ||
    cleanText(row.start_date) !== "" ||
    cleanText(row.end_date) !== "";

  if (!hasProfile && !hasEmployment) return true;
  if (!hasProfile || !hasEmployment) return false;

  const profileStatus = cleanText(row.profile_status).toLowerCase();
  const employmentStatus = cleanText(row.employment_status).toLowerCase();
  return profileStatus === 'active' &&
    employmentStatus === 'active' &&
    (!cleanText(row.start_date) || date >= cleanText(row.start_date)) &&
    (!cleanText(row.end_date) || date <= cleanText(row.end_date));
}

function employeeHistoricallyOperationalOnDate(row, date) {
  // Current inactive lifecycle flags do not erase shifts that were effective
  // before an employee's recorded end date. This path is reserved for locked
  // payroll reconciliation; normal scheduling continues to require active
  // profile and employment status through employeeOperationalOnDate.
  if (!row) return true;
  const hasProfile =
    Number(row.has_profile) === 1 ||
    cleanText(row.profile_status) !== "";
  const hasEmployment =
    Number(row.has_employment) === 1 ||
    cleanText(row.employment_status) !== "" ||
    cleanText(row.start_date) !== "" ||
    cleanText(row.end_date) !== "";

  if (!hasProfile && !hasEmployment) return true;
  if (!hasProfile || !hasEmployment) return false;

  return (!cleanText(row.start_date) || date >= cleanText(row.start_date)) &&
    (!cleanText(row.end_date) || date <= cleanText(row.end_date));
}

function employeeOperationalForResolution(row, date, runtime = {}) {
  return runtime.allowInactiveHistoricalPayroll === true
    ? employeeHistoricallyOperationalOnDate(row, date)
    : employeeOperationalOnDate(row, date);
}

function inactiveShiftResult(employeeId, date) {
  return {
    source: 'none',
    date,
    employee_id: employeeId,
    operational: false,
    blocked_reason: 'employee_not_active',
  };
}

async function resolveEmployeeBaseShift(
  db,
  salonId,
  employeeIdValue,
  dateValue,
  runtime = {}
) {
  const employeeId = requiredId(employeeIdValue, 'employeeId');
  const date = dateKey(dateValue, 'date');
  const employeeState = await dbFirst(
    db,
    `SELECT employee_id,
            MAX(has_profile) AS has_profile,
            MAX(has_employment) AS has_employment,
            MAX(profile_status) AS profile_status,
            MAX(employment_status) AS employment_status,
            MAX(start_date) AS start_date,
            MAX(end_date) AS end_date
       FROM (
         SELECT p.id AS employee_id,
                1 AS has_profile,
                0 AS has_employment,
                p.status AS profile_status,
                NULL AS employment_status,
                NULL AS start_date,
                NULL AS end_date
           FROM employee_profiles p
          WHERE p.salon_id=? AND p.id=?
         UNION ALL
         SELECT e.employee_id AS employee_id,
                0 AS has_profile,
                1 AS has_employment,
                NULL AS profile_status,
                e.employment_status AS employment_status,
                e.start_date AS start_date,
                e.end_date AS end_date
           FROM employee_employment e
          WHERE e.salon_id=? AND e.employee_id=?
       ) lifecycle
      GROUP BY employee_id
      LIMIT 1`,
    [salonId, employeeId, salonId, employeeId]
  );
  if (!employeeOperationalForResolution(employeeState, date, runtime)) {
    return inactiveShiftResult(employeeId, date);
  }
  const exception = await dbFirst(db, `SELECT e.*, t.name AS shift_name, t.start_time AS template_start_time,
    t.end_time AS template_end_time, t.crosses_midnight, t.break_minutes, t.late_grace_minutes,
    0 AS early_leave_grace_minutes, t.attendance_lock_enabled, t.attendance_lock_after_minutes,
    t.overtime_after_minutes
    FROM hr_schedule_exceptions e LEFT JOIN hr_shift_templates t ON t.id=e.shift_template_id AND t.salon_id=e.salon_id
    WHERE e.salon_id=? AND e.employee_id=? AND e.status IN ('approved','active') AND (e.exception_type='off' OR e.enabled=1) AND e.date_from<=? AND e.date_to>=?
    AND NOT EXISTS (
      SELECT 1
      FROM employee_weekly_rest_rescheduling r
      WHERE r.salon_id=e.salon_id
        AND r.employee_id=e.employee_id
        AND r.status='active'
        AND r.original_rest_exception_id=e.id
    )
    ORDER BY e.created_at DESC LIMIT 1`, [salonId, employeeId, date, date]);

  const weeklySchedule = await dbFirst(db, `SELECT s.*, t.name AS shift_name, t.code AS shift_code,
    t.start_time AS template_start_time, t.end_time AS template_end_time, t.crosses_midnight,
    t.break_minutes, t.late_grace_minutes, 0 AS early_leave_grace_minutes,
    t.attendance_lock_enabled, t.attendance_lock_after_minutes, t.overtime_after_minutes
    FROM hr_work_schedules s
    LEFT JOIN hr_shift_templates t ON t.id=s.shift_template_id AND t.salon_id=s.salon_id
    WHERE s.salon_id=? AND s.employee_id=? AND s.weekday=?
      AND (s.effective_from IS NULL OR s.effective_from<=?)
      AND (s.effective_to IS NULL OR s.effective_to>=?)
    ORDER BY COALESCE(s.effective_from,'0000-01-01') DESC, s.updated_at DESC LIMIT 1`,
    [salonId, employeeId, weekdayNumber(date), date, date]);

  const assignment = await dbFirst(db, `SELECT a.*, t.name AS shift_name,
    t.start_time AS template_start_time,
    t.end_time AS template_end_time,
    t.crosses_midnight,
    t.break_minutes,
    t.late_grace_minutes,
    0 AS early_leave_grace_minutes,
    t.attendance_lock_enabled,
    t.attendance_lock_after_minutes,
    t.overtime_after_minutes
    FROM hr_shift_assignments a
    LEFT JOIN hr_shift_templates t ON t.id=a.shift_template_id AND t.salon_id=a.salon_id
    WHERE a.salon_id=? AND a.employee_id=? AND a.status='published' AND a.effective_from<=?
      AND (a.effective_to IS NULL OR a.effective_to>=?) ORDER BY a.effective_from DESC LIMIT 1`,
    [salonId, employeeId, date, date]);

  if (exception) {
    const exceptionType = cleanText(exception.exception_type);
    if (exceptionType === 'custom' && !exception.shift_template_id) {
      const base = weeklySchedule && Number(weeklySchedule.active) === 1 ? weeklySchedule : assignment;
      return {
        source: 'exception',
        date,
        ...exception,
        late_grace_minutes: base?.late_grace_minutes ?? 0,
        early_leave_grace_minutes: 0,
        attendance_lock_enabled: base?.attendance_lock_enabled ?? 0,
        attendance_lock_after_minutes: base?.attendance_lock_after_minutes ?? 30,
        break_minutes: base?.break_minutes ?? 0,
        overtime_after_minutes: base?.overtime_after_minutes ?? 0,
      };
    }
    return { source: 'exception', date, ...exception };
  }

  if (weeklySchedule) {
    if (Number(weeklySchedule.active) !== 1) {
      return { source: 'weekly_schedule', date, exception_type: 'off', ...weeklySchedule };
    }
    return { source: 'weekly_schedule', date, ...weeklySchedule };
  }

  return assignment
    ? { source: 'assignment', date, ...assignment }
    : { source: 'none', date, employee_id: employeeId };
}


async function activeWeeklyRestWorkAssignmentForShift(
  db,
  salonId,
  employeeId,
  date
) {
  if (
    db?.__fakeD1 &&
    typeof db.rows === 'function'
  ) {
    try {
      return (
        db.rows(
          'employee_weekly_rest_work_assignments'
        )
          .filter(
            (row) =>
              row.salon_id === salonId &&
              cleanText(row.employee_id) === employeeId &&
              cleanText(row.rest_date) === date &&
              ['assigned', 'completed'].includes(cleanText(row.status).toLowerCase())
          )
          .slice()
          .sort(
            (left, right) =>
              cleanText(right.created_at).localeCompare(
                cleanText(left.created_at)
              )
          )[0] || null
      );
    } catch {
      return null;
    }
  }

  return dbFirst(
    db,
    'SELECT * FROM employee_weekly_rest_work_assignments ' +
      'WHERE salon_id=? AND employee_id=? AND rest_date=? AND status IN (\'assigned\',\'completed\') ' +
      'ORDER BY created_at DESC LIMIT 1',
    [salonId, employeeId, date]
  );
}

function weeklyRestWorkAssignmentResolvedShift(
  assignment,
  baseShift,
  date
) {
  if (!assignment) return baseShift;

  return {
    ...(baseShift || {}),
    source: 'weekly_rest_work_assignment',
    source_id: cleanText(assignment.id) || null,
    id: cleanText(assignment.id) || null,
    assignment_id: cleanText(assignment.id) || null,
    weekly_rest_work_assignment_id:
      cleanText(assignment.id) || null,
    employee_id:
      cleanText(assignment.employee_id) ||
      cleanText(baseShift?.employee_id) ||
      null,
    date,
    active: 1,
    operational: baseShift?.operational ?? true,
    exception_type: 'work',
    shift_name: 'عمل استثنائي في يوم الراحة',
    start_time: cleanText(assignment.start_time) || null,
    end_time: cleanText(assignment.end_time) || null,
    template_start_time:
      cleanText(assignment.start_time) || null,
    template_end_time:
      cleanText(assignment.end_time) || null,
    late_grace_minutes:
      Number(baseShift?.late_grace_minutes || 0),
    early_leave_grace_minutes: 0,
    attendance_lock_enabled:
      Number(assignment.attendance_lock_enabled || 0),
    attendance_lock_after_minutes:
      Number(assignment.attendance_lock_after_minutes || 0),
    break_minutes:
      Number(baseShift?.break_minutes || 0),
    overtime_after_minutes:
      Number(baseShift?.overtime_after_minutes || 0),
    reason:
      cleanText(assignment.reason) || null,
    schedule_snapshot_json:
      assignment.schedule_snapshot_json || null,
    weekly_rest_origin_is_explicit: 1,
    weekly_rest_base_source:
      cleanText(baseShift?.source) || null,
    weekly_rest_base_exception_type:
      cleanText(
        baseShift?.exception_type ||
        baseShift?.exceptionType
      ) || null,
    weekly_rest_base_active:
      baseShift?.active ?? null,
    weekly_rest_base_note:
      cleanText(baseShift?.note) || null,
  };
}

export async function resolveEmployeeShift(
  db,
  salonId,
  employeeIdValue,
  dateValue,
  runtime = {}
) {
  const employeeId =
    requiredId(
      employeeIdValue,
      'employeeId'
    );
  const date =
    dateKey(
      dateValue,
      'date'
    );

  const baseShift =
    await resolveEmployeeBaseShift(
      db,
      salonId,
      employeeId,
      date,
      runtime
    );

  if (baseShift?.operational === false) {
    return baseShift;
  }

  const weeklyRestWorkAssignment =
    await activeWeeklyRestWorkAssignmentForShift(
      db,
      salonId,
      employeeId,
      date
    );

  return weeklyRestWorkAssignmentResolvedShift(
    weeklyRestWorkAssignment,
    baseShift,
    date
  );
}


function rowsByEmployeeId(rows) {
  const grouped =
    new Map();

  for (const row of rows) {
    const employeeId =
      cleanText(
        row?.employee_id
      );

    if (!employeeId) {
      continue;
    }

    const current =
      grouped.get(employeeId) ||
      [];

    current.push(row);
    grouped.set(
      employeeId,
      current
    );
  }

  return grouped;
}

function rowDateRangeContains(
  row,
  date,
  fromField,
  toField
) {
  const from =
    cleanText(
      row?.[fromField]
    ) ||
    "0000-01-01";

  const to =
    cleanText(
      row?.[toField]
    ) ||
    "9999-12-31";

  return (
    from <= date &&
    to >= date
  );
}

function resolveEmployeeShiftFromBatchFacts(
  employeeId,
  date,
  exceptionRows,
  weeklyRows,
  assignmentRows
) {
  const exception =
    exceptionRows.find(
      (row) =>
        rowDateRangeContains(
          row,
          date,
          "date_from",
          "date_to"
        )
    ) ||
    null;

  const weeklySchedule =
    weeklyRows.find(
      (row) =>
        Number(row.weekday) ===
          weekdayNumber(date) &&
        rowDateRangeContains(
          row,
          date,
          "effective_from",
          "effective_to"
        )
    ) ||
    null;

  const assignment =
    assignmentRows.find(
      (row) =>
        rowDateRangeContains(
          row,
          date,
          "effective_from",
          "effective_to"
        )
    ) ||
    null;

  if (exception) {
    const exceptionType =
      cleanText(
        exception.exception_type
      );

    if (
      exceptionType ===
        "custom" &&
      !exception.shift_template_id
    ) {
      const base =
        weeklySchedule &&
        Number(
          weeklySchedule.active
        ) === 1
          ? weeklySchedule
          : assignment;

      return {
        source: "exception",
        date,
        ...exception,
        late_grace_minutes:
          base?.late_grace_minutes ??
          0,
        early_leave_grace_minutes:
          0,
        attendance_lock_enabled:
          base?.attendance_lock_enabled ??
          0,
        attendance_lock_after_minutes:
          base?.attendance_lock_after_minutes ??
          30,
        break_minutes:
          base?.break_minutes ??
          0,
        overtime_after_minutes:
          base?.overtime_after_minutes ??
          0,
      };
    }

    return {
      source: "exception",
      date,
      ...exception,
    };
  }

  if (weeklySchedule) {
    if (
      Number(
        weeklySchedule.active
      ) !== 1
    ) {
      return {
        source:
          "weekly_schedule",
        date,
        exception_type:
          "off",
        ...weeklySchedule,
      };
    }

    return {
      source:
        "weekly_schedule",
      date,
      ...weeklySchedule,
    };
  }

  return assignment
    ? {
        source:
          "assignment",
        date,
        ...assignment,
      }
    : {
        source:
          "none",
        date,
        employee_id:
          employeeId,
      };
}

export async function resolveEmployeeShiftsBatch(
  db,
  salonId,
  data = {},
  runtime = {}
) {
  const rawEmployeeIds =
    Array.isArray(
      data.employeeIds ??
      data.employee_ids
    )
      ? (
          data.employeeIds ??
          data.employee_ids
        )
      : [];

  const employeeIds =
    Array.from(
      new Set(
        rawEmployeeIds
          .map(
            (value) =>
              cleanText(value)
          )
          .filter(Boolean)
      )
    ).map(
      (value) =>
        requiredId(
          value,
          "employeeId"
        )
    );

  if (!employeeIds.length) {
    throw Object.assign(
      new Error(
        "employee_ids_required"
      ),
      {
        code:
          "core_hr:employee_ids_required",
      }
    );
  }

  if (
    employeeIds.length >
    100
  ) {
    throw Object.assign(
      new Error(
        "employee_batch_too_large"
      ),
      {
        code:
          "core_hr:employee_batch_too_large",
      }
    );
  }

  const dateFrom =
    dateKey(
      data.dateFrom ??
        data.date_from,
      "dateFrom"
    );

  const dateTo =
    dateKey(
      data.dateTo ??
        data.date_to ??
        dateFrom,
      "dateTo"
    );

  if (dateTo < dateFrom) {
    throw Object.assign(
      new Error(
        "date_range_invalid"
      ),
      {
        code:
          "core_hr:invalid_date_range",
      }
    );
  }

  const daysCount =
    daysBetweenInclusive(
      dateFrom,
      dateTo
    );

  if (daysCount > 62) {
    throw Object.assign(
      new Error(
        "shift_resolution_range_too_large"
      ),
      {
        code:
          "core_hr:shift_resolution_range_too_large",
      }
    );
  }

  if (
    employeeIds.length *
      daysCount >
    5000
  ) {
    throw Object.assign(
      new Error(
        "shift_resolution_batch_too_large"
      ),
      {
        code:
          "core_hr:shift_resolution_batch_too_large",
      }
    );
  }

  // FakeD1 exists only for repository tests.
  // Production D1 always uses the true batched path below.
  if (db?.__fakeD1) {
    const rows = [];

    for (
      const employeeId
      of employeeIds
    ) {
      for (
        let offset = 0;
        offset < daysCount;
        offset += 1
      ) {
        rows.push(
          await resolveEmployeeShift(
            db,
            salonId,
            employeeId,
            addDays(
              dateFrom,
              offset
            ),
            runtime
          )
        );
      }
    }

    return {
      date_from:
        dateFrom,
      date_to:
        dateTo,
      employees_count:
        employeeIds.length,
      days_count:
        daysCount,
      rows,
    };
  }

  if (employeeIds.length > 49) {
    const rows = [];
    for (let offset = 0; offset < employeeIds.length; offset += 49) {
      const result = await resolveEmployeeShiftsBatch(db, salonId, {
        employeeIds: employeeIds.slice(offset, offset + 49),
        dateFrom,
        dateTo,
      }, runtime);
      rows.push(...result.rows);
    }
    return { date_from: dateFrom, date_to: dateTo, employees_count: employeeIds.length, days_count: daysCount, rows };
  }

  const marks =
    placeholders(
      employeeIds.length
    );

  const [
    exceptions,
    weeklySchedules,
    assignments,
    weeklyRestWorkAssignments,
    employmentRows,
  ] =
    await Promise.all([
      dbAll(
        db,
        `SELECT e.*, t.name AS shift_name,
          t.start_time AS template_start_time,
          t.end_time AS template_end_time,
          t.crosses_midnight,
          t.break_minutes,
          t.late_grace_minutes,
          0 AS early_leave_grace_minutes,
          t.attendance_lock_enabled,
          t.attendance_lock_after_minutes,
          t.overtime_after_minutes
          FROM hr_schedule_exceptions e
          LEFT JOIN hr_shift_templates t
            ON t.id=e.shift_template_id AND t.salon_id=e.salon_id
          WHERE e.salon_id=?
            AND e.employee_id IN (${marks})
            AND e.status IN ('approved','active')
            AND (e.exception_type='off' OR e.enabled=1)
            AND e.date_from<=?
            AND e.date_to>=?
            AND NOT EXISTS (
              SELECT 1
              FROM employee_weekly_rest_rescheduling r
              WHERE r.salon_id=e.salon_id
                AND r.employee_id=e.employee_id
                AND r.status='active'
                AND r.original_rest_exception_id=e.id
            )
          ORDER BY e.employee_id, e.created_at DESC`,
        [
          salonId,
          ...employeeIds,
          dateTo,
          dateFrom,
        ]
      ),

      dbAll(
        db,
        `SELECT s.*, t.name AS shift_name,
          t.code AS shift_code,
          t.start_time AS template_start_time,
          t.end_time AS template_end_time,
          t.crosses_midnight,
          t.break_minutes,
          t.late_grace_minutes,
          0 AS early_leave_grace_minutes,
          t.attendance_lock_enabled,
          t.attendance_lock_after_minutes,
          t.overtime_after_minutes
          FROM hr_work_schedules s
          LEFT JOIN hr_shift_templates t
            ON t.id=s.shift_template_id
            AND t.salon_id=s.salon_id
          WHERE s.salon_id=?
            AND s.employee_id IN (${marks})
            AND (
              s.effective_from IS NULL OR
              s.effective_from<=?
            )
            AND (
              s.effective_to IS NULL OR
              s.effective_to>=?
            )
          ORDER BY
            s.employee_id,
            COALESCE(
              s.effective_from,
              '0000-01-01'
            ) DESC,
            s.updated_at DESC`,
        [
          salonId,
          ...employeeIds,
          dateTo,
          dateFrom,
        ]
      ),

      dbAll(
        db,
        `SELECT a.*, t.name AS shift_name,
          t.start_time AS template_start_time,
          t.end_time AS template_end_time,
          t.crosses_midnight,
          t.break_minutes,
          t.late_grace_minutes,
          0 AS early_leave_grace_minutes,
          t.attendance_lock_enabled,
          t.attendance_lock_after_minutes,
          t.overtime_after_minutes
          FROM hr_shift_assignments a
          LEFT JOIN hr_shift_templates t
            ON t.id=a.shift_template_id AND t.salon_id=a.salon_id
          WHERE a.salon_id=?
            AND a.employee_id IN (${marks})
            AND a.status='published'
            AND a.effective_from<=?
            AND (
              a.effective_to IS NULL OR
              a.effective_to>=?
            )
          ORDER BY
            a.employee_id,
            a.effective_from DESC`,
        [
          salonId,
          ...employeeIds,
          dateTo,
          dateFrom,
        ]
      ),
      dbAll(
        db,
        'SELECT * FROM employee_weekly_rest_work_assignments ' +
          'WHERE salon_id=? AND employee_id IN (' + marks + ') ' +
          'AND rest_date>=? AND rest_date<=? AND status IN (\'assigned\',\'completed\') ' +
          'ORDER BY employee_id, rest_date, created_at DESC',
        [
          salonId,
          ...employeeIds,
          dateFrom,
          dateTo,
        ]
      ),

      dbAll(
        db,
        `SELECT employee_id,
                MAX(has_profile) AS has_profile,
                MAX(has_employment) AS has_employment,
                MAX(profile_status) AS profile_status,
                MAX(employment_status) AS employment_status,
                MAX(start_date) AS start_date,
                MAX(end_date) AS end_date
           FROM (
             SELECT p.id AS employee_id,
                    1 AS has_profile,
                    0 AS has_employment,
                    p.status AS profile_status,
                    NULL AS employment_status,
                    NULL AS start_date,
                    NULL AS end_date
               FROM employee_profiles p
              WHERE p.salon_id=? AND p.id IN (${marks})
             UNION ALL
             SELECT e.employee_id AS employee_id,
                    0 AS has_profile,
                    1 AS has_employment,
                    NULL AS profile_status,
                    e.employment_status AS employment_status,
                    e.start_date AS start_date,
                    e.end_date AS end_date
               FROM employee_employment e
              WHERE e.salon_id=? AND e.employee_id IN (${marks})
           ) lifecycle
          GROUP BY employee_id`,
        [salonId, ...employeeIds, salonId, ...employeeIds]
      ),
    ]);

  const exceptionByEmployee =
    rowsByEmployeeId(
      exceptions
    );

  const weeklyByEmployee =
    rowsByEmployeeId(
      weeklySchedules
    );

  const assignmentByEmployee =
    rowsByEmployeeId(
      assignments
    );
  const weeklyRestWorkByEmployee =
    rowsByEmployeeId(
      weeklyRestWorkAssignments
    );
  const employmentByEmployee = new Map(
    employmentRows.map((row) => [cleanText(row.employee_id), row])
  );

  const rows = [];

  for (
    const employeeId
    of employeeIds
  ) {
    const exceptionRows =
      exceptionByEmployee.get(
        employeeId
      ) ||
      [];

    const weeklyRows =
      weeklyByEmployee.get(
        employeeId
      ) ||
      [];

    const assignmentRows =
      assignmentByEmployee.get(
        employeeId
      ) ||
      [];

    const weeklyRestWorkRows =
      weeklyRestWorkByEmployee.get(
        employeeId
      ) ||
      [];

    for (
      let offset = 0;
      offset < daysCount;
      offset += 1
    ) {
      const date =
        addDays(
          dateFrom,
          offset
        );

      const employeeState = employmentByEmployee.get(employeeId) || null;
      if (!employeeOperationalForResolution(employeeState, date, runtime)) {
        rows.push(inactiveShiftResult(employeeId, date));
        continue;
      }

      const baseShift =
        resolveEmployeeShiftFromBatchFacts(
          employeeId,
          date,
          exceptionRows,
          weeklyRows,
          assignmentRows
        );

      const weeklyRestWorkAssignment =
        weeklyRestWorkRows.find(
          (row) =>
            cleanText(row.rest_date) === date &&
            ['assigned', 'completed'].includes(cleanText(row.status).toLowerCase())
        ) || null;

      rows.push(
        weeklyRestWorkAssignmentResolvedShift(
          weeklyRestWorkAssignment,
          baseShift,
          date
        )
      );
    }
  }

  return {
    date_from:
      dateFrom,
    date_to:
      dateTo,
    employees_count:
      employeeIds.length,
    days_count:
      daysCount,
    rows,
  };
}

function riyadhCronParts(value = new Date().toISOString()) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Riyadh',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value || '';
  const dateKeyValue = `${get('year')}-${get('month')}-${get('day')}`;
  const hour = Number(get('hour'));
  const minute = Number(get('minute'));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKeyValue) || !Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  return { dateKey: dateKeyValue, minutes: hour * 60 + minute };
}

function timeMinutes(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(cleanText(value));
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

function riyadhUtcBounds(dateKeyValue) {
  const [year, month, day] = String(dateKeyValue).split('-').map(Number);
  const start = new Date(Date.UTC(year, month - 1, day, -3, 0, 0, 0));
  const end = new Date(start.getTime() + 86400000);
  return { start: start.toISOString(), end: end.toISOString() };
}

export async function markClosedCheckInWindowsAbsent(coreDb, attendanceDb, salonId, nowValue = new Date().toISOString()) {
  if (!coreDb || !attendanceDb) return { checked: 0, created: 0, cleared: 0 };
  const clock = riyadhCronParts(nowValue);
  if (!clock) return { checked: 0, created: 0, cleared: 0 };
  const employees = await dbAll(coreDb, `SELECT p.id, p.firebase_uid
    FROM employee_profiles p
    LEFT JOIN employee_employment e ON e.salon_id=p.salon_id AND e.employee_id=p.id
    WHERE p.salon_id=? AND p.status='active' AND COALESCE(e.employment_status,'active')='active'`, [salonId]);
  const bounds = riyadhUtcBounds(clock.dateKey);
  let created = 0;
  let cleared = 0;

  // Resolve today's shifts together instead of issuing repeated
  // per-employee schedule queries on every five-minute cron.
  // Fail closed if the batch is incomplete: never infer absence
  // from a missing or failed shift resolution.
  if (employees.length === 0) {
    return { checked: 0, created: 0, cleared: 0 };
  }

  const shifts = [];

  // The batch resolver accepts at most 100 employees.
  // Resolve and validate ALL chunks before writing any absences.
  // This prevents a failed later chunk from causing partial changes.
  for (let offset = 0; offset < employees.length; offset += 100) {
    const chunk = employees.slice(offset, offset + 100);

    const resolved = await resolveEmployeeShiftsBatch(
      coreDb,
      salonId,
      {
        employeeIds: chunk.map((employee) => employee.id),
        dateFrom: clock.dateKey,
        dateTo: clock.dateKey,
      }
    );

    if (!Array.isArray(resolved?.rows) || resolved.rows.length !== chunk.length) {
      throw new Error('attendance_cron:incomplete_shift_batch');
    }

    shifts.push(...resolved.rows);
  }

  if (shifts.length !== employees.length) {
    throw new Error('attendance_cron:incomplete_shift_batch');
  }

  for (let index = 0; index < employees.length; index += 1) {
    const employee = employees[index];
    const shift = shifts[index];
    if (!shift || cleanText(shift.source) === 'none') continue;
    const exceptionType = cleanText(shift.exception_type || shift.exceptionType);
    if (exceptionType === 'off' || Number(shift.active) === 0) continue;
    if (activeFlag(shift.attendance_lock_enabled ?? shift.attendanceLockEnabled, 0) !== 1) continue;
    const start = timeMinutes(shift.template_start_time || shift.templateStartTime || shift.start_time || shift.startTime);
    const lockAfter = Number(shift.attendance_lock_after_minutes ?? shift.attendanceLockAfterMinutes ?? 0) || 0;
    if (start == null || clock.minutes <= start + lockAfter) continue;

    const approvedLeave = await dbFirst(coreDb, `SELECT id FROM employee_leaves
      WHERE salon_id=? AND employee_id=? AND status='approved' AND start_date<=? AND end_date>=? LIMIT 1`,
      [salonId, employee.id, clock.dateKey, clock.dateKey]);
    if (approvedLeave) continue;

    const attendance = await attendanceDb.prepare(`SELECT id FROM attendance_records
      WHERE result='allowed' AND type='check_in' AND server_time>=? AND server_time<?
        AND (employee_doc_id=? OR employee_uid=?) LIMIT 1`)
      .bind(bounds.start, bounds.end, employee.id, employee.firebase_uid || '').first();

    if (attendance) {
      const result = await clearAutomaticAttendanceAbsence(
        coreDb,
        salonId,
        employee.id,
        clock.dateKey
      );

      cleared += result.cleared;
      continue;
    }

    const result = await recordAutomaticAttendanceAbsence(
      coreDb,
      salonId,
      employee.id,
      employee.firebase_uid || null,
      clock.dateKey,
      nowValue
    );

    created += result.created;
  }

  return { checked: employees.length, created, cleared };
}
