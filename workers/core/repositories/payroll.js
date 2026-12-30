import { calculatePayrollAttendanceDeductions } from "./payroll-attendance-deductions.js";
import {
  buildPayrollWageSourceVersion,
  readHistoricalPayrollSettings,
  resolveHistoricalPayrollEmployment,
  validateHistoricalPayrollMonth,
} from './payroll-historical-settings.js';

import { PAYROLL_PAYMENT_MODE_KEY } from './settings.js';
import { evaluateCanonicalAggregateDeductionCap } from '../../../src/helpers/hr/saPayrollDeductionPolicy.js';
import { payrollSettlementFingerprint, buildPayrollSettlementOperationStatement, readPayrollSettlementOperation, matchesPayrollSettlementOperation, payrollSettlementCompletionStatements } from "../payroll-settlement-identity.js";
import { classifyPayrollConstraintError } from "../errors.js";
import { calculateAttendanceMinutePolicy } from "../../../src/helpers/hr/attendancePolicyMath.js";
import { attendanceIntervalMinutes, intersectAttendanceIntervals, subtractAttendanceIntervals, mergeAttendanceIntervals } from "../../../src/helpers/hr/attendanceIntervalMath.js";
import { classifyAttendanceDuration } from "../../../src/helpers/hr/attendanceDuration.js";
import { isAutomaticAttendanceAbsence } from './attendance-policy.js';

import { auditInsertStatement } from './audit.js';
// CORE D1 ONLY — do not add Firestore fallback.
// Firebase is allowed only for authentication token verification.

import {
  changes,
  cleanText,
  dbAll,
  dbBatch,
  dbFirst,
  dbRun,
  generatedId,
  nowIso,
  optionalText,
  normalizeId,
  requiredId,
  validDate,
} from '../d1.js';
import { AppError } from '../errors.js';
import { validateHistoricalPayment, matchesHistoricalPayment } from '../payroll-payment-evidence.js';
import { calculateGosi } from '../../../src/helpers/hr/gosiPolicy.js';
import {
  SA_LABOR_POLICY_VERSION,
  calculateFixedActualWageHalalas,
  employerLoanDeductionCapHalalas,
  calculateMonthlyDailyWageHalalas,
  calculateStatutoryHourlyRates,
  calculateStatutoryOvertimeHalalas,
} from '../../../src/helpers/hr/saLaborPolicy.js';
import { listAttendance } from './attendance.js';
import { statutorySickPayrollAdjustment } from './sick-payroll-adjustment.js';
import { listAbsences } from './absences.js';
import {
  loadStablePayrollAttendancePolicy,
  validateAttendancePolicyRevision,
  readAttendancePolicyRevision,
  validatePayrollAttendancePolicySnapshot,
  payrollAttendancePolicyMap,
  filterPayrollAttendanceAbsences,
  payrollAttendancePolicySnapshotsMatch,
} from './attendance-policy.js';
import { resolveEmployeeShiftsBatch } from './shift-control.js';
import { listReconciledCashOvertimeForPayroll } from './overtime-reconciliation.js';
import { payrollAttendanceReadiness } from '../../../src/helpers/hr/payrollReadiness.js';
import {
  payrollCarryoverDelta,
  payrollCarryoverItem,
  PAYROLL_CARRYOVER_SOURCE_TYPE,
  withoutPayrollCarryoverItems,
} from '../../../src/helpers/hr/payrollCarryoverPolicy.js';
import {
  isDeferrableDeductionKind,
  withoutPayrollObligationDeductionItems,
} from '../../../src/helpers/hr/payrollObligationPolicy.js';
import {
  prepareTargetBonusToPayrollData,
  applyTargetBonusToPayrollData,

} from './employee-targets.js';
import {
  preparePayrollObligationTransaction,
  assertPayrollObligationSnapshotCurrent,
  canonicalizePayrollObligationDeductions,
  createCanonicalAttendanceDeductionObligation,
  getCanonicalAttendanceDeductionDeferral,
  listPayrollObligationDeductions,
  payrollObligationPaidStatements,
  payrollObligationPaymentReversalStatements,
} from './payroll-obligations.js';
import {
  createPayrollDeductionDeferralRecord,
  findPayrollDeductionDeferralByRequest,
  getActivePayrollDeductionDeferralTotal,
} from './payroll-deduction-deferrals.js';

const PAYROLL_DAY_MS = 24 * 60 * 60 * 1000;
const PAYROLL_RIYADH_ZONE = 'Asia/Riyadh';

function payrollPad(value) {
  return String(value).padStart(2, '0');
}

function payrollDateFromKey(value) {
  const [year, month, day] = cleanText(value).split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day, 12));
}

function payrollDateKey(date) {
  return `${date.getUTCFullYear()}-${payrollPad(date.getUTCMonth() + 1)}-${payrollPad(date.getUTCDate())}`;
}

function payrollMonthBoundsCanonical(payrollMonth) {
  const match = /^(\d{4})-(\d{2})$/.exec(cleanText(payrollMonth));
  if (!match) throw new AppError(400, 'core_payroll:invalid_month');
  const year = Number(match[1]);
  const month = Number(match[2]);
  const monthStart = `${year}-${payrollPad(month)}-01`;
  const monthEnd = payrollDateKey(new Date(Date.UTC(year, month, 0, 12)));
  return { payrollMonth: `${year}-${payrollPad(month)}`, monthStart, monthEnd };
}

function payrollRiyadhTodayKey(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: PAYROLL_RIYADH_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const read = (type) => parts.find((part) => part.type === type)?.value || '';
  return `${read('year')}-${read('month')}-${read('day')}`;
}

function payrollCompletedThrough(bounds) {
  const today = payrollRiyadhTodayKey();
  if (bounds.monthEnd < today) return bounds.monthEnd;
  const previous = new Date(payrollDateFromKey(today).getTime() - PAYROLL_DAY_MS);
  const previousKey = payrollDateKey(previous);
  return previousKey > bounds.monthEnd ? bounds.monthEnd : previousKey;
}

function payrollDateKeys(start, end) {
  if (!start || !end || start > end) return [];
  const rows = [];
  for (let cursor = payrollDateFromKey(start); cursor.getTime() <= payrollDateFromKey(end).getTime(); cursor = new Date(cursor.getTime() + PAYROLL_DAY_MS)) {
    rows.push(payrollDateKey(cursor));
  }
  return rows;
}

function payrollServicePeriod(bounds, employment) {
  const startDate = cleanText(employment?.start_date);
  const endDate = cleanText(employment?.end_date);
  const periodStart = startDate && startDate > bounds.monthStart ? startDate : bounds.monthStart;
  const periodEnd = endDate && endDate < bounds.monthEnd ? endDate : bounds.monthEnd;
  return {
    startDate: startDate || null,
    endDate: endDate || null,
    periodStart,
    periodEnd,
    isPartial: periodStart > bounds.monthStart || periodEnd < bounds.monthEnd,
    hasServiceInMonth: !periodStart || !periodEnd ? false : periodStart <= periodEnd,
  };
}

function payrollTimeMinutes(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(cleanText(value));
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

function payrollHoursBetween(start, end) {
  const startMinutes = payrollTimeMinutes(start);
  let endMinutes = payrollTimeMinutes(end);
  if (startMinutes == null || endMinutes == null) return 0;
  if (endMinutes <= startMinutes) endMinutes += 24 * 60;
  return Math.max(0, Math.round(((endMinutes - startMinutes) / 60) * 100) / 100);
}

const PAYROLL_RIYADH_DATE_TIME = new Intl.DateTimeFormat('en-CA', {
  timeZone: PAYROLL_RIYADH_ZONE,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function payrollTimestampOffsetMinutes(value, dateKey) {
  const date = new Date(cleanText(value));
  if (!Number.isFinite(date.getTime())) return null;
  const parts = PAYROLL_RIYADH_DATE_TIME.formatToParts(date);
  const read = (type) => parts.find((part) => part.type === type)?.value || '';
  const eventKey = `${read('year')}-${read('month')}-${read('day')}`;
  const base = payrollDateFromKey(dateKey).getTime();
  const event = payrollDateFromKey(eventKey).getTime();
  const hour = Number(read('hour'));
  const minute = Number(read('minute'));
  if (!Number.isFinite(base) || !Number.isFinite(event) || !Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  return Math.round((event - base) / PAYROLL_DAY_MS) * 24 * 60 + hour * 60 + minute;
}

function payrollRoundHours(value) {
  const number = Number(value || 0);
  return Number.isFinite(number) && number > 0 ? Math.round(number * 100) / 100 : 0;
}

function payrollRoundMoney(value) {
  const number = Number(value || 0);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}

function payrollAbsenceUnit(type) {
  const normalized = cleanText(type).toLowerCase();
  if (normalized === 'half_day') return 0.5;
  if (normalized === 'full_day' || normalized === 'automatic_check_in_lock') return 1;
  return 0;
}

function payrollLeaveIsPartial(row) {
  return cleanText(row?.duration_kind).toLowerCase() === 'partial';
}

function payrollLeaveIsUnpaid(row) {

  // An explicitly approved HR manual policy owns the financial
  // classification of discretionary leave. Statutory leave types
  // continue through their existing specialized rules.
  const manualLeaveType = String(
    row?.leave_type ?? row?.leaveType ?? ''
  ).trim().toLowerCase();

  const manualLegalBasis = String(
    row?.legal_basis ?? row?.legalBasis ?? ''
  ).trim();

  if (
    ['other', 'other_hr_review'].includes(manualLeaveType) &&
    manualLegalBasis === 'HR_MANUAL_POLICY'
  ) {
    const financialEffect =
      row?.affects_payroll ?? row?.affectsPayroll;

    if (
      financialEffect !== 0 &&
      financialEffect !== 1 &&
      financialEffect !== false &&
      financialEffect !== true
    ) {
      throw new Error('core_payroll:invalid_manual_leave_financial_policy');
    }

    return Number(financialEffect) === 1;
  }

  return cleanText(row?.leave_type).toLowerCase() === 'unpaid';
}

function payrollLeaveCoversDate(
  row,
  dateKey,
  recalledLeaveDates = null
) {
  if (
    cleanText(row?.status).toLowerCase() !== 'approved' ||
    cleanText(row?.start_date) > dateKey ||
    cleanText(row?.end_date) < dateKey
  ) {
    return false;
  }

  if (
    recalledLeaveDates?.has(
      `${cleanText(row?.id)}|${dateKey}`
    )
  ) {
    return false;
  }

  return true;
}

function payrollShiftSchedule(row) {
  if (!row) return { enabled: false, start: null, end: null, lateGraceMinutes: 0, earlyLeaveGraceMinutes: 0 };
  const source = cleanText(row.source).toLowerCase();
  const exceptionType = cleanText(row.exception_type ?? row.exceptionType).toLowerCase();
  const active = row.active;
  if (source === 'none' || exceptionType === 'off' || active === 0 || active === '0' || active === false) {
    return { enabled: false, start: null, end: null, lateGraceMinutes: 0, earlyLeaveGraceMinutes: 0 };
  }
  const start = cleanText(row.template_start_time ?? row.start_time ?? row.templateStartTime ?? row.startTime);
  const end = cleanText(row.template_end_time ?? row.end_time ?? row.templateEndTime ?? row.endTime);
  if (!start || !end) return { enabled: false, start: null, end: null, lateGraceMinutes: 0, earlyLeaveGraceMinutes: 0 };
  return {
    enabled: true,
    start,
    end,
    lateGraceMinutes: Math.max(0, Number(row.late_grace_minutes ?? row.lateGraceMinutes ?? 0) || 0),
    earlyLeaveGraceMinutes: Math.max(0, Number(row.early_leave_grace_minutes ?? row.earlyLeaveGraceMinutes ?? 0) || 0),
  };
}

function payrollPermissionMinutesForDate(rows, dateKey) {
  let paid = 0;
  let unpaid = 0;
  for (const row of rows || []) {
    if (cleanText(row.date_key) !== dateKey) continue;
    const status = cleanText(row.status).toLowerCase();
    if (!['approved', 'out', 'returned'].includes(status)) continue;
    const start = cleanText(row.actual_exit_time || row.requested_exit_time);
    const end = cleanText(row.actual_return_time || row.expected_return_time);
    const hours = payrollHoursBetween(start, end);
    if (hours <= 0) continue;
    const minutes = Math.round(hours * 60);
    if (cleanText(row.financial_effect).toLowerCase() === 'unpaid') unpaid += minutes;
    else paid += minutes;
  }
  return { paid, unpaid };
}

// Deduct only the union inside recorded presence and the scheduled work window.
// A permission outside that span is already missing attendance (or outside the
// shift) and must not be charged again. Overnight times belong to work_date.
function unpaidPermissionInsidePresence(rows,dateKey,checkIn,checkOut,shiftStart,shiftEnd) {
  const intervals=[];
  for (const row of rows || []) {
    if (row.date_key !== dateKey || !['approved','out','returned'].includes(cleanText(row.status)) ||
        cleanText(row.financial_effect) !== 'unpaid') continue;
    let start=payrollTimeMinutes(row.actual_exit_time || row.requested_exit_time);
    let end=payrollTimeMinutes(row.actual_return_time || row.expected_return_time);
    if (start == null || end == null || start === end) continue;
    if (end<start) end+=1440;
    if (shiftEnd>1440 && start<shiftStart) {start+=1440;end+=1440;}
    start=Math.max(start,shiftStart,checkIn);
    end=Math.min(end,shiftEnd,checkOut);
    if (end>start) intervals.push([start,end]);
  }
  intervals.sort((a,b)=>a[0]-b[0]);
  let total=0,previousEnd=-Infinity;
  for (const [start,end] of intervals) {
    total+=Math.max(0,end-Math.max(start,previousEnd));
    previousEnd=Math.max(previousEnd,end);
  }
  return total;
}

function payrollPaidPermissionIntervals(rows, dateKey, shiftStart, shiftEnd) {
  const intervals = [];
  for (const row of rows || []) {
    if (cleanText(row.date_key) !== dateKey) continue;
    if (!["approved","out","returned"].includes(cleanText(row.status).toLowerCase())) continue;
    if (!["paid","none"].includes(cleanText(row.financial_effect).toLowerCase())) continue;
    let start = payrollTimeMinutes(row.actual_exit_time || row.requested_exit_time);
    let end = payrollTimeMinutes(row.actual_return_time || row.expected_return_time);
    if (start == null || end == null || start === end) continue;
    if (end < start) end += 1440;
    intervals.push([start,end]);
    if (shiftEnd > 1440) intervals.push([start+1440,end+1440]);
  }
  return intersectAttendanceIntervals(intervals,[[shiftStart,shiftEnd]]);
}

function payrollPaidLeaveIntervals(rows,dateKey,shiftStart,shiftEnd,recalledLeaveDates) {
  const intervals = [];
  for (const row of rows || []) {
    if (!payrollLeaveCoversDate(row,dateKey,recalledLeaveDates)) continue;
    if (!payrollLeaveIsPartial(row) || payrollLeaveIsUnpaid(row)) continue;
    let start = payrollTimeMinutes(row.partial_start_time);
    let end = payrollTimeMinutes(row.partial_end_time);
    if (start == null || end == null || start === end) continue;
    if (end < start) end += 1440;
    intervals.push([start,end]);
    if (shiftEnd > 1440) intervals.push([start+1440,end+1440]);
  }
  return intersectAttendanceIntervals(intervals,[[shiftStart,shiftEnd]]);
}

function payrollUnpaidLeaveIntervals(rows,dateKey,shiftStart,shiftEnd,recalledLeaveDates) {
  const intervals = [];
  for (const row of rows || []) {
    if (!payrollLeaveCoversDate(row,dateKey,recalledLeaveDates)) continue;
    if (!payrollLeaveIsPartial(row) || !payrollLeaveIsUnpaid(row)) continue;
    const start = payrollTimeMinutes(row.partial_start_time);
    const end = payrollTimeMinutes(row.partial_end_time);
    if (start == null || end == null || end <= start) throw new Error("core_payroll:invalid_partial_leave_interval");
    intervals.push([start,end]);
    if (shiftEnd > 1440) intervals.push([start+1440,end+1440]);
  }
  return intersectAttendanceIntervals(intervals,[[shiftStart,shiftEnd]]);
}

async function canonicalEmployment(db, salonId, employeeId, options = {}) {
  const employment = await dbFirst(
    db,
    `SELECT e.*, p.name AS employee_name, p.status AS profile_status
       FROM employee_employment e
       JOIN employee_profiles p ON p.salon_id=e.salon_id AND p.id=e.employee_id
      WHERE e.salon_id=? AND e.employee_id=?
      LIMIT 1`,
    [salonId, employeeId]
  );
  if (!employment) {
    throw new AppError(
      409,
      'core_payroll:employee_not_active'
    );
  }

  if (
    options.allowInactive !== true &&
    (
      cleanText(
        employment.profile_status
      ).toLowerCase() !== 'active' ||
      cleanText(
        employment.employment_status
      ).toLowerCase() !== 'active'
    )
  ) {
    throw new AppError(
      409,
      'core_payroll:employee_not_active'
    );
  }

  if (options.allowInactive !== true && employment.payroll_eligible === 0) {
    throw new AppError(409, 'core_payroll:employee_not_payroll_eligible');
  }
  let resolvedEmployment = employment;

  if (options.historicalPayrollMonth !== undefined) {
    const payrollMonth = validateHistoricalPayrollMonth(
      options.historicalPayrollMonth
    );

    const historicalSettings =
      await readHistoricalPayrollSettings(
        db,
        salonId,
        employeeId,
        payrollMonth
      );

    const authority =
      resolveHistoricalPayrollEmployment(
        employment,
        historicalSettings,
        {
          salonId,
          employeeId,
          payrollMonth,
        }
      );

    resolvedEmployment = {
      ...authority.employment,
      payroll_wage_source: authority.source,
      payroll_wage_source_revision: authority.revision,
      payroll_wage_source_month: payrollMonth,
    };
  }

  if (Number(resolvedEmployment.base_salary_halalas || 0) <= 0) {
    throw new AppError(409, 'core_payroll:employee_not_payroll_eligible');
  }
  return resolvedEmployment;
}

function canonicalGosiFromEmployment(employment, payrollMonth) {
  const category = cleanText(employment.social_insurance_category).toLowerCase();
  if (!category) throw new AppError(409, 'core_payroll:gosi_classification_required');
  if (category === 'gcc') throw new AppError(409, 'core_payroll:gosi_gcc_extension_policy_required');
  if (!['saudi_existing', 'saudi_new', 'non_saudi'].includes(category)) {
    throw new AppError(409, 'core_payroll:gosi_classification_required');
  }
  const payrollDate = `${payrollMonth}-28`;
  const effectiveFrom = cleanText(employment.social_insurance_effective_from);
  if (!effectiveFrom) {
    throw new AppError(409, 'core_payroll:gosi_effective_date_required');
  }
  if (effectiveFrom > payrollDate) {
    throw new AppError(409, 'core_payroll:gosi_not_effective_for_payroll_period');
  }
  try {
    return calculateGosi({
      insuranceCategory: category,
      payrollDate,
      basicSalaryHalalas: payrollRoundMoney(employment.base_salary_halalas),
      housingAllowanceHalalas: payrollRoundMoney(employment.housing_allowance_halalas),
      transportationAllowanceHalalas: payrollRoundMoney(employment.transportation_allowance_halalas),
      otherAllowancesHalalas: payrollRoundMoney(employment.other_allowances_halalas),
      wageMode: cleanText(employment.gosi_wage_mode).toLowerCase() === 'override' ? 'override' : 'derived',
      contributoryWageOverrideHalalas: payrollRoundMoney(employment.gosi_contributory_wage_override_halalas),
      overrideReason: optionalText(employment.gosi_contributory_wage_override_reason) || null,
    });
  } catch (error) {
    throw new AppError(409, cleanText(error?.message) || 'core_payroll:gosi_calculation_failed');
  }
}

async function payrollApprovedLeaves(db, salonId, employeeId, dateFrom, dateTo) {
  // Apply employee and period filters in D1: the legacy listLeaves() reader
  // limits all salon leaves to 1,000 before applying employee filters.
  return dbAll(
    db,
    `SELECT * FROM employee_leaves
      WHERE salon_id = ? AND employee_id = ? AND status = 'approved'
        AND start_date <= ? AND end_date >= ?
        AND NOT (leave_type = 'permission' AND EXISTS (
          SELECT 1 FROM employee_permission_requests pr
          WHERE pr.salon_id = employee_leaves.salon_id
            AND pr.employee_id = employee_leaves.employee_id
            AND pr.id = employee_leaves.request_id
        ))
      ORDER BY start_date, id`,
    [salonId, employeeId, dateTo, dateFrom]
  );
}

async function buildCanonicalAttendanceSummary(
  db,
  salonId,
  employeeId,
  payrollMonth,
  employment,
  options = {},
  shiftRuntime = {}
) {
  const bounds = payrollMonthBoundsCanonical(payrollMonth);
  const servicePeriod = payrollServicePeriod(bounds, employment);
  const completedThrough = payrollCompletedThrough(bounds);
  const completedPeriodEnd =
    completedThrough < bounds.monthEnd ? completedThrough : bounds.monthEnd;
  const effectiveCompletedEnd =
    completedPeriodEnd < servicePeriod.periodEnd
      ? completedPeriodEnd
      : servicePeriod.periodEnd;
  const legacyAttendanceMode =
    cleanText(employment.attendance_payroll_mode).toLowerCase() === 'exempt'
      ? 'exempt'
      : 'required';

  // Preserve the original calculation contract for locked payroll
  // created before effective-dated attendance policy existed.
  const historicalLegacyPolicy =
    shiftRuntime.allowInactiveHistoricalPayroll === true &&
    !shiftRuntime.attendancePolicySnapshot;

  let attendancePolicySnapshot = null;
  let attendancePolicyRevision = null;

  if (servicePeriod.hasServiceInMonth && !historicalLegacyPolicy) {
    if (shiftRuntime.attendancePolicySnapshot) {
      attendancePolicySnapshot =
        validatePayrollAttendancePolicySnapshot(
          shiftRuntime.attendancePolicySnapshot,
          servicePeriod.periodStart,
          servicePeriod.periodEnd
        );
    } else {
      const stablePolicy =
        await loadStablePayrollAttendancePolicy(
          db,
          salonId,
          employeeId,
          servicePeriod.periodStart,
          servicePeriod.periodEnd
        );

      attendancePolicySnapshot =
        stablePolicy.snapshot;

      attendancePolicyRevision =
        stablePolicy.revision;
    }
  }

  const attendancePolicies = attendancePolicySnapshot
    ? payrollAttendancePolicyMap(attendancePolicySnapshot)
    : null;

  const attendanceMode =
    attendancePolicySnapshot?.mode || legacyAttendanceMode;

  const attendanceExemptionReason =
    attendancePolicySnapshot
      ? attendancePolicySnapshot.exemptionReasons.join(' / ') || null
      : optionalText(employment.attendance_payroll_exemption_reason) || null;
  if (!servicePeriod.hasServiceInMonth) {
    return {
      summary: {
        totalScheduledHours: 0,
        totalActualWorkedHours: 0,
        totalLateHours: 0,
        totalEarlyLeaveHours: 0,
        totalCompensatedLateHours: 0,
        attendanceCalculationVersion: "interval_minutes_v1",
        financialEvidenceConflicts: [],
        totalRawMissingMinutes: 0,
        totalMissingMinutes: 0,
        absenceDeductionOverlapMinutes: 0,
        totalRawMissingHours: 0,
        totalPermissionRequestedHours: 0,
        totalPermissionCoveredHours: 0,
        totalMissingHours: 0,
        totalExtraHours: 0,
        attendanceDays: 0,
        absentDays: 0,
        incompleteDays: 0,
        approvedLeaveDays: 0,
        approvedAbsenceDays: 0,
        employmentStartDate: servicePeriod.startDate,
        servicePeriodStart: servicePeriod.periodStart,
        servicePeriodEnd: servicePeriod.periodEnd,
        hasServiceInMonth: false,
        serviceScheduledDays: 0,
        absenceDeductionOverlapHours: 0,
        attendanceRecordCount: 0,
        attendanceLinkStatus: 'not_started',
        attendancePayrollMode: attendanceMode,
        attendancePayrollExemptionReason: null,
        attendanceDeductionEligible: false,
        attendanceDeductionNote: 'Payroll period is before the employee employment start date.',
        attendanceNotes: ['No payroll attendance obligations before employment start date.'],
      },
      dailyScheduledHours: 0,
    };
  }
  const [
    attendanceRows,
    leaveRows,
    absenceRows,
    permissionRows,
    activeRecallRows,
    shiftBatch,
  ] = await Promise.all([
    listAttendance(db, salonId, { employeeId, fromDate: servicePeriod.periodStart, toDate: servicePeriod.periodEnd }, options.externalAttendanceDb || null),
    payrollApprovedLeaves(db, salonId, employeeId, servicePeriod.periodStart, servicePeriod.periodEnd),
    listAbsences(db, salonId, { employeeId }),
    dbAll(db, `SELECT * FROM employee_permission_requests WHERE salon_id=? AND employee_id=? AND date_key BETWEEN ? AND ? ORDER BY date_key, created_at`, [salonId, employeeId, servicePeriod.periodStart, servicePeriod.periodEnd]).catch(() => []),
    dbAll(
      db,
      `SELECT leave_id, recall_date
         FROM employee_leave_recalls
        WHERE salon_id = ?
          AND employee_id = ?
          AND status = 'active'
          AND recall_date BETWEEN ? AND ?`,
      [salonId, employeeId, servicePeriod.periodStart, servicePeriod.periodEnd]
    ).catch(() => []),
    resolveEmployeeShiftsBatch(
      db,
      salonId,
      {
        employeeIds: [employeeId],
        dateFrom: servicePeriod.periodStart,
        dateTo: servicePeriod.periodEnd,
      },
      shiftRuntime
    ),
  ]);

  const recalledLeaveDates = new Set(
    (activeRecallRows || []).map(
      (row) =>
        `${cleanText(row.leave_id)}|${cleanText(row.recall_date)}`
    )
  );
  const sickPayrollAdjustment = effectiveCompletedEnd >= servicePeriod.periodStart
    ? statutorySickPayrollAdjustment({
        leaves: leaveRows,
        periodStart: servicePeriod.periodStart,
        periodEnd: effectiveCompletedEnd,
        recalledLeaveDates,
      })
    : { unpaidEquivalentDays: 0, affectedDays: 0 };
  const periodAttendance = (attendanceRows || []).filter((row) => cleanText(row.date_key) >= servicePeriod.periodStart && cleanText(row.date_key) <= servicePeriod.periodEnd);
  const punchRecordCount = periodAttendance.filter((row) => ['check_in', 'check_out'].includes(cleanText(row.record_type).toLowerCase())).length;
  const paidFullDayLeaveDates = new Set();
  let approvedLeaveDays = 0;
  let approvedAbsenceDays = 0;
  const absenceUnitsByDate = new Map();
  for (const leave of leaveRows || []) {
    if (payrollLeaveIsPartial(leave)) continue;
    const from = cleanText(leave.start_date) < servicePeriod.periodStart ? servicePeriod.periodStart : cleanText(leave.start_date);
    const to =
      cleanText(leave.end_date) > effectiveCompletedEnd
        ? effectiveCompletedEnd
        : cleanText(leave.end_date);
    if (!from || !to || from > to) continue;
    for (const dateKey of payrollDateKeys(from, to)) {
      if (!payrollLeaveCoversDate(leave, dateKey, recalledLeaveDates)) {
        continue;
      }
      if (payrollLeaveIsUnpaid(leave)) absenceUnitsByDate.set(dateKey,1);
      else {
        approvedLeaveDays += 1;
        paidFullDayLeaveDates.add(dateKey);
      }
    }
  }
  // This is a financial projection only. Never mutate source absence rows.
  const policyApplicableAbsenceRows = attendancePolicySnapshot
    ? filterPayrollAttendanceAbsences(
        absenceRows,
        attendancePolicySnapshot
      )
    : (absenceRows || []);

  const activeReplacementRestRows = await dbAll(
    db,
    `SELECT replacement_rest_date, rest_exception_id
       FROM employee_weekly_rest_rescheduling
      WHERE salon_id = ?
        AND employee_id = ?
        AND status = 'active'
        AND replacement_rest_date BETWEEN ? AND ?`,
    [
      salonId,
      employeeId,
      servicePeriod.periodStart,
      servicePeriod.periodEnd
    ]
  );

  const resolvedRestDates = new Set(
    activeReplacementRestRows
      .filter(operation => {
        const date = cleanText(
          operation.replacement_rest_date
        );

        const shift = (shiftBatch?.rows || []).find(
          row => cleanText(row.date) === date
        );

        return (
          shift?.source === 'exception' &&
          shift?.id === operation.rest_exception_id &&
          shift?.exception_type === 'off' &&
          !payrollShiftSchedule(shift).enabled
        );
      })
      .map(operation =>
        cleanText(operation.replacement_rest_date)
      )
  );

  const applicableAbsenceRows =
    policyApplicableAbsenceRows.filter(row => {
      if (
        !resolvedRestDates.has(
          cleanText(row.date_key)
        )
      ) {
        return true;
      }

      // Preserve manual and unclassified historical absences.
      return !isAutomaticAttendanceAbsence(row);
    });

  for (const absence of applicableAbsenceRows) {
    const dateKey = cleanText(absence.date_key);
    if (dateKey < servicePeriod.periodStart || dateKey > effectiveCompletedEnd) continue;
    absenceUnitsByDate.set(dateKey,Math.max(absenceUnitsByDate.get(dateKey)||0,payrollAbsenceUnit(absence.absence_type)));
  }
  const financialEvidenceConflicts = [];
  for (const dateKey of payrollDateKeys(servicePeriod.periodStart,effectiveCompletedEnd)) {
    const dayAbsenceUnit = applicableAbsenceRows.filter(row=>cleanText(row.date_key)===dateKey).reduce((max,row)=>Math.max(max,payrollAbsenceUnit(row.absence_type)),0);
    const fullUnpaidLeave = (leaveRows || []).some(row=>payrollLeaveCoversDate(row,dateKey,recalledLeaveDates)&&!payrollLeaveIsPartial(row)&&payrollLeaveIsUnpaid(row));
    const fullPaidLeave = paidFullDayLeaveDates.has(dateKey);
    const records = periodAttendance.filter(row=>cleanText(row.date_key)===dateKey&&["check_in","check_out"].includes(cleanText(row.record_type).toLowerCase()));
    const firstIn = records.find(row=>cleanText(row.record_type).toLowerCase()==="check_in");
    const lastOut = records.find(row=>cleanText(row.record_type).toLowerCase()==="check_out");
    const validPresence = records.length===2 && firstIn && lastOut && classifyAttendanceDuration(firstIn.recorded_at,lastOut.recorded_at).status==="valid";
    const schedule = payrollShiftSchedule((shiftBatch?.rows || []).find(row=>cleanText(row.date)===dateKey));
    const start = payrollTimeMinutes(schedule.start);
    let end = payrollTimeMinutes(schedule.end);
    if(start!=null&&end!=null&&end<start) end+=1440;
    const inMinute = validPresence ? payrollTimestampOffsetMinutes(firstIn.recorded_at,dateKey) : null;
    const outMinute = validPresence ? payrollTimestampOffsetMinutes(lastOut.recorded_at,dateKey) : null;
    const fullPresence = Boolean(validPresence&&schedule.enabled&&start!=null&&end!=null&&end>start&&inMinute!=null&&outMinute!=null&&inMinute<=start&&outMinute>=end);
    if(dayAbsenceUnit>0&&fullPaidLeave) financialEvidenceConflicts.push({date:dateKey,code:"paid_leave_absence_conflict"});
    if(dayAbsenceUnit>=1&&validPresence||dayAbsenceUnit===0.5&&fullPresence) financialEvidenceConflicts.push({date:dateKey,code:"absence_presence_conflict"});
    if(fullUnpaidLeave&&validPresence) financialEvidenceConflicts.push({date:dateKey,code:"unpaid_leave_presence_conflict"});
    if(fullPaidLeave&&fullUnpaidLeave) financialEvidenceConflicts.push({date:dateKey,code:"paid_unpaid_leave_conflict"});
    if(schedule.enabled&&start!=null&&end!=null&&end>start&&end<=1440) {
      const paidFinancialIntervals = mergeAttendanceIntervals([
        ...(fullPaidLeave?[[start,end]]:[]),
        ...payrollPaidPermissionIntervals(permissionRows,dateKey,start,end),
        ...payrollPaidLeaveIntervals(leaveRows,dateKey,start,end,recalledLeaveDates),
      ]);
      const unpaidFinancialIntervals = mergeAttendanceIntervals([
        ...(fullUnpaidLeave?[[start,end]]:[]),
        ...payrollUnpaidLeaveIntervals(leaveRows,dateKey,start,end,recalledLeaveDates),
        ...payrollPaidPermissionIntervals(permissionRows.map(row=>({...row,financial_effect:cleanText(row.financial_effect).toLowerCase()==="unpaid"?"paid":"excluded"})),dateKey,start,end),
      ]);
      const conflictingFinancialMinutes = attendanceIntervalMinutes(intersectAttendanceIntervals(paidFinancialIntervals,unpaidFinancialIntervals));
      if(conflictingFinancialMinutes>0) financialEvidenceConflicts.push({date:dateKey,code:"paid_unpaid_overlap",minutes:conflictingFinancialMinutes});
    }
  }

  approvedLeaveDays = payrollRoundHours(approvedLeaveDays);
  approvedAbsenceDays = [...absenceUnitsByDate.values()].reduce((total,unit)=>total+unit,0);

  if (attendanceMode === 'exempt') {
    return {
      summary: {
        totalScheduledHours: 0,
        totalActualWorkedHours: 0,
        totalLateHours: 0,
        totalEarlyLeaveHours: 0,
        totalCompensatedLateHours: 0,
        attendanceCalculationVersion: "interval_minutes_v1",
        totalRawMissingMinutes: 0,
        totalMissingMinutes: 0,
        absenceDeductionOverlapMinutes: 0,
        totalRawMissingHours: 0,
        totalPermissionRequestedHours: 0,
        totalPermissionCoveredHours: 0,
        totalMissingHours: 0,
        totalExtraHours: 0,
        attendanceDays: 0,
        absentDays: 0,
        incompleteDays: 0,
        financialEvidenceConflicts,
        approvedLeaveDays,
        approvedAbsenceDays,
        statutorySickUnpaidEquivalentDays: sickPayrollAdjustment.unpaidEquivalentDays,
        statutorySickReducedPayDays: sickPayrollAdjustment.affectedDays,
        employmentStartDate: servicePeriod.startDate,
        servicePeriodStart: servicePeriod.periodStart,
        servicePeriodEnd: servicePeriod.periodEnd,
        hasServiceInMonth: true,
        serviceScheduledDays: 0,
        absenceDeductionOverlapHours: 0,
        attendanceRecordCount: punchRecordCount,
        attendanceLinkStatus: 'exempt',
        attendancePayrollMode: 'exempt',
        attendancePayrollExemptionReason: attendanceExemptionReason,
        attendancePolicySnapshot,
        attendancePolicyRevision,
        attendancePolicyCoverage: attendancePolicySnapshot?.coverage || 'exempt',
        attendanceExemptDayCount: attendancePolicySnapshot?.exemptDayCount ?? null,
        attendanceRequiredDayCount: attendancePolicySnapshot?.requiredDayCount ?? null,
        requiredAttendanceRecordCount: 0,
        attendanceDeductionEligible: false,
        attendanceDeductionNote: attendanceExemptionReason
          ? `معفى من البصمة للراتب: ${attendanceExemptionReason}`
          : 'معفى من البصمة للراتب.',
        attendanceNotes: ['Canonical Core attendance exemption applied.'],
      },
      dailyScheduledHours: 0,
    };
  }

  const shiftsByDate = new Map((shiftBatch?.rows || []).map((row) => [cleanText(row.date), row]));
  const recordsByDate = new Map();
  for (const row of periodAttendance) {
    const dateKey = cleanText(row.date_key);
    const list = recordsByDate.get(dateKey) || [];
    list.push(row);
    recordsByDate.set(dateKey, list);
  }
  let totalScheduledMinutes = 0;
  let totalActualMinutes = 0;
  let totalLateMinutes = 0;
  let totalCompensatedLateMinutes = 0;
  let totalEarlyMinutes = 0;
  let totalMissingMinutes = 0;
  let totalExtraMinutes = 0;
  let totalPermissionRequestedMinutes = 0;
  let totalPermissionCoveredMinutes = 0;
  let absenceDeductionOverlapMinutes = 0;
  let attendanceDays = 0;
  let absentDays = 0;
  let incompleteDays = 0;
  const attendanceReviewNotes = [];
  function flagAttendanceReview(dateKey, reason) {
    incompleteDays += 1;
    attendanceReviewNotes.push(`${dateKey}: ${reason}`);
  }
  const scheduleHours = [];

  if (effectiveCompletedEnd >= servicePeriod.periodStart) {
    for (const dateKey of payrollDateKeys(servicePeriod.periodStart, effectiveCompletedEnd)) {
      const schedule = payrollShiftSchedule(shiftsByDate.get(dateKey));
      if (!schedule.enabled) continue;
      const scheduledHours = payrollHoursBetween(schedule.start, schedule.end);
      if (scheduledHours <= 0) continue;
      const scheduledMinutes = Math.round(scheduledHours * 60);
      scheduleHours.push(scheduledHours);
      totalScheduledMinutes += scheduledMinutes;

      // Scheduled service remains evidence of employment.
      // Exempt days do not produce punch-derived deductions.
      if (attendancePolicies?.get(dateKey)?.mode === 'exempt') {
        continue;
      }

      if (paidFullDayLeaveDates.has(dateKey)) continue;

      const fullUnpaidLeave = (leaveRows || []).some((row) => payrollLeaveCoversDate(row, dateKey, recalledLeaveDates) && payrollLeaveIsUnpaid(row) && !payrollLeaveIsPartial(row));
      const recordedAbsenceUnit = applicableAbsenceRows
        .filter((row) => cleanText(row.date_key) === dateKey)
        .reduce((total, row) => Math.max(total, payrollAbsenceUnit(row.absence_type)), 0);
      const absenceUnit = Math.max(fullUnpaidLeave ? 1 : 0, recordedAbsenceUnit);
      const dailyAbsenceCoverageMinutes = Math.round(scheduledMinutes * absenceUnit);

      const records = (recordsByDate.get(dateKey) || [])
        .filter((row) => ['check_in', 'check_out'].includes(cleanText(row.record_type).toLowerCase()))
        .sort((a, b) => cleanText(a.recorded_at).localeCompare(cleanText(b.recorded_at)));
      const firstIn = records.find((row) => cleanText(row.record_type).toLowerCase() === 'check_in');
      const lastOut = [...records].reverse().find((row) => cleanText(row.record_type).toLowerCase() === 'check_out');
      if (!firstIn && !lastOut) {
        absentDays += 1;
        const permission = payrollPermissionMinutesForDate(permissionRows, dateKey);
        totalPermissionRequestedMinutes += permission.paid + permission.unpaid;
        const shiftStart = payrollTimeMinutes(schedule.start);
        let shiftEnd = payrollTimeMinutes(schedule.end);
        if (shiftStart == null || shiftEnd == null) throw new Error("core_payroll:invalid_attendance_schedule");
        if (shiftEnd <= shiftStart) shiftEnd += 1440;
        const paidCoverageIntervals = mergeAttendanceIntervals([
          ...payrollPaidPermissionIntervals(permissionRows,dateKey,shiftStart,shiftEnd),
          ...payrollPaidLeaveIntervals(leaveRows,dateKey,shiftStart,shiftEnd,recalledLeaveDates),
        ]);
        const cover = Math.min(scheduledMinutes,attendanceIntervalMinutes(paidCoverageIntervals));
        totalPermissionCoveredMinutes += cover;
        const uncoveredMinutes = Math.max(0, scheduledMinutes - cover);
        totalMissingMinutes += uncoveredMinutes;
        absenceDeductionOverlapMinutes += Math.min(uncoveredMinutes,dailyAbsenceCoverageMinutes);

        // A completed scheduled day with no punches is a payroll absence.
        // Keep covered portions proportional and prevent the same hours
        // from also becoming an attendance-hours deduction.
        if (absenceUnit <= 0 && uncoveredMinutes > 0) {
          const automaticAbsenceUnit = Math.min(1, uncoveredMinutes / scheduledMinutes);
          approvedAbsenceDays += automaticAbsenceUnit;
          absenceDeductionOverlapMinutes += uncoveredMinutes;
        }
        continue;
      }
      if (!firstIn || !lastOut || records.length !== 2) {
        const reason = !firstIn ? 'بصمة الحضور مفقودة' : !lastOut ? 'بصمة الانصراف مفقودة' : `تعدد البصمات (${records.length}) — يلزم التحقق من السجل الصحيح`;
        flagAttendanceReview(dateKey, reason);
        continue;
      }
      const duration = classifyAttendanceDuration(firstIn.recorded_at, lastOut.recorded_at);
      if (duration.status !== "valid") {
        const reason = duration.status === 'duration_review_required' ? 'مدة الجلسة تتطلب مراجعة' : duration.status === 'invalid_sequence' ? 'ترتيب الحضور والانصراف غير صحيح' : 'وقت البصمة غير صالح';
        flagAttendanceReview(dateKey, reason);
        continue;
      }
      const checkIn = payrollTimestampOffsetMinutes(firstIn.recorded_at, dateKey);
      const checkOut = payrollTimestampOffsetMinutes(lastOut.recorded_at, dateKey);
      const scheduleStart = payrollTimeMinutes(schedule.start);
      let scheduleEnd = payrollTimeMinutes(schedule.end);
      if (checkIn == null || checkOut == null || scheduleStart == null || scheduleEnd == null) {
        flagAttendanceReview(dateKey, 'تعذر مطابقة وقت البصمة مع جدول الدوام');
        continue;
      }
      if (scheduleEnd <= scheduleStart) scheduleEnd += 24 * 60;
      // Match the attendance worker checkout window (180 minutes after shift end).
      // Do not silently credit an out-of-window punch as overtime.
      if (checkOut > scheduleEnd + 180) {
        flagAttendanceReview(dateKey, 'الانصراف بعد انتهاء مهلة الدوام — يلزم مراجعة البصمة');
        continue;
      }
      attendanceDays += 1;
      const workedMinutes = Math.max(0, checkOut - checkIn);
      const unpaidLeaveIntervals = payrollUnpaidLeaveIntervals(leaveRows,dateKey,scheduleStart,scheduleEnd,recalledLeaveDates);
      const unpaidPermissionIntervals = payrollPaidPermissionIntervals(permissionRows.map(row => cleanText(row.financial_effect).toLowerCase() === "unpaid" ? {...row,financial_effect:"paid"} : {...row,financial_effect:"excluded"}),dateKey,scheduleStart,scheduleEnd);
      const unpaidIntervals = mergeAttendanceIntervals([...unpaidLeaveIntervals,...unpaidPermissionIntervals]);
      const unpaidInside = attendanceIntervalMinutes(intersectAttendanceIntervals(unpaidIntervals,[[checkIn,checkOut]]));
      const paidWorkedMinutes = Math.max(0,workedMinutes-unpaidInside);
      totalActualMinutes += paidWorkedMinutes;
      const minutePolicy = calculateAttendanceMinutePolicy({
        actualLateMinutes: Math.min(scheduledMinutes, Math.max(0, checkIn - scheduleStart)),
        earlyLeaveMinutes: Math.min(scheduledMinutes, Math.max(0, scheduleEnd - checkOut)),
        afterScheduleMinutes: Math.max(0, checkOut - Math.max(scheduleEnd, checkIn)),
      });
      const insideLateGrace = minutePolicy.actualLateMinutes > 0 && minutePolicy.actualLateMinutes <= Math.max(0, Math.round(Number(schedule.lateGraceMinutes) || 0));
      totalLateMinutes += insideLateGrace ? 0 : minutePolicy.uncompensatedLateMinutes;
      totalEarlyMinutes += minutePolicy.earlyLeaveMinutes;


      const lateWindow = [[scheduleStart, Math.min(scheduleEnd,Math.max(scheduleStart,checkIn))]];
      const earlyWindow = [[Math.max(scheduleStart,Math.min(scheduleEnd,checkOut)),scheduleEnd]];
      const paidIntervals = mergeAttendanceIntervals([
        ...payrollPaidPermissionIntervals(permissionRows,dateKey,scheduleStart,scheduleEnd),
        ...payrollPaidLeaveIntervals(leaveRows,dateKey,scheduleStart,scheduleEnd,recalledLeaveDates),
      ]);
      const lateUnpaid = intersectAttendanceIntervals(lateWindow,unpaidIntervals);
      const ordinaryLate = subtractAttendanceIntervals(lateWindow,unpaidIntervals);
      const effectivePaid = subtractAttendanceIntervals(paidIntervals,unpaidIntervals);
      const uncoveredOrdinaryLate = subtractAttendanceIntervals(ordinaryLate,effectivePaid);
      const earlyUncovered = subtractAttendanceIntervals(earlyWindow,effectivePaid);
      const compensatedMinutes = Math.min(attendanceIntervalMinutes(uncoveredOrdinaryLate),Math.max(0,checkOut-Math.max(scheduleEnd,checkIn)));
      totalCompensatedLateMinutes += compensatedMinutes;
      const unpaidLateMinutes = attendanceIntervalMinutes(lateUnpaid);
      const ordinaryLateMinutes = attendanceIntervalMinutes(uncoveredOrdinaryLate);
      const earlyMissingMinutes = attendanceIntervalMinutes(earlyUncovered);
      const rawMissing = Math.min(scheduledMinutes,unpaidLateMinutes+Math.max(0,ordinaryLateMinutes-compensatedMinutes)+earlyMissingMinutes+unpaidInside);
      const paidPunchCoverage = attendanceIntervalMinutes(intersectAttendanceIntervals(effectivePaid,[...lateWindow,...earlyWindow]));
      const permission = payrollPermissionMinutesForDate(permissionRows, dateKey);
      totalPermissionRequestedMinutes += permission.paid + permission.unpaid;
      const covered = paidPunchCoverage;
      totalPermissionCoveredMinutes += covered;
      totalMissingMinutes += rawMissing;
      absenceDeductionOverlapMinutes += Math.min(rawMissing,dailyAbsenceCoverageMinutes);
      totalExtraMinutes += Math.max(0,checkOut-Math.max(scheduleEnd,checkIn)-compensatedMinutes);
    }
  }

  const dailyScheduledHours = scheduleHours.length
    ? payrollRoundHours(scheduleHours.reduce((sum, value) => sum + value, 0) / scheduleHours.length)
    : payrollRoundHours(employment.daily_scheduled_hours);
  const requiredPunchRecordCount = attendancePolicies
    ? periodAttendance.filter(row =>
        attendancePolicies.get(cleanText(row.date_key))?.mode === 'required' &&
        ['check_in', 'check_out'].includes(
          cleanText(row.record_type).toLowerCase()
        )
      ).length
    : punchRecordCount;

  const deductionEligible = requiredPunchRecordCount > 0;
  return {
    summary: {
      totalScheduledHours: payrollRoundHours(totalScheduledMinutes / 60),
      totalActualWorkedHours: payrollRoundHours(totalActualMinutes / 60),
      totalLateHours: payrollRoundHours(totalLateMinutes / 60),
      totalEarlyLeaveHours: payrollRoundHours(totalEarlyMinutes / 60),
      totalCompensatedLateHours: payrollRoundHours(totalCompensatedLateMinutes / 60),
      attendanceCalculationVersion: "interval_minutes_v1",
      totalRawMissingMinutes: totalMissingMinutes,
      totalMissingMinutes: deductionEligible ? totalMissingMinutes : 0,
      absenceDeductionOverlapMinutes,
      totalRawMissingHours: payrollRoundHours(totalMissingMinutes / 60),
      totalPermissionRequestedHours: payrollRoundHours(totalPermissionRequestedMinutes / 60),
      totalPermissionCoveredHours: payrollRoundHours(totalPermissionCoveredMinutes / 60),
      totalMissingHours: deductionEligible ? payrollRoundHours(totalMissingMinutes / 60) : 0,
      totalExtraHours: payrollRoundHours(totalExtraMinutes / 60),
      attendanceDays,
      absentDays,
      financialEvidenceConflicts,
      incompleteDays,
      approvedLeaveDays,
      approvedAbsenceDays,
      statutorySickUnpaidEquivalentDays: sickPayrollAdjustment.unpaidEquivalentDays,
      statutorySickReducedPayDays: sickPayrollAdjustment.affectedDays,
      employmentStartDate: servicePeriod.startDate,
      servicePeriodStart: servicePeriod.periodStart,
      servicePeriodEnd: servicePeriod.periodEnd,
      hasServiceInMonth: true,
      serviceScheduledDays: scheduleHours.length,
      absenceDeductionOverlapHours: payrollRoundHours(absenceDeductionOverlapMinutes / 60),
      attendanceRecordCount: punchRecordCount,
      attendanceLinkStatus: deductionEligible ? 'confirmed' : 'unlinked',
      attendancePayrollMode: 'required',
      attendancePayrollExemptionReason: attendanceExemptionReason,
      attendancePolicySnapshot,
      attendancePolicyRevision,
      attendancePolicyCoverage: attendancePolicySnapshot?.coverage || 'required',
      attendanceExemptDayCount: attendancePolicySnapshot?.exemptDayCount ?? null,
      attendanceRequiredDayCount: attendancePolicySnapshot?.requiredDayCount ?? null,
      requiredAttendanceRecordCount: requiredPunchRecordCount,
      attendanceDeductionEligible: deductionEligible,
      attendanceDeductionNote: deductionEligible ? null : 'لم يتم تطبيق خصم ساعات تلقائي لأن سجلات الحضور غير مرتبطة أو غير متاحة.',
      attendanceNotes: ['Canonical Core D1 attendance summary.', ...attendanceReviewNotes],
    },
    dailyScheduledHours,
  };
}

async function buildCanonicalPayrollAuthority(db, salonId, employeeId, payrollMonth, data = {}, options = {}) {
  const employment = await canonicalEmployment(
    db,
    salonId,
    employeeId,
    { historicalPayrollMonth: payrollMonth }
  );
  const attendance = await buildCanonicalAttendanceSummary(db, salonId, employeeId, payrollMonth, employment, options);
  const summary = attendance.summary;

  if (summary.attendancePolicySnapshot) {
    const calculatedRevision =
      validateAttendancePolicyRevision(
        summary.attendancePolicyRevision
      );

    const latestRevision =
      await readAttendancePolicyRevision(
        db,
        salonId,
        employeeId
      );

    if (calculatedRevision !== latestRevision) {
      throw new AppError(
        409,
        'core_payroll:attendance_policy_revision_mismatch'
      );
    }
  }

  const baseSalaryHalalas = payrollRoundMoney(employment.base_salary_halalas);
  const allowancesHalalas = payrollRoundMoney(employment.housing_allowance_halalas) + payrollRoundMoney(employment.transportation_allowance_halalas) + payrollRoundMoney(employment.other_allowances_halalas);
  const hasServiceInMonth = summary.hasServiceInMonth !== false;
  const serviceScheduledDays = Math.max(0, Number(summary.serviceScheduledDays || 0) || 0);
  const partialServicePeriod =
    cleanText(summary.servicePeriodStart) > payrollMonthBoundsCanonical(payrollMonth).monthStart ||
    cleanText(summary.servicePeriodEnd) < payrollMonthBoundsCanonical(payrollMonth).monthEnd;
  const configuredWorkDays = Math.max(0, Number(employment.expected_work_days || 0) || 0);
  const configuredMonthlyHours = summary.attendancePayrollMode === 'exempt'
    ? 0
    : partialServicePeriod
      ? 0
      : Math.max(0, Number(employment.expected_work_hours || 0) || 0);
  const workDays = !hasServiceInMonth
    ? 0
    : partialServicePeriod && serviceScheduledDays > 0
    ? serviceScheduledDays
    : configuredWorkDays;
  const dailyScheduledHours = summary.attendancePayrollMode === 'exempt' ? 0 : (attendance.dailyScheduledHours || Math.max(0, Number(employment.daily_scheduled_hours || 0) || 0));
  const monthlyHours = configuredMonthlyHours > 0 ? configuredMonthlyHours : (workDays > 0 && dailyScheduledHours > 0 ? Math.round(workDays * dailyScheduledHours * 100) / 100 : 0);
  const fixedActualWageHalalas =
    calculateFixedActualWageHalalas({
      baseSalaryHalalas,
      allowancesHalalas,
    });

  const dailyRateHalalas =
    calculateMonthlyDailyWageHalalas({
      baseSalaryHalalas,
      allowancesHalalas,
    });

  const statutoryHourlyRates =
    summary.attendancePayrollMode === 'exempt'
      ? {
          reviewRequired: false,
          actualHourlyHalalas: 0,
          basicHourlyHalalas: 0,
        }
      : calculateStatutoryHourlyRates({
          baseSalaryHalalas,
          allowancesHalalas,
          dailyNormalHours: dailyScheduledHours,
        });

  const hourlyRateHalalas =
    statutoryHourlyRates.reviewRequired
      ? 0
      : statutoryHourlyRates.actualHourlyHalalas;
  const setupMissing = [];
  if (!employeeId) setupMissing.push('employeeId');
  if (baseSalaryHalalas <= 0) setupMissing.push('baseSalary');
  if (workDays <= 0) setupMissing.push('workDays');
  if (summary.attendancePayrollMode !== 'exempt' && monthlyHours <= 0) setupMissing.push('monthlyHours');
  const payrollSetupComplete = setupMissing.length === 0;
  const {
    statutorySickPayReductionHalalas,
    absenceDeductionHalalas,
    rawMissingHoursDeductionHalalas,
  } = calculatePayrollAttendanceDeductions(summary, {
    dailyRateHalalas,
    hourlyRateHalalas,
    absenceEligible: payrollSetupComplete,
    hourlyEligible: summary.attendanceDeductionEligible && payrollSetupComplete,
    roundMoney: Math.round,
  });
  summary.statutorySickPayReductionHalalas = statutorySickPayReductionHalalas;

  const attendanceDeductionDeferral =
    await getCanonicalAttendanceDeductionDeferral(
      db,
      salonId,
      {
        employeeId,
        originalPayrollMonth: payrollMonth,
        canonicalAmountHalalas:
          rawMissingHoursDeductionHalalas,
      }
    );

  const missingHoursDeductionHalalas =
    attendanceDeductionDeferral
      ? 0
      : rawMissingHoursDeductionHalalas;

  const activeAttendanceDeferralInstallment =
    attendanceDeductionDeferral?.installments?.find(
      (item) =>
        ['scheduled', 'applied'].includes(
          cleanText(item?.status)
        )
    ) || null;

  summary.attendanceDerivedMissingHoursDeductionHalalas =
    rawMissingHoursDeductionHalalas;

  summary.attendanceDeferredMissingHoursDeductionHalalas =
    attendanceDeductionDeferral
      ? rawMissingHoursDeductionHalalas
      : 0;

  summary.attendanceCollectedMissingHoursDeductionHalalas =
    missingHoursDeductionHalalas;

  summary.attendanceDeductionDeferral =
    attendanceDeductionDeferral
      ? {
          obligationId:
            attendanceDeductionDeferral.id,
          sourceType:
            attendanceDeductionDeferral.sourceType,
          sourceRef:
            attendanceDeductionDeferral.sourceRef,
          originalPayrollMonth:
            attendanceDeductionDeferral.originalPayrollMonth,
          targetPayrollMonth:
            activeAttendanceDeferralInstallment
              ?.targetPayrollMonth || null,
          amountHalalas:
            attendanceDeductionDeferral
              .originalAmountHalalas,
          status:
            attendanceDeductionDeferral.status,
        }
      : null;

  const overtimeEnabled = activeFlag(employment.overtime_enabled);
  const overtimeMultiplier = Math.max(
    1.5,
    Number(employment.overtime_multiplier || 1.5) || 1.5
  );
  const detectedExtraHours = Math.max(
    0,
    Number(summary.totalExtraHours || 0) || 0
  );
  const reconciledCashOvertimeRows =
    await listReconciledCashOvertimeForPayroll(
      db,
      salonId,
      employeeId,
      payrollMonth
    );
  const reconciledOvertimeMinutes =
    reconciledCashOvertimeRows.reduce(
      (total, row) =>
        total + Math.max(0, Number(row.actual_worked_minutes || 0) || 0),
      0
    );

  if (!overtimeEnabled && reconciledOvertimeMinutes > 0) {
    throw new AppError(
      409,
      'core_payroll:reconciled_overtime_policy_disabled'
    );
  }

  const financialOvertimeHours =
    payrollRoundHours(reconciledOvertimeMinutes / 60);

  summary.rawDetectedExtraHours = detectedExtraHours;
  summary.reconciledCashOvertimeMinutes = reconciledOvertimeMinutes;
  summary.reconciledCashOvertimeHours = financialOvertimeHours;
  summary.overtimeFinancialAuthority = 'reconciled_cash_overtime_only';
  summary.overtimeSourceSnapshot = reconciledCashOvertimeRows.map((row) => ({
    id: cleanText(row.id),
    requestId: cleanText(row.request_id) || null,
    date: cleanText(row.date_key),
    minutes: Math.max(0, Number(row.actual_worked_minutes || 0) || 0),
    financialStatus: cleanText(row.financial_status),
    attendanceReconciledAt: cleanText(row.attendance_reconciled_at) || null,
    policyVersion: cleanText(row.policy_version) || null,
  }));

  const overtimeCalculation =
    financialOvertimeHours > 0
      ? calculateStatutoryOvertimeHalalas({
          baseSalaryHalalas,
          allowancesHalalas,
          dailyNormalHours: dailyScheduledHours,
          overtimeMinutes: reconciledOvertimeMinutes,
          basicPremiumBps: Math.max(
            5000,
            Math.round((overtimeMultiplier - 1) * 10000)
          ),
        })
      : {
          actualHourlyHalalas:
            statutoryHourlyRates.actualHourlyHalalas || 0,
          basicHourlyHalalas:
            statutoryHourlyRates.basicHourlyHalalas || 0,
          amountHalalas: 0,
        };

  if (
    financialOvertimeHours > 0 &&
    overtimeCalculation.reviewRequired
  ) {
    throw new AppError(
      409,
      'core_payroll:overtime_daily_hours_required'
    );
  }

  const overtimeValueHalalas = payrollRoundMoney(
    overtimeCalculation.amountHalalas
  );
  const gosiSnapshot = canonicalGosiFromEmployment(employment, payrollMonth);
  const insuranceDeductionHalalas = payrollRoundMoney(gosiSnapshot?.employee?.deductionHalalas);
  const employerGosiContributionHalalas = payrollRoundMoney(gosiSnapshot?.employer?.contributionHalalas);
  return {
    employment,
    summary,
    baseSalaryHalalas,
    allowancesHalalas,
    laborPolicyVersion: SA_LABOR_POLICY_VERSION,
    fixedActualWageHalalas,
    wageSourceUpdatedAt: buildPayrollWageSourceVersion(employment),
    overtimeActualHourlyHalalas:
      payrollRoundMoney(
        overtimeCalculation.actualHourlyHalalas
      ),
    overtimeBasicHourlyHalalas:
      payrollRoundMoney(
        overtimeCalculation.basicHourlyHalalas
      ),
    workDays,
    monthlyHours,
    dailyScheduledHours,
    dailyRateHalalas,
    hourlyRateHalalas,
    absenceDeductionHalalas,
    statutorySickPayReductionHalalas,
    rawMissingHoursDeductionHalalas,
    missingHoursDeductionHalalas,
    attendanceDeductionDeferral,
    detectedExtraHours,
    reconciledOvertimeMinutes,
    overtimeSourceSnapshot: summary.overtimeSourceSnapshot,
    overtimeEnabled,
    financialOvertimeHours,
    overtimeMultiplier,
    overtimeValueHalalas,
    gosiSnapshot,
    insuranceDeductionHalalas,
    employerGosiContributionHalalas,
    payrollSetupComplete,
    payrollSetupMissing: setupMissing,
    monthlyHoursSource: summary.attendancePayrollMode === 'exempt' ? 'not_required_attendance_exempt' : configuredMonthlyHours > 0 ? 'configured_monthly_hours' : dailyScheduledHours > 0 ? 'configured_daily_hours' : 'missing',
  };
}

function intMoney(value) {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number) || number < 0) {
    const error = new Error('invalid_money');
    error.code = 'core_payroll:invalid_money';
    throw error;
  }
  return Math.round(number);
}

function numberValue(value, fallback = 0) {
  const number = Number(value ?? fallback);
  return Number.isFinite(number) ? number : fallback;
}

function optionalNumber(value) {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function activeFlag(value) {
  return value === true || value === 1 || value === '1' || value === 'true' ? 1 : 0;
}

function targetSchemaUnavailable(error) {
  const message = cleanText(error?.message).toLowerCase();
  return message.includes('no such table') || message.includes('unhandled fake d1');
}

function jsonText(value, fallback) {
  if (typeof value === 'string') {
    try {
      JSON.parse(value);
      return value;
    } catch {}
  }
  return JSON.stringify(value === undefined ? fallback : value);
}

function parseJsonArray(value) {
  try {
    const parsed = JSON.parse(cleanText(value) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonObject(value) {
  try {
    const parsed = JSON.parse(cleanText(value) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function deductionItemsTotal(items) {
  return (Array.isArray(items) ? items : []).reduce((sum, item) => {
    const amount = Number(item?.amountHalalas ?? item?.amount_halalas ?? item?.amount ?? 0);
    return sum + (Number.isFinite(amount) && amount > 0 ? Math.round(amount) : 0);
  }, 0);
}


function deferrableDeductionItemKind(item) {
  return cleanText(
    item?.obligationKind ??
    item?.obligation_kind ??
    item?.trace?.obligationKind ??
    item?.trace?.obligation_kind ??
    item?.deductionKind ??
    item?.deduction_kind ??
    item?.kind ??
    ''
  ).toLowerCase();
}

function deferrableDeductionItemsTotal(items) {
  return (Array.isArray(items) ? items : []).reduce((sum, item) => {
    const kind = deferrableDeductionItemKind(item);
    if (!isDeferrableDeductionKind(kind)) return sum;

    const amount = Number(
      item?.amountHalalas ??
      item?.amount_halalas ??
      item?.amount ??
      0
    );

    return sum + (
      Number.isFinite(amount) && amount > 0
        ? Math.round(amount)
        : 0
    );
  }, 0);
}
function cleanStatus(value) {
  const status = cleanText(value || 'draft');
  if (['draft', 'reviewed', 'approved', 'paid'].includes(status)) return status;
  throw new AppError(400, 'core_payroll:invalid_status');
}

function lockedStatus(status) {
  return ['approved', 'paid'].includes(cleanText(status));
}

function appendAudit(row, action, actor = {}) {
  const entries = parseJsonArray(row?.audit_log_json);
  entries.push({
    action,
    byUid: optionalText(actor.uid) || null,
    byEmail: optionalText(actor.email) || null,
    at: nowIso(),
  });
  return JSON.stringify(entries);
}

function appendAuditEntry(row, entry = {}) {
  const entries = parseJsonArray(row?.audit_log_json);
  entries.push({
    ...entry,
    byUid: optionalText(entry.byUid ?? entry.by_uid) || null,
    byEmail: optionalText(entry.byEmail ?? entry.by_email) || null,
    at: optionalText(entry.at) || nowIso(),
  });
  return JSON.stringify(entries);
}

function payrollSetupMissing(row = {}, attendancePayrollMode = 'required') {
  const missing = [];
  const scheduleSnapshot = parseJsonObject(row.schedule_snapshot_json);
  const scheduleMissing = Array.isArray(scheduleSnapshot.payrollSetupMissing)
    ? scheduleSnapshot.payrollSetupMissing.map((item) => cleanText(item)).filter(Boolean)
    : [];
  const dailyScheduledHours = numberValue(
    scheduleSnapshot.dailyScheduledHours ?? scheduleSnapshot.daily_scheduled_hours,
    0
  );
  const attendanceExempt = attendancePayrollMode === 'exempt';

  if (!cleanText(row.employee_id)) missing.push('employeeId');
  if (numberValue(row.base_salary_halalas, 0) <= 0) missing.push('baseSalary');
  if (numberValue(row.work_days, 0) <= 0) missing.push('workDays');
  if (
    !attendanceExempt &&
    numberValue(row.monthly_hours, 0) <= 0 &&
    dailyScheduledHours <= 0
  ) {
    missing.push('monthlyHours');
  }

  for (const key of scheduleMissing) {
    if (key === 'overtimeMultiplier') continue;
    if (attendanceExempt && key === 'monthlyHours') continue;
    if (!missing.includes(key)) missing.push(key);
  }
  return missing;
}

function assertPayrollSetupComplete(row, attendancePayrollMode = 'required') {
  const missing = payrollSetupMissing(row, attendancePayrollMode);
  if (missing.length) {
    throw new AppError(409, 'core_payroll:setup_incomplete');
  }
}

function assertCanonicalSalaryAdvanceCap(row) {
  const capBaseHalalas = Math.max(
    0,
    Number(row?.gross_salary_halalas || 0) -
      Number(row?.absence_deduction_halalas || 0) -
      Number(row?.missing_hours_deduction_halalas || 0)
  );
  const advanceHalalas = Math.max(0, Number(row?.advances_halalas || 0));
  const capHalalas = employerLoanDeductionCapHalalas(capBaseHalalas);
  if (advanceHalalas > capHalalas) {
    throw new AppError(
      409,
      'core_payroll:employer_loan_deduction_cap_exceeded',
      'core_payroll:employer_loan_deduction_cap_exceeded',
      {
        employeeId: normalizeId(row?.employee_id),
        payrollMonth: cleanText(row?.payroll_month),
        advanceHalalas,
        capBaseHalalas,
        capHalalas,
        excessHalalas: advanceHalalas - capHalalas,
      }
    );
  }
}

async function assertPayrollApprovalReady(
  db,
  salonId,
  row,
  options = {}
) {
  const snapshot = parseJsonObject(
    row?.attendance_summary_json
  );
  const snapshotMode =
    cleanText(
      snapshot.attendancePayrollMode ??
        snapshot.attendance_payroll_mode
    ).toLowerCase() === 'exempt'
      ? 'exempt'
      : 'required';
  let effectiveMode = snapshotMode;

  if (options.validateCanonicalPolicy !== false) {
    const employment = await canonicalEmployment(
      db,
      salonId,
      row.employee_id,
      { historicalPayrollMonth: row.payroll_month }
    );

    const canonicalBaseSalaryHalalas = intMoney(
      employment.base_salary_halalas
    );

    const canonicalAllowancesHalalas =
      intMoney(employment.housing_allowance_halalas) +
      intMoney(employment.transportation_allowance_halalas) +
      intMoney(employment.other_allowances_halalas);

    const canonicalFixedActualWageHalalas =
      calculateFixedActualWageHalalas({
        baseSalaryHalalas: canonicalBaseSalaryHalalas,
        allowancesHalalas: canonicalAllowancesHalalas,
      });

    if (
      intMoney(row.base_salary_halalas) !==
        canonicalBaseSalaryHalalas ||
      intMoney(row.allowances_halalas) !==
        canonicalAllowancesHalalas ||
      intMoney(row.fixed_actual_wage_halalas) !==
        canonicalFixedActualWageHalalas ||
      cleanText(row.labor_policy_version) !==
        SA_LABOR_POLICY_VERSION ||
      cleanText(row.wage_source_updated_at) !== cleanText(buildPayrollWageSourceVersion(employment))
    ) {
      throw new AppError(
        409,
        'core_payroll:wage_snapshot_stale'
      );
    }

    let canonicalMode =
      cleanText(
        employment?.attendance_payroll_mode
      ).toLowerCase() === 'exempt'
        ? 'exempt'
        : 'required';

    let canonicalExemptionReason =
      optionalText(
        employment.attendance_payroll_exemption_reason
      ) || null;

    const savedPolicy =
      snapshot.attendancePolicySnapshot;

    if (savedPolicy) {
      const currentEmployment = employment;

      const bounds =
        payrollMonthBoundsCanonical(
          row.payroll_month
        );

      const servicePeriod =
        payrollServicePeriod(
          bounds,
          currentEmployment
        );

      if (!servicePeriod.hasServiceInMonth) {
        throw new AppError(
          409,
          'core_payroll:attendance_policy_mismatch'
        );
      }

      validatePayrollAttendancePolicySnapshot(
        savedPolicy,
        servicePeriod.periodStart,
        servicePeriod.periodEnd
      );

      const savedRevision =
        validateAttendancePolicyRevision(
          snapshot.attendancePolicyRevision
        );

      const stablePolicy =
        await loadStablePayrollAttendancePolicy(
          db,
          salonId,
          row.employee_id,
          servicePeriod.periodStart,
          servicePeriod.periodEnd
        );

      if (savedRevision !== stablePolicy.revision) {
        throw new AppError(
          409,
          'core_payroll:attendance_policy_revision_mismatch'
        );
      }

      const currentPolicy = stablePolicy.snapshot;

      if (
        !payrollAttendancePolicySnapshotsMatch(
          savedPolicy,
          currentPolicy
        )
      ) {
        throw new AppError(
          409,
          'core_payroll:attendance_policy_mismatch'
        );
      }

      if (!currentPolicy.exemptionReasonComplete) {
        throw new AppError(
          409,
          'core_payroll:payroll_attendance_exemption_reason_required'
        );
      }

      canonicalMode = currentPolicy.mode;

      canonicalExemptionReason =
        currentPolicy.exemptionReasons.join(' / ') ||
        null;

      if (
        snapshot.attendancePolicyCoverage !==
          currentPolicy.coverage ||
        snapshot.attendanceExemptDayCount !==
          currentPolicy.exemptDayCount ||
        snapshot.attendanceRequiredDayCount !==
          currentPolicy.requiredDayCount
      ) {
        throw new AppError(
          409,
          'core_payroll:attendance_policy_mismatch'
        );
      }
    } else if (
      employment.attendance_policy_authority ===
        'effective_dated'
    ) {
      // A draft calculated by the old engine cannot be
      // approved after effective-dated policy adoption.
      throw new AppError(
        409,
        'core_payroll:attendance_policy_snapshot_required'
      );
    }

    if (canonicalMode !== snapshotMode) {
      throw new AppError(
        409,
        'core_payroll:attendance_policy_mismatch'
      );
    }

    const canonicalInsuranceCategory = cleanText(
      employment?.social_insurance_category
    ).toLowerCase();
    const canonicalInsuranceEffectiveFrom = cleanText(
      employment?.social_insurance_effective_from
    );
    const payrollPolicyDate = /^\d{4}-\d{2}$/.test(cleanText(row.payroll_month))
      ? `${cleanText(row.payroll_month)}-28`
      : '';

    if (!canonicalInsuranceCategory) {
      throw new AppError(
        409,
        'core_payroll:gosi_classification_required'
      );
    }
    if (canonicalInsuranceCategory === 'gcc') {
      throw new AppError(
        409,
        'core_payroll:gosi_gcc_extension_policy_required'
      );
    }
    if (!canonicalInsuranceEffectiveFrom) {
      throw new AppError(
        409,
        'core_payroll:gosi_effective_date_required'
      );
    }
    if (
      payrollPolicyDate &&
      canonicalInsuranceEffectiveFrom > payrollPolicyDate
    ) {
      throw new AppError(
        409,
        'core_payroll:gosi_not_effective_for_payroll_period'
      );
    }

    const gosiSnapshot = parseJsonObject(row?.gosi_snapshot_json);
    if (!cleanText(gosiSnapshot.policyVersion)) {
      throw new AppError(409, 'core_payroll:gosi_snapshot_required');
    }
    if (
      cleanText(gosiSnapshot.insuranceCategory).toLowerCase() !==
      canonicalInsuranceCategory
    ) {
      throw new AppError(409, 'core_payroll:gosi_policy_mismatch');
    }
    const snapshotEmployee =
      gosiSnapshot.employee &&
      typeof gosiSnapshot.employee === 'object' &&
      !Array.isArray(gosiSnapshot.employee)
        ? gosiSnapshot.employee
        : {};
    const snapshotEmployer =
      gosiSnapshot.employer &&
      typeof gosiSnapshot.employer === 'object' &&
      !Array.isArray(gosiSnapshot.employer)
        ? gosiSnapshot.employer
        : {};
    if (
      intMoney(row.insurance_deduction_halalas) !==
      intMoney(snapshotEmployee.deductionHalalas)
    ) {
      throw new AppError(409, 'core_payroll:gosi_employee_deduction_mismatch');
    }
    if (
      intMoney(row.employer_gosi_contribution_halalas) !==
      intMoney(snapshotEmployer.contributionHalalas)
    ) {
      throw new AppError(409, 'core_payroll:gosi_employer_contribution_mismatch');
    }

    effectiveMode = canonicalMode;
    if (canonicalMode === 'exempt') {
      snapshot.attendancePayrollExemptionReason =
        canonicalExemptionReason;
      snapshot.attendanceLinkStatus = 'exempt';
      snapshot.attendanceDeductionEligible = false;
    }
  }

  assertPayrollSetupComplete(row, effectiveMode);
  assertCanonicalSalaryAdvanceCap(row);

  const attendanceReadiness =
    payrollAttendanceReadiness(snapshot);

  if (!attendanceReadiness.ready) {
    throw new AppError(
      409,
      `core_payroll:${attendanceReadiness.code}`
    );
  }
}

export async function listPayrollPeriods(db, salonId) {
  return dbAll(db, 'SELECT * FROM payroll_periods WHERE salon_id = ? ORDER BY payroll_month DESC LIMIT 120', [salonId]);
}

export async function upsertPayrollPeriod(db, salonId, data, actor = {}) {
  const payrollMonth = cleanText(data.payrollMonth || data.payroll_month);
  if (!/^\d{4}-\d{2}$/.test(payrollMonth)) {
    const error = new Error('invalid_payroll_month');
    error.code = 'core_payroll:invalid_month';
    throw error;
  }
  const now = nowIso();
  const monthStart = validDate(data.monthStart || data.month_start || `${payrollMonth}-01`, 'monthStart');
  const monthEnd = validDate(data.monthEnd || data.month_end, 'monthEnd');
  const existing = await dbFirst(db, 'SELECT * FROM payroll_periods WHERE salon_id = ? AND payroll_month = ? LIMIT 1', [salonId, payrollMonth]);
  const row = {
    id: existing?.id || requiredId(data.id || generatedId('payroll_period')),
    salon_id: salonId,
    payroll_month: payrollMonth,
    month_start: monthStart,
    month_end: monthEnd,
    status: cleanText(data.status || existing?.status || 'open'),
    created_by_uid: existing?.created_by_uid || optionalText(actor.uid) || null,
    closed_by_uid: data.closedByUid === undefined ? existing?.closed_by_uid || null : optionalText(data.closedByUid) || null,
    closed_at: data.closedAt === undefined ? existing?.closed_at || null : optionalText(data.closedAt) || null,
    created_at: existing?.created_at || now,
    updated_at: now,
  };
  await dbRun(db, `INSERT INTO payroll_periods
    (id, salon_id, payroll_month, month_start, month_end, status, created_by_uid, closed_by_uid, closed_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(salon_id, payroll_month) DO UPDATE SET
      month_start = excluded.month_start, month_end = excluded.month_end, status = excluded.status,
      closed_by_uid = excluded.closed_by_uid, closed_at = excluded.closed_at, updated_at = excluded.updated_at`, Object.values(row));
  return dbFirst(db, 'SELECT * FROM payroll_periods WHERE salon_id = ? AND payroll_month = ? LIMIT 1', [salonId, payrollMonth]);
}

// Current, active partial deferrals only. Never derive a deferral from the
// difference between a displayed subtotal and the persisted payroll total.
export async function withPayrollDeferralEvidence(db, salonId, result) {
  const rows = Array.isArray(result) ? result : [result];
  if (!rows.length || rows.some(row => !row?.employee_id || !row.payroll_month || row.salon_id !== salonId)) return result;
  const key = (employee, month) => JSON.stringify([employee, month]);
  const grouped = new Map();
  try {
    const params = [salonId];
    let scope = "";
    if (rows.every(row => row.payroll_month === rows[0].payroll_month)) {
      scope += " AND source_payroll_month = ?";
      params.push(rows[0].payroll_month);
    }
    if (rows.length === 1) {
      scope += " AND employee_id = ?";
      params.push(rows[0].employee_id);
    }
    const amounts = await dbAll(db,
      `SELECT employee_id, source_payroll_month, target_payroll_month, SUM(amount_halalas) AS amount
         FROM payroll_deduction_deferrals
        WHERE salon_id = ? AND status = 'active'${scope}
        GROUP BY employee_id, source_payroll_month, target_payroll_month
        ORDER BY target_payroll_month`, params);
    for (const row of amounts) {
      const id = key(row.employee_id, row.source_payroll_month);
      const items = grouped.get(id) || [];
      items.push({targetPayrollMonth: row.target_payroll_month, amountHalalas: row.amount});
      grouped.set(id, items);
    }
  } catch {
    // The response may follow an already committed payment. Unknown evidence
    // must not be reported as zero or turn a successful write into a retry.
    console.warn("payroll_deferral_evidence_unavailable");
    return result;
  }
  const projected = rows.map(row => ({
    ...row, active_deferrals: grouped.get(key(row.employee_id, row.payroll_month)) || [],
  }));
  return Array.isArray(result) ? projected : projected[0];
}

export async function listPayrollEntries(db, salonId, query = {}) {
  let rows = await dbAll(db, 'SELECT * FROM payroll_entries WHERE salon_id = ? ORDER BY payroll_month DESC, employee_id LIMIT 2000', [salonId]);
  const employmentRows = await dbAll(db, 'SELECT * FROM employee_employment WHERE salon_id = ?', [salonId]);
  const excluded = new Set(employmentRows.filter(row => row.payroll_eligible === 0).map(row => normalizeId(row.employee_id)));
  rows = rows.filter(row => lockedStatus(row.status) || !excluded.has(normalizeId(row.employee_id)));
  const employeeId = normalizeId(query.employeeId || query.employee_id);
  const payrollMonth = cleanText(query.payrollMonth || query.payroll_month);
  const status = cleanText(query.status);
  if (employeeId) rows = rows.filter((row) => normalizeId(row.employee_id) === employeeId);
  if (payrollMonth) rows = rows.filter((row) => row.payroll_month === payrollMonth);
  if (status) rows = rows.filter((row) => cleanText(row.status || 'draft') === status);
  return rows.map((row) => ({ ...row, employee_id: normalizeId(row.employee_id) }));
}

export async function getPayrollEntry(db, salonId, id) {
  const entryId = requiredId(id, 'payrollEntryId');
  const row = await dbFirst(db, 'SELECT * FROM payroll_entries WHERE salon_id = ? AND id = ? LIMIT 1', [salonId, entryId]);
  if (!row) throw new AppError(404, 'core_payroll:not_found');
  return row;
}

export async function listPayrollAdvanceDeductions(db, salonId, query = {}) {
  const employeeId = normalizeId(query.employeeId || query.employee_id);
  const payrollMonth = cleanText(query.payrollMonth || query.payroll_month);
  const rows = await dbAll(
    db,
    `SELECT sa.employee_id, sai.payroll_month,
            COALESCE(SUM(sai.amount_halalas), 0) AS amount_halalas
       FROM salary_advance_installments sai
       JOIN salary_advances sa
         ON sa.salon_id = sai.salon_id
        AND sa.id = sai.advance_id
      WHERE sai.salon_id = ?
        AND sai.status IN ('scheduled', 'deducted')
      GROUP BY sa.employee_id, sai.payroll_month
      ORDER BY sai.payroll_month, sa.employee_id`,
    [salonId]
  );

  const grouped = new Map();
  for (const row of rows) {
    const canonicalEmployeeId = normalizeId(row.employee_id);
    const canonicalPayrollMonth = cleanText(row.payroll_month);
    if (!canonicalEmployeeId || !canonicalPayrollMonth) continue;
    const key = `${canonicalEmployeeId}|${canonicalPayrollMonth}`;
    const current = grouped.get(key) || {
      employee_id: canonicalEmployeeId,
      payroll_month: canonicalPayrollMonth,
      amount_halalas: 0,
    };
    current.amount_halalas += Math.max(0, Number(row.amount_halalas || 0) || 0);
    grouped.set(key, current);
  }

  return Array.from(grouped.values()).filter((row) =>
    (!employeeId || row.employee_id === employeeId) &&
    (!payrollMonth || row.payroll_month === payrollMonth)
  );
}


function carryoverSchemaUnavailable(error) {
  const message = cleanText(error?.message).toLowerCase();
  return message.includes('no such table') || message.includes('unhandled fake d1');
}

function validPayrollMonthKey(value, field = 'payrollMonth') {
  const payrollMonth = cleanText(value);
  if (!/^\d{4}-\d{2}$/.test(payrollMonth)) {
    throw new AppError(400, `core_payroll:invalid_${field}`);
  }
  return payrollMonth;
}

const LOCKED_PAYROLL_PERIOD_STATUSES = new Set([
  'closed',
  'approved',
  'paid',
  'locked',
  'posted',
  'posted_to_payroll',
]);

function payrollMonthAfter(value) {
  const payrollMonth = validPayrollMonthKey(value);
  const year = Number(payrollMonth.slice(0, 4));
  const month = Number(payrollMonth.slice(5, 7));
  const next = new Date(Date.UTC(year, month, 1, 12));
  return `${next.getUTCFullYear()}-${payrollPad(next.getUTCMonth() + 1)}`;
}

function payrollMonthsForDateRange(startDateValue, endDateValue) {
  const startDate = validDate(startDateValue, 'startDate');
  const endDate = validDate(endDateValue, 'endDate');
  if (endDate < startDate) throw new AppError(400, 'core_payroll:invalid_correction_range');

  const endMonth = endDate.slice(0, 7);
  const months = [];
  let cursor = startDate.slice(0, 7);
  for (let guard = 0; guard < 240; guard += 1) {
    months.push(cursor);
    if (cursor === endMonth) return months;
    cursor = payrollMonthAfter(cursor);
  }
  throw new AppError(409, 'core_payroll:correction_range_too_large');
}

async function firstEligibleCarryoverTargetMonth(
  db,
  salonId,
  employeeId,
  sourcePayrollMonth
) {
  let candidate = payrollMonthAfter(sourcePayrollMonth);
  const [entries, periods] = await Promise.all([
    dbAll(
      db,
      `SELECT payroll_month, status
         FROM payroll_entries
        WHERE salon_id = ?
          AND employee_id = ?
          AND payroll_month > ?
        ORDER BY payroll_month
        LIMIT 240`,
      [salonId, employeeId, sourcePayrollMonth]
    ),
    dbAll(
      db,
      `SELECT payroll_month, status
         FROM payroll_periods
        WHERE salon_id = ?
          AND payroll_month > ?
        ORDER BY payroll_month
        LIMIT 240`,
      [salonId, sourcePayrollMonth]
    ),
  ]);
  const entriesByMonth = new Map(
    entries.map((row) => [cleanText(row.payroll_month), cleanText(row.status).toLowerCase()])
  );
  const periodsByMonth = new Map(
    periods.map((row) => [cleanText(row.payroll_month), cleanText(row.status).toLowerCase()])
  );

  for (let guard = 0; guard < 240; guard += 1) {
    const entryLocked = lockedStatus(entriesByMonth.get(candidate));
    const periodLocked = LOCKED_PAYROLL_PERIOD_STATUSES.has(
      periodsByMonth.get(candidate) || 'open'
    );
    if (!entryLocked && !periodLocked) return candidate;
    candidate = payrollMonthAfter(candidate);
  }

  throw new AppError(409, 'core_payroll:no_eligible_carryover_target');
}

function carryoverSignedAmount(row) {
  const amount = Math.max(0, Number(row?.amount_halalas || 0));
  return cleanText(row?.direction) === 'addition' ? amount : -amount;
}

function historicalSettlementSignedAmount(row) {
  const amount = Math.max(0, Number(row?.amount_halalas || 0));
  return cleanText(row?.direction) === 'addition' ? amount : -amount;
}

async function recordedHistoricalSettlements(db, salonId, sourceSnapshotId) {
  try {
    return await dbAll(
      db,
      `SELECT *
         FROM payroll_historical_settlements
        WHERE salon_id = ?
          AND source_snapshot_id = ?
          AND status = 'recorded'
        ORDER BY created_at, id`,
      [salonId, sourceSnapshotId]
    );
  } catch (error) {
    if (carryoverSchemaUnavailable(error)) return [];
    throw error;
  }
}

export async function listPayrollHistoricalSettlements(db, salonId, query = {}) {
  const employeeId = cleanText(query.employeeId || query.employee_id);
  const sourcePayrollMonth = cleanText(
    query.sourcePayrollMonth || query.source_payroll_month
  );
  const sourcePayrollEntryId = cleanText(
    query.sourcePayrollEntryId || query.source_payroll_entry_id
  );
  const status = cleanText(query.status);

  const predicates = ['salon_id = ?'];
  const params = [salonId];

  if (employeeId) {
    predicates.push('employee_id = ?');
    params.push(employeeId);
  }
  if (sourcePayrollMonth) {
    predicates.push('source_payroll_month = ?');
    params.push(sourcePayrollMonth);
  }
  if (sourcePayrollEntryId) {
    predicates.push('source_payroll_entry_id = ?');
    params.push(sourcePayrollEntryId);
  }
  if (status) {
    predicates.push('status = ?');
    params.push(status);
  }

  return dbAll(
    db,
    `SELECT *
       FROM payroll_historical_settlements
      WHERE ${predicates.join('\n        AND ')}
      ORDER BY source_payroll_month DESC, settlement_date DESC, created_at DESC`,
    params
  );
}

async function latestPayrollApprovalSnapshot(db, salonId, payrollEntryId) {
  try {
    return await dbFirst(
      db,
      `SELECT *
         FROM payroll_approval_snapshots
        WHERE salon_id = ?
          AND payroll_entry_id = ?
        ORDER BY approval_version DESC
        LIMIT 1`,
      [salonId, payrollEntryId]
    );
  } catch (error) {
    if (carryoverSchemaUnavailable(error)) return null;
    throw error;
  }
}

async function getPayrollApprovalSnapshot(db, salonId, snapshotId) {
  try {
    return await dbFirst(
      db,
      `SELECT *
         FROM payroll_approval_snapshots
        WHERE salon_id = ?
          AND id = ?
        LIMIT 1`,
      [salonId, snapshotId]
    );
  } catch (error) {
    if (carryoverSchemaUnavailable(error)) return null;
    throw error;
  }
}

function payrollApprovalDateKey(value) {
  const text = cleanText(value);
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(text);
  return match ? match[1] : text;
}

async function nextApprovalSnapshotVersion(db, salonId, payrollEntryId) {
  const row = await dbFirst(
    db,
    `SELECT COALESCE(MAX(approval_version), 0) AS version
       FROM payroll_approval_snapshots
      WHERE salon_id = ?
        AND payroll_entry_id = ?`,
    [salonId, payrollEntryId]
  );
  return Math.max(0, Number(row?.version || 0)) + 1;
}

async function buildApprovalSnapshotStatement(
  db,
  salonId,
  entry,
  actor = {},
  approvedAt = nowIso(),
  snapshotOptions = {}
) {
  const approvalVersion = await nextApprovalSnapshotVersion(
    db,
    salonId,
    entry.id
  );
  const snapshotId = generatedId('payroll_approval_snapshot');
  const approvedNetHalalas = Object.prototype.hasOwnProperty.call(
    snapshotOptions,
    'approvedNetHalalas'
  )
    ? Math.max(
        0,
        Number(snapshotOptions.approvedNetHalalas || 0)
      )
    : Math.max(
        0,
        Number(
          entry.net_salary_halalas ??
          entry.final_salary_halalas ??
          0
        )
      );
  const baseSalaryHalalas = Math.max(
    0,
    Number(entry.base_salary_halalas || 0)
  );
  const grossSalaryHalalas = Math.max(
    0,
    Number(entry.gross_salary_halalas || 0)
  );
  const totalAdditionsHalalas = Math.max(
    0,
    grossSalaryHalalas - baseSalaryHalalas
  );
  const totalDeductionsHalalas = Math.max(
    0,
    Number(entry.total_deductions_halalas || 0)
  );
  const transitionGuard =
    snapshotOptions.transitionGuard &&
    typeof snapshotOptions.transitionGuard === 'object'
      ? snapshotOptions.transitionGuard
      : null;

  const valueSql = transitionGuard
    ? `SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE EXISTS (
         SELECT 1
           FROM payroll_entries pe
          WHERE pe.salon_id = ?
            AND pe.id = ?
            AND pe.status = ?
            AND pe.audit_log_json = ?
            AND pe.updated_at = ?
       )`
    : 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';

  return {
    id: snapshotId,
    sql: `INSERT INTO payroll_approval_snapshots
      (id, salon_id, payroll_entry_id, employee_id, payroll_month, approval_version,
       approved_at, approved_by_uid, approved_net_halalas, base_salary_halalas,
       total_additions_halalas, total_deductions_halalas, attendance_summary_json,
       gosi_snapshot_json, employer_gosi_contribution_halalas,
       entry_snapshot_json, created_at)
      ${valueSql}`,
    params: [
      snapshotId,
      salonId,
      entry.id,
      entry.employee_id,
      entry.payroll_month,
      approvalVersion,
      approvedAt,
      optionalText(actor.uid) || null,
      approvedNetHalalas,
      baseSalaryHalalas,
      totalAdditionsHalalas,
      totalDeductionsHalalas,
      entry.attendance_summary_json || null,
      entry.gosi_snapshot_json || null,
      Math.max(
        0,
        Number(entry.employer_gosi_contribution_halalas || 0)
      ),
      JSON.stringify(snapshotOptions.entrySnapshot || entry),
      optionalText(snapshotOptions.createdAt) || approvedAt,
      ...(transitionGuard
        ? [
            salonId,
            entry.id,
            cleanText(transitionGuard.status),
            cleanText(transitionGuard.auditLogJson),
            cleanText(transitionGuard.updatedAt),
          ]
        : []),
    ],
  };
}

async function ensureApprovalSnapshotExists(db, salonId, entry, actor = {}) {
  const existingSnapshot = await latestPayrollApprovalSnapshot(db, salonId, entry.id);
  if (existingSnapshot) return existingSnapshot;
  const approvedAt = optionalText(entry.approved_at) || nowIso();
  const statement = await buildApprovalSnapshotStatement(db, salonId, entry, actor, approvedAt);
  await dbRun(
    db,
    statement.sql.replace(
      'INSERT INTO payroll_approval_snapshots',
      'INSERT OR IGNORE INTO payroll_approval_snapshots'
    ),
    statement.params
  );
  return latestPayrollApprovalSnapshot(db, salonId, entry.id);
}

export async function listPayrollCarryoverAdjustments(db, salonId, query = {}) {
  const employeeId = cleanText(query.employeeId || query.employee_id);
  const targetPayrollMonth = cleanText(
    query.targetPayrollMonth || query.target_payroll_month
  );
  const sourcePayrollMonth = cleanText(
    query.sourcePayrollMonth || query.source_payroll_month
  );
  const status = cleanText(query.status);

  // Scope reads in D1 before rows are materialized. The common payroll runtime
  // path follows idx_payroll_carryover_target:
  // (salon_id, target_payroll_month, employee_id, status).
  const predicates = ['salon_id = ?'];
  const params = [salonId];

  if (targetPayrollMonth) {
    predicates.push('target_payroll_month = ?');
    params.push(targetPayrollMonth);
  }

  if (employeeId) {
    predicates.push('employee_id = ?');
    params.push(employeeId);
  }

  if (status === 'active') {
    predicates.push('status IN (?, ?)');
    params.push('pending', 'applied');
  } else if (status) {
    predicates.push('status = ?');
    params.push(status);
  }

  if (sourcePayrollMonth) {
    predicates.push('source_payroll_month = ?');
    params.push(sourcePayrollMonth);
  }

  try {
    return await dbAll(
      db,
      `SELECT *
         FROM payroll_carryover_adjustments
        WHERE ${predicates.join('\n          AND ')}
        ORDER BY target_payroll_month DESC, employee_id, created_at`,
      params
    );
  } catch (error) {
    if (carryoverSchemaUnavailable(error)) return [];
    throw error;
  }
}

async function canonicalRecalculatedNetForLockedEntry(db, salonId, sourceEntry, options = {}) {
  const sourceAttendance = parseJsonObject(sourceEntry.attendance_summary_json);
  const approvalSnapshot = await latestPayrollApprovalSnapshot(db,salonId,sourceEntry.id);
  const approvedAttendance = parseJsonObject(approvalSnapshot?.attendance_summary_json);
  if (!approvalSnapshot || approvedAttendance.attendanceCalculationVersion !== "interval_minutes_v1" || sourceAttendance.attendanceCalculationVersion !== approvedAttendance.attendanceCalculationVersion) {
    throw new AppError(409,"core_payroll:historical_calculation_version_review_required");
  }
  const employment = await canonicalEmployment(
    db,
    salonId,
    sourceEntry.employee_id,
    { allowInactive: true }
  );
  const employmentForPeriod = {
    ...employment,
    attendance_payroll_mode:
      cleanText(sourceAttendance.attendancePayrollMode ?? sourceAttendance.attendance_payroll_mode).toLowerCase() === 'exempt'
        ? 'exempt'
        : 'required',
    attendance_payroll_exemption_reason:
      optionalText(sourceAttendance.attendancePayrollExemptionReason ?? sourceAttendance.attendance_payroll_exemption_reason) ||
      optionalText(employment.attendance_payroll_exemption_reason) || null,
  };
  const attendance = await buildCanonicalAttendanceSummary(
    db,
    salonId,
    sourceEntry.employee_id,
    sourceEntry.payroll_month,
    employmentForPeriod,
    options,
    // This bypass is internal-only and scoped to immutable locked payroll.
    // It preserves shifts effective before a former employee's end date while
    // every normal scheduling/payroll path still requires active employment.
    {
      allowInactiveHistoricalPayroll: true,
      attendancePolicySnapshot:
        sourceAttendance.attendancePolicySnapshot || null,
    }
  );
  const summary = attendance.summary;
  if (!Array.isArray(summary.financialEvidenceConflicts) || summary.financialEvidenceConflicts.length > 0) {
    throw new AppError(409, "core_payroll:payroll_financial_evidence_conflict");
  }
  const dailyRateHalalas = intMoney(sourceEntry.daily_rate_halalas);
  const hourlyRateHalalas = intMoney(sourceEntry.hourly_rate_halalas);
  const {
    statutorySickPayReductionHalalas,
    absenceDeductionHalalas,
    rawMissingHoursDeductionHalalas,
  } = calculatePayrollAttendanceDeductions(summary, {
    dailyRateHalalas,
    hourlyRateHalalas,
    absenceEligible: true,
    hourlyEligible: true,
    roundMoney: payrollRoundMoney,
  });
  summary.statutorySickPayReductionHalalas = statutorySickPayReductionHalalas;

  // Attendance already deferred through the canonical obligation path belongs
  // to the target payroll, so it must not also become a source-period carryover.
  const attendanceDeductionDeferral =
    await getCanonicalAttendanceDeductionDeferral(
      db,
      salonId,
      {
        employeeId: sourceEntry.employee_id,
        originalPayrollMonth: sourceEntry.payroll_month,
        canonicalAmountHalalas:
          rawMissingHoursDeductionHalalas,
      }
    );

  const missingHoursDeductionHalalas =
    attendanceDeductionDeferral
      ? 0
      : rawMissingHoursDeductionHalalas;
  // Approved/paid payroll is an immutable overtime financial snapshot.
  // Raw attendance extra time is never allowed to create or recalculate money
  // during carryover reconciliation. Any overtime correction requires an
  // explicit reopen/reversal workflow with reconciled evidence.
  const overtimeValueHalalas = intMoney(
    sourceEntry.overtime_value_halalas
  );
  const grossSalaryHalalas =
    intMoney(sourceEntry.base_salary_halalas) +
    intMoney(sourceEntry.allowances_halalas) +
    intMoney(sourceEntry.manual_additions_halalas) +
    overtimeValueHalalas;
  const insuranceDeductionHalalas =
    intMoney(sourceEntry.insurance_deduction_halalas);

  const deferrableDeductionsHalalas =
    (absenceDeductionHalalas - statutorySickPayReductionHalalas) +
    missingHoursDeductionHalalas +
    intMoney(sourceEntry.manual_deductions_halalas) +
    intMoney(sourceEntry.advances_halalas) +
    intMoney(sourceEntry.other_deductions_halalas);

  // A partial deduction deferral already has a canonical obligation in the
  // target month. Remove it from the locked source recalculation so the same
  // amount cannot be recreated as a historical carryover.
  // Statutory insurance/GOSI remains outside the deferrable pool.
  const partialDeductionDeferralHalalas =
    await getActivePayrollDeductionDeferralTotal(
      db,
      salonId,
      {
        employeeId: sourceEntry.employee_id,
        sourcePayrollMonth: sourceEntry.payroll_month,
      }
    );

  if (
    partialDeductionDeferralHalalas >
    deferrableDeductionsHalalas
  ) {
    throw new AppError(
      409,
      'core_payroll:partial_deduction_deferral_exceeds_available_deductions'
    );
  }

  const totalDeductionsHalalas =
    insuranceDeductionHalalas +
    statutorySickPayReductionHalalas +
    deferrableDeductionsHalalas -
    partialDeductionDeferralHalalas;
  return {
    netSalaryHalalas: Math.max(0, grossSalaryHalalas - totalDeductionsHalalas),
    attendanceSummary: summary,
    absenceDeductionHalalas,
    missingHoursDeductionHalalas,
    overtimeValueHalalas,
  };
}

async function reconcilePayrollCarryover(db, salonId, data, actor = {}, options = {}) {
  const retryDepth = Math.max(0, Number(options.carryoverRetryDepth || 0));
  const sourcePayrollEntryId = requiredId(
    data.sourcePayrollEntryId || data.source_payroll_entry_id,
    'sourcePayrollEntryId'
  );
  const sourceEntry = await getPayrollEntry(db, salonId, sourcePayrollEntryId);
  if (!['approved', 'paid'].includes(cleanText(sourceEntry.status))) {
    throw new AppError(409, 'core_payroll:carryover_source_not_approved');
  }
  // The target is always selected from Core payroll state. Any caller-supplied
  // month is deliberately ignored so browser code cannot route money.
  const targetPayrollMonth = await firstEligibleCarryoverTargetMonth(
    db,
    salonId,
    sourceEntry.employee_id,
    sourceEntry.payroll_month
  );
  const canonicalRecalculation = await canonicalRecalculatedNetForLockedEntry(
    db,
    salonId,
    sourceEntry,
    options
  );
  const recalculatedNetHalalas = canonicalRecalculation.netSalaryHalalas;
  const snapshot = await latestPayrollApprovalSnapshot(db, salonId, sourceEntry.id);
  if (!snapshot) throw new AppError(409, 'core_payroll:approval_snapshot_missing');

  const desired = payrollCarryoverDelta(
    snapshot.approved_net_halalas,
    recalculatedNetHalalas
  );
  const rows = await dbAll(
    db,
    `SELECT *
       FROM payroll_carryover_adjustments
      WHERE salon_id = ?
        AND source_snapshot_id = ?
        AND status <> 'void'
      ORDER BY created_at`,
    [salonId, snapshot.id]
  );
  const appliedSigned = rows
    .filter((row) => cleanText(row.status) === 'applied')
    .reduce((total, row) => total + carryoverSignedAmount(row), 0);
  const historicalSettlementRows =
    await recordedHistoricalSettlements(db, salonId, snapshot.id);
  const persistedHistoricalSettledSigned =
    historicalSettlementRows.reduce(
      (total, row) => total + historicalSettlementSignedAmount(row),
      0
    );
  const virtualSettlementSigned = Number(
    options.virtualSettlementSignedHalalas || 0
  );
  const historicalSettledSigned =
    persistedHistoricalSettledSigned + virtualSettlementSigned;
  const carryoverDesiredSigned =
    desired.signedDeltaHalalas - historicalSettledSigned;
  const pendingRows = rows.filter((row) => cleanText(row.status) === 'pending');
  const pending = pendingRows.find(
    (row) => cleanText(row.status) === 'pending' && cleanText(row.target_payroll_month) === targetPayrollMonth
  );
  const residualSigned = carryoverDesiredSigned - appliedSigned;
  const now = nowIso();
  const sourceDate = optionalText(data.sourceDate || data.source_date) || null;
  const reason = optionalText(data.reason) ||
    `تسوية فرق مسيرة ${sourceEntry.payroll_month} بعد إعادة الاحتساب النهائي للحضور والإجازات والخصومات.`;

  // Carryover state changes are one D1 transaction. A reconciliation must
  // never void an old pending adjustment without also writing the replacement
  // residual (or completing the zero-residual cleanup) in the same batch.
  const reconciliationGuardId = generatedId("payroll_carryover_reconciliation_guard");
  const carryoverStatements = [{
    sql: `INSERT INTO payroll_approval_transaction_guards
      (id,salon_id,payroll_entry_id,transition_matches)
      SELECT ?,?,?,CASE WHEN EXISTS (
        SELECT 1 FROM payroll_entries p
         WHERE p.salon_id=? AND p.id=? AND p.employee_id=?
           AND p.payroll_month=? AND p.status IN ('approved','paid')
           AND p.updated_at IS ? AND p.approved_at IS ?
           AND p.approved_by_uid IS ?
      ) AND EXISTS (
        SELECT 1 FROM payroll_approval_snapshots s
         WHERE s.salon_id=? AND s.payroll_entry_id=? AND s.id=?
           AND NOT EXISTS (
             SELECT 1 FROM payroll_approval_snapshots newer
              WHERE newer.salon_id=s.salon_id
                AND newer.payroll_entry_id=s.payroll_entry_id
                AND newer.approval_version>s.approval_version
           )
      ) AND (
        SELECT COALESCE(SUM(CASE direction WHEN 'addition' THEN amount_halalas ELSE -amount_halalas END),0)
          FROM payroll_historical_settlements
         WHERE salon_id=? AND source_snapshot_id=? AND status='recorded'
      )=? AND (
        SELECT COUNT(*) FROM payroll_historical_settlements
         WHERE salon_id=? AND source_snapshot_id=? AND status='recorded'
      )=? AND (
        SELECT COALESCE(SUM(CASE direction WHEN 'addition' THEN amount_halalas ELSE -amount_halalas END),0)
          FROM payroll_carryover_adjustments
         WHERE salon_id=? AND source_snapshot_id=? AND status='applied'
      )=? AND (
        SELECT COUNT(*) FROM payroll_carryover_adjustments
         WHERE salon_id=? AND source_snapshot_id=? AND status='applied'
      )=? THEN 1 ELSE 0 END`,
    params: [reconciliationGuardId,salonId,sourceEntry.id,
      salonId,sourceEntry.id,sourceEntry.employee_id,sourceEntry.payroll_month,
      sourceEntry.updated_at,sourceEntry.approved_at,sourceEntry.approved_by_uid,
      salonId,sourceEntry.id,snapshot.id,
      salonId,snapshot.id,persistedHistoricalSettledSigned,
      salonId,snapshot.id,historicalSettlementRows.length,
      salonId,snapshot.id,appliedSigned,
      salonId,snapshot.id,rows.filter(row=>row.status==="applied").length],
  }, ...(Array.isArray(options.prependStatements) ? options.prependStatements : [])];
  const commitReconciliation = async () => {
    carryoverStatements.push(buildPayrollApprovalTransactionCleanup(salonId,sourceEntry.id,[reconciliationGuardId]));
    if (Array.isArray(options.settlementCompletionStatements)) {
      carryoverStatements.push(...options.settlementCompletionStatements);
    }
    try {
      await dbBatch(db,carryoverStatements);
    } catch(error) {
      if (classifyPayrollConstraintError(error) === "core_payroll:transaction_guard_conflict") {
        throw new AppError(409,"core_payroll:carryover_concurrent_mutation");
      }
      throw error;
    }
  };

  for (const obsolete of pendingRows) {
    if (residualSigned !== 0 && obsolete.id === pending?.id) continue;
    carryoverStatements.push({
      sql: `UPDATE payroll_carryover_adjustments
          SET status = 'void', amount_halalas = 0,
              recalculated_net_halalas = ?, reason = ?, source_date = ?, updated_at = ?
        WHERE salon_id = ? AND id = ? AND status = 'pending'`,
      params: [
        recalculatedNetHalalas,
        reason,
        sourceDate,
        now,
        salonId,
        obsolete.id,
      ],
    });
  }

  if (residualSigned === 0) {
    if (carryoverStatements.length) {
      await commitReconciliation();
    }
    const activeAfterVoid = await dbAll(
      db,
      `SELECT *
         FROM payroll_carryover_adjustments
        WHERE salon_id = ?
          AND source_snapshot_id = ?
          AND status IN ('pending', 'applied')`,
      [salonId, snapshot.id]
    );
    const activeSigned = activeAfterVoid.reduce(
      (total, row) => total + carryoverSignedAmount(row),
      0
    );
    const pendingStillActive = activeAfterVoid.some(
      (row) => cleanText(row.status) === 'pending'
    );
    if (activeSigned !== carryoverDesiredSigned || pendingStillActive) {
      if (options.settlementExecution) {
        throw new AppError(409, "core_api:reconciliation_required");
      }
      if (retryDepth >= 3) {
        throw new AppError(409, 'core_payroll:carryover_concurrent_mutation');
      }
      const retryOptions = {
        ...options,
        carryoverRetryDepth: retryDepth + 1,
      };
      delete retryOptions.prependStatements;
      delete retryOptions.virtualSettlementSignedHalalas;
      delete retryOptions.settlementCompletionStatements;
      return reconcilePayrollCarryover(
        db,
        salonId,
        data,
        actor,
        retryOptions
      );
    }
    return {
      sourcePayrollEntryId,
      sourcePayrollMonth: sourceEntry.payroll_month,
      targetPayrollMonth,
      employeeId: sourceEntry.employee_id,
      approvedNetHalalas: desired.approvedNetHalalas,
      recalculatedNetHalalas: desired.recalculatedNetHalalas,
      desiredSignedDeltaHalalas: desired.signedDeltaHalalas,
      appliedSignedHalalas: appliedSigned,
      historicalSettledSignedHalalas: historicalSettledSigned,
      residualSignedHalalas: 0,
      adjustment: null,
    };
  }

  const direction = residualSigned > 0 ? 'addition' : 'deduction';
  const amountHalalas = Math.abs(residualSigned);
  const adjustmentId = pending?.id || generatedId('payroll_carryover');

  if (pending) {
    carryoverStatements.push({
      sql: `UPDATE payroll_carryover_adjustments
          SET direction = ?, amount_halalas = ?, approved_net_halalas = ?,
              recalculated_net_halalas = ?, reason = ?, source_date = ?, updated_at = ?
        WHERE salon_id = ? AND id = ? AND status = 'pending'
          AND (direction IS NOT ? OR amount_halalas IS NOT ?
            OR approved_net_halalas IS NOT ? OR recalculated_net_halalas IS NOT ?
            OR reason IS NOT ? OR source_date IS NOT ?)`,
      params: [
        direction,
        amountHalalas,
        desired.approvedNetHalalas,
        recalculatedNetHalalas,
        reason,
        sourceDate,
        now,
        salonId,
        pending.id,
        direction,
        amountHalalas,
        desired.approvedNetHalalas,
        recalculatedNetHalalas,
        reason,
        sourceDate,
      ],
    });
  } else {
    carryoverStatements.push({
      sql: `INSERT OR IGNORE INTO payroll_carryover_adjustments
        (id, salon_id, employee_id, source_payroll_month, target_payroll_month,
         source_payroll_entry_id, source_snapshot_id, direction, amount_halalas,
         approved_net_halalas, recalculated_net_halalas, reason, source_date,
         status, target_payroll_entry_id, applied_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, ?, ?)`,
      params: [
        adjustmentId,
        salonId,
        sourceEntry.employee_id,
        sourceEntry.payroll_month,
        targetPayrollMonth,
        sourceEntry.id,
        snapshot.id,
        direction,
        amountHalalas,
        desired.approvedNetHalalas,
        recalculatedNetHalalas,
        reason,
        sourceDate,
        now,
        now,
      ],
    });
  }

  await commitReconciliation();

  const adjustment = await dbFirst(
    db,
    `SELECT *
       FROM payroll_carryover_adjustments
      WHERE salon_id = ?
        AND source_snapshot_id = ?
        AND target_payroll_month = ?
        AND status = 'pending'
      LIMIT 1`,
    [salonId, snapshot.id, targetPayrollMonth]
  );
  const targetAfterWrite = await firstEligibleCarryoverTargetMonth(
    db,
    salonId,
    sourceEntry.employee_id,
    sourceEntry.payroll_month
  );
  const adjustmentSigned = adjustment ? carryoverSignedAmount(adjustment) : 0;
  if (
    targetAfterWrite !== targetPayrollMonth ||
    adjustmentSigned !== residualSigned
  ) {
    if (options.settlementExecution) {
      throw new AppError(409, "core_api:reconciliation_required");
    }
    if (retryDepth >= 3) {
      throw new AppError(409, 'core_payroll:carryover_concurrent_mutation');
    }
    const retryOptions = {
        ...options,
        carryoverRetryDepth: retryDepth + 1,
      };
      delete retryOptions.prependStatements;
      delete retryOptions.virtualSettlementSignedHalalas;
      delete retryOptions.settlementCompletionStatements;
      return reconcilePayrollCarryover(
        db,
        salonId,
        data,
        actor,
        retryOptions
      );
  }
  return {
    sourcePayrollEntryId,
    sourcePayrollMonth: sourceEntry.payroll_month,
    targetPayrollMonth,
    employeeId: sourceEntry.employee_id,
    approvedNetHalalas: desired.approvedNetHalalas,
    recalculatedNetHalalas: desired.recalculatedNetHalalas,
    desiredSignedDeltaHalalas: desired.signedDeltaHalalas,
    appliedSignedHalalas: appliedSigned,
    historicalSettledSignedHalalas: historicalSettledSigned,
    residualSignedHalalas: residualSigned,
    adjustment,
  };
}

export async function reconcilePayrollCarryoversBatch(db, salonId, data = {}, actor = {}, options = {}) {
  const items = Array.isArray(data.items) ? data.items : [];
  if (items.length > 200) throw new AppError(400, 'core_payroll:carryover_batch_too_large');
  const results = [];
  for (const item of items) {
    results.push(await reconcilePayrollCarryover(db, salonId, item, actor, options));
  }
  return { results };
}

async function historicalSettlementPosition(
  db,
  salonId,
  sourceEntry,
  actor = {},
  options = {}
) {
  const canonical = await canonicalRecalculatedNetForLockedEntry(
    db,
    salonId,
    sourceEntry,
    options
  );
  const snapshot = await latestPayrollApprovalSnapshot(
    db,
    salonId,
    sourceEntry.id
  );
  if (!snapshot) {
    throw new AppError(409, 'core_payroll:approval_snapshot_missing');
  }

  const desired = payrollCarryoverDelta(
    snapshot.approved_net_halalas,
    canonical.netSalaryHalalas
  );
  const [carryovers, settlements] = await Promise.all([
    dbAll(
      db,
      `SELECT *
         FROM payroll_carryover_adjustments
        WHERE salon_id = ?
          AND source_snapshot_id = ?
          AND status <> 'void'
        ORDER BY created_at`,
      [salonId, snapshot.id]
    ),
    recordedHistoricalSettlements(db, salonId, snapshot.id),
  ]);
  const appliedSignedHalalas = carryovers
    .filter((row) => cleanText(row.status) === 'applied')
    .reduce((total, row) => total + carryoverSignedAmount(row), 0);
  const historicalSettledSignedHalalas = settlements.reduce(
    (total, row) => total + historicalSettlementSignedAmount(row),
    0
  );

  return {
    snapshot,
    desired,
    recalculatedNetHalalas: canonical.netSalaryHalalas,
    appliedSignedHalalas,
    historicalSettledSignedHalalas,
    outstandingSignedHalalas:
      desired.signedDeltaHalalas -
      appliedSignedHalalas -
      historicalSettledSignedHalalas,
  };
}

export async function recordPayrollHistoricalSettlement(
  db,
  salonId,
  data = {},
  actor = {},
  options = {}
) {
  const sourcePayrollEntryId = requiredId(
    data.sourcePayrollEntryId || data.source_payroll_entry_id,
    'sourcePayrollEntryId'
  );
  const sourceEntry = await getPayrollEntry(
    db,
    salonId,
    sourcePayrollEntryId
  );
  if (!['approved', 'paid'].includes(cleanText(sourceEntry.status))) {
    throw new AppError(
      409,
      'core_payroll:historical_settlement_source_not_locked'
    );
  }

  const direction = cleanText(data.direction).toLowerCase();
  if (!['addition', 'deduction'].includes(direction)) {
    throw new AppError(
      400,
      'core_payroll:historical_settlement_direction_invalid'
    );
  }
  const amountHalalas = Number(
    data.amountHalalas ?? data.amount_halalas
  );
  if (!Number.isSafeInteger(amountHalalas) || amountHalalas <= 0) {
    throw new AppError(
      400,
      'core_payroll:historical_settlement_amount_invalid'
    );
  }
  const settlementMethod = cleanText(
    data.settlementMethod || data.settlement_method || 'other'
  ).toLowerCase();
  if (!['cash', 'bank_transfer', 'other'].includes(settlementMethod)) {
    throw new AppError(
      400,
      'core_payroll:historical_settlement_method_invalid'
    );
  }
  const settlementDate = validDate(
    data.settlementDate || data.settlement_date,
    'settlementDate'
  );
  if (settlementDate > payrollRiyadhTodayKey()) {
    throw new AppError(
      400,
      'core_payroll:historical_settlement_date_future'
    );
  }
  const reason = optionalText(data.reason);
  if (!reason) {
    throw new AppError(
      400,
      'core_payroll:historical_settlement_reason_required'
    );
  }
  const operationId =
    optionalText(data.operationId || data.operation_id) ||
    generatedId('payroll_settlement_op');

  const existingOperation = await dbFirst(
    db,
    `SELECT *
       FROM payroll_historical_settlements
      WHERE salon_id = ?
        AND operation_id = ?
      LIMIT 1`,
    [salonId, operationId]
  );
  if (existingOperation) {
    const matches =
      cleanText(existingOperation.source_payroll_entry_id) ===
        sourcePayrollEntryId &&
      cleanText(existingOperation.direction) === direction &&
      Number(existingOperation.amount_halalas) === amountHalalas &&
      cleanText(existingOperation.settlement_method) === settlementMethod &&
      cleanText(existingOperation.settlement_date) === settlementDate &&
      optionalText(existingOperation.reason) === reason &&
      (optionalText(existingOperation.reference) || null) === (optionalText(data.reference) || null) &&
      (optionalText(existingOperation.note) || null) === (optionalText(data.note) || null) &&
      Boolean(optionalText(actor.uid)) &&
      optionalText(existingOperation.recorded_by_uid) === optionalText(actor.uid) &&
      cleanText(existingOperation.status) === "recorded";
    if (!matches) {
      throw new AppError(
        409,
        'core_payroll:historical_settlement_operation_reused'
      );
    }
    const identity = {
      kind: "record", salonId, operationId,
      settlementId: existingOperation.id,
      actorUid: optionalText(actor.uid), sourcePayrollEntryId,
      direction, amountHalalas, settlementMethod, settlementDate, reason,
      reference: optionalText(data.reference) || null,
      note: optionalText(data.note) || null,
    };
    const fingerprint = await payrollSettlementFingerprint(identity);
    const proof = await readPayrollSettlementOperation(db, salonId, operationId);
    if (!matchesPayrollSettlementOperation(proof, { ...identity, fingerprint })) {
      throw new AppError(409, "core_api:reconciliation_required");
    }
    if (options.settlementExecution) { throw new AppError(409, "core_api:reconciliation_required"); }
    return {
      settlement: existingOperation,
      replayed: true,
    };
  }

  const position = await historicalSettlementPosition(
    db,
    salonId,
    sourceEntry,
    actor,
    options
  );
  const outstanding = position.outstandingSignedHalalas;
  if (outstanding === 0) {
    throw new AppError(
      409,
      'core_payroll:no_historical_settlement_outstanding'
    );
  }
  const expectedDirection =
    outstanding > 0 ? 'addition' : 'deduction';
  if (direction !== expectedDirection) {
    throw new AppError(
      409,
      'core_payroll:historical_settlement_direction_mismatch'
    );
  }
  if (amountHalalas > Math.abs(outstanding)) {
    throw new AppError(
      409,
      'core_payroll:historical_settlement_exceeds_outstanding'
    );
  }

  const now = nowIso();
  const settlementId = generatedId('payroll_settlement');
  const signedAmount =
    direction === 'addition' ? amountHalalas : -amountHalalas;
  const insertStatement = {
    sql: `INSERT INTO payroll_historical_settlements (
      id, salon_id, employee_id, source_payroll_month,
      source_payroll_entry_id, source_snapshot_id,
      direction, amount_halalas, settlement_method,
      settlement_date, reference, reason, note, status,
      operation_id, recorded_by_uid, recorded_by_name,
      voided_at, voided_by_uid, void_reason,
      created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'recorded',
      ?, ?, ?, NULL, NULL, NULL, ?, ?
    )`,
    params: [
      settlementId,
      salonId,
      sourceEntry.employee_id,
      sourceEntry.payroll_month,
      sourceEntry.id,
      position.snapshot.id,
      direction,
      amountHalalas,
      settlementMethod,
      settlementDate,
      optionalText(data.reference) || null,
      reason,
      optionalText(data.note) || null,
      operationId,
      optionalText(actor.uid) || null,
      optionalText(actor.name || actor.email) || null,
      now,
      now,
    ],
  };

  const identity = {
    kind: "record", salonId, operationId, settlementId,
    actorUid: optionalText(actor.uid), sourcePayrollEntryId,
    direction, amountHalalas, settlementMethod, settlementDate, reason,
    reference: optionalText(data.reference) || null,
    note: optionalText(data.note) || null,
    createdAt: now,
  };
  const fingerprint = await payrollSettlementFingerprint(identity);
  const operationStatement = buildPayrollSettlementOperationStatement({ ...identity, fingerprint });

  const reconciliation = await reconcilePayrollCarryover(
    db,
    salonId,
    {
      sourcePayrollEntryId: sourceEntry.id,
      sourceDate: settlementDate,
      reason: `Direct historical settlement: ${reason}`,
    },
    actor,
    {
      ...options,
      prependStatements: [insertStatement, operationStatement],
      settlementCompletionStatements: payrollSettlementCompletionStatements(options.settlementExecution, { ...identity, fingerprint }),
      virtualSettlementSignedHalalas: signedAmount,
    }
  );
  const settlement = await dbFirst(
    db,
    `SELECT *
       FROM payroll_historical_settlements
      WHERE salon_id = ? AND id = ?
      LIMIT 1`,
    [salonId, settlementId]
  );

  return {
    settlement,
    reconciliation,
    replayed: false,
  };
}

export async function voidPayrollHistoricalSettlement(
  db,
  salonId,
  id,
  data = {},
  actor = {},
  options = {}
) {
  const settlementId = requiredId(id, 'settlementId');
  const existing = await dbFirst(
    db,
    `SELECT *
       FROM payroll_historical_settlements
      WHERE salon_id = ? AND id = ?
      LIMIT 1`,
    [salonId, settlementId]
  );
  if (!existing) {
    throw new AppError(
      404,
      'core_payroll:historical_settlement_not_found'
    );
  }
  if (cleanText(existing.status) === 'void') {
    const replayActorUid = optionalText(actor.uid);
    const replayReason = optionalText(data.reason);
    if (!replayActorUid || !replayReason ||
        optionalText(existing.voided_by_uid) !== replayActorUid ||
        optionalText(existing.void_reason) !== replayReason) {
      throw new AppError(409, "core_payroll:historical_settlement_operation_reused");
    }
    const proof = await dbFirst(db,
      "SELECT * FROM payroll_historical_settlement_operations WHERE salon_id = ? AND settlement_id = ? AND operation_kind = ?",
      [salonId, settlementId, "void"]);
    if (!proof) throw new AppError(409, "core_api:reconciliation_required");
    const suppliedOperationId = optionalText(data.operationId || data.operation_id);
    if (suppliedOperationId && suppliedOperationId !== proof.operation_id) {
      throw new AppError(409, "core_payroll:historical_settlement_operation_reused");
    }
    const identity = { kind: "void", salonId, operationId: proof.operation_id, settlementId, actorUid: replayActorUid, reason: replayReason };
    const fingerprint = await payrollSettlementFingerprint(identity);
    if (!matchesPayrollSettlementOperation(proof, { ...identity, fingerprint })) {
      throw new AppError(409, "core_api:reconciliation_required");
    }
    if (options.settlementExecution) { throw new AppError(409, "core_api:reconciliation_required"); }
    return { settlement: existing, replayed: true };
  }

  const reason = optionalText(data.reason);
  if (!reason) {
    throw new AppError(
      400,
      'core_payroll:historical_settlement_void_reason_required'
    );
  }
  const sourceEntry = await getPayrollEntry(
    db,
    salonId,
    existing.source_payroll_entry_id
  );
  if (!['approved', 'paid'].includes(cleanText(sourceEntry.status))) {
    throw new AppError(
      409,
      'core_payroll:historical_settlement_source_not_locked'
    );
  }

  const now = nowIso();
  const voidStatement = {
    sql: `UPDATE payroll_historical_settlements
             SET status = 'void',
                 voided_at = ?,
                 voided_by_uid = ?,
                 void_reason = ?,
                 updated_at = ?
           WHERE salon_id = ?
             AND id = ?
             AND status = 'recorded'`,
    params: [
      now,
      optionalText(actor.uid) || null,
      reason,
      now,
      salonId,
      settlementId,
    ],
  };
  const operationId = optionalText(data.operationId || data.operation_id) || generatedId("payroll_settlement_void_op");
  const identity = { kind: "void", salonId, operationId, settlementId, actorUid: optionalText(actor.uid), reason, createdAt: now };
  const fingerprint = await payrollSettlementFingerprint(identity);
  const operationStatement = buildPayrollSettlementOperationStatement({ ...identity, fingerprint });

  const signedAmount = historicalSettlementSignedAmount(existing);
  const reconciliation = await reconcilePayrollCarryover(
    db,
    salonId,
    {
      sourcePayrollEntryId: sourceEntry.id,
      sourceDate: existing.settlement_date,
      reason: `Historical settlement voided: ${reason}`,
    },
    actor,
    {
      ...options,
      prependStatements: [voidStatement, operationStatement],
      settlementCompletionStatements: payrollSettlementCompletionStatements(options.settlementExecution, { ...identity, fingerprint }),
      virtualSettlementSignedHalalas: -signedAmount,
    }
  );
  const settlement = await dbFirst(
    db,
    `SELECT *
       FROM payroll_historical_settlements
      WHERE salon_id = ? AND id = ?
      LIMIT 1`,
    [salonId, settlementId]
  );

  return {
    settlement,
    reconciliation,
    replayed: false,
  };
}

export async function reconcileLockedPayrollImpactForEmployeeDate(
  db,
  salonId,
  data = {},
  actor = {},
  options = {}
) {
  const employeeId = requiredId(
    data.employeeId || data.employee_id,
    'employeeId'
  );
  const date = validDate(
    data.date || data.dateKey || data.date_key,
    'date'
  );
  const payrollMonth = date.slice(0, 7);
  const sourceType =
    optionalText(data.sourceType || data.source_type) ||
    'hr_correction';
  const sourceId =
    optionalText(data.sourceId || data.source_id) || null;

  const lockedEntries = await dbAll(
    db,
    `SELECT *
       FROM payroll_entries
      WHERE salon_id = ?
        AND employee_id = ?
        AND payroll_month = ?
        AND status IN ('approved', 'paid')
      ORDER BY id`,
    [salonId, employeeId, payrollMonth]
  );

  if (!lockedEntries.length) {
    return {
      sourceType,
      sourceId,
      employeeId,
      correctionDate: date,
      affectedPayrollMonth: payrollMonth,
      lockedSourcePayrollMonths: [],
      results: [],
    };
  }

  const reason =
    optionalText(data.reason) ||
    `Canonical ${sourceType} correction for ${date}${
      sourceId ? ` (${sourceId})` : ''
    }.`;

  const reconciled = await reconcilePayrollCarryoversBatch(
    db,
    salonId,
    {
      items: lockedEntries.map((entry) => ({
        sourcePayrollEntryId: entry.id,
        sourceDate: date,
        reason,
      })),
    },
    actor,
    options
  );

  return {
    sourceType,
    sourceId,
    employeeId,
    correctionDate: date,
    affectedPayrollMonth: payrollMonth,
    lockedSourcePayrollMonths:
      lockedEntries.map((entry) => entry.payroll_month),
    results: reconciled.results,
  };
}

export async function reconcileLockedPayrollImpactForAttendanceCorrection(
  db,
  salonId,
  data = {},
  actor = {},
  options = {}
) {
  return reconcileLockedPayrollImpactForEmployeeDate(
    db,
    salonId,
    {
      ...data,
      sourceType: 'attendance_correction',
    },
    actor,
    options
  );
}

export async function reconcileLockedPayrollImpactForHrCorrection(
  db,
  salonId,
  data = {},
  actor = {},
  options = {}
) {
  const leaveId = requiredId(data.leaveId || data.leave_id, 'leaveId');
  const leave = await dbFirst(
    db,
    `SELECT id, employee_id, status, leave_type, affects_payroll, start_date, end_date, decided_at
       FROM employee_leaves
      WHERE salon_id = ?
        AND id = ?
      LIMIT 1`,
    [salonId, leaveId]
  );
  if (!leave) throw new AppError(404, 'core_leave:not_found');

  const affectedPayrollMonths = payrollMonthsForDateRange(
    leave.start_date,
    leave.end_date
  );

  const nonMonetaryTimeEntitlementLeaveTypes = new Set([
    'weekly_rest_substitute_use',
    'overtime_comp_time_use',
  ]);

  // Time-for-time entitlement leave must never create a monetary carryover
  // against an already approved or paid payroll period.
  if (
    nonMonetaryTimeEntitlementLeaveTypes.has(
      cleanText(leave.leave_type).toLowerCase()
    )
  ) {
    return {
      sourceType: 'employee_leave',
      sourceId: leave.id,
      employeeId: leave.employee_id,
      correctionStatus: leave.status,
      effectiveStartDate: leave.start_date,
      effectiveEndDate: leave.end_date,
      recordedAt: leave.decided_at || null,
      affectedPayrollMonths,
      lockedSourcePayrollMonths: [],
      results: [],
      skipped: true,
      skipReason: 'non_monetary_time_entitlement_leave',
    };
  }

  const lockedEntries = await dbAll(
    db,
    `SELECT *
       FROM payroll_entries
      WHERE salon_id = ?
        AND employee_id = ?
        AND payroll_month >= ?
        AND payroll_month <= ?
        AND status IN ('approved', 'paid')
      ORDER BY payroll_month, id`,
    [
      salonId,
      leave.employee_id,
      affectedPayrollMonths[0],
      affectedPayrollMonths[affectedPayrollMonths.length - 1],
    ]
  );
  const reason =
    `Canonical ${cleanText(leave.leave_type) || 'leave'} ${cleanText(leave.status) || 'decision'} ` +
    `for ${leave.start_date} through ${leave.end_date} (${leave.id}).`;
  const reconciled = await reconcilePayrollCarryoversBatch(
    db,
    salonId,
    {
      items: lockedEntries.map((entry) => ({
        sourcePayrollEntryId: entry.id,
        sourceDate:
          cleanText(entry.payroll_month) === leave.start_date.slice(0, 7)
            ? leave.start_date
            : `${entry.payroll_month}-01`,
        reason,
      })),
    },
    actor,
    options
  );

  return {
    sourceType: 'employee_leave',
    sourceId: leave.id,
    employeeId: leave.employee_id,
    correctionStatus: leave.status,
    effectiveStartDate: leave.start_date,
    effectiveEndDate: leave.end_date,
    recordedAt: leave.decided_at || null,
    affectedPayrollMonths,
    lockedSourcePayrollMonths: lockedEntries.map((entry) => entry.payroll_month),
    results: reconciled.results,
  };
}

const PAYROLL_ENTRY_MUTATION_COLUMNS = [
  'id',
  'salon_id',
  'period_id',
  'employee_id',
  'payroll_month',
  'employee_name',
  'job_title',
  'base_salary_halalas',
  'allowances_halalas',
  'work_days',
  'monthly_hours',
  'daily_rate_halalas',
  'hourly_rate_halalas',
  'absence_days',
  'absence_deduction_halalas',
  'expected_work_hours',
  'actual_worked_hours',
  'missing_hours',
  'overtime_hours',
  'attendance_summary_json',
  'detected_extra_hours',
  'overtime_enabled',
  'financial_overtime_hours',
  'overtime_multiplier',
  'overtime_value_halalas',
  'overtime_bonus_halalas',
  'delay_deduction_halalas',
  'insurance_deduction_halalas',
  'gosi_insurance_category',
  'gosi_policy_version',
  'gosi_contributory_wage_halalas',
  'employer_gosi_contribution_halalas',
  'gosi_snapshot_json',
  'gosi_calculated_at',
  'labor_policy_version',
  'fixed_actual_wage_halalas',
  'wage_source_updated_at',
  'overtime_actual_hourly_halalas',
  'overtime_basic_hourly_halalas',
  'other_deductions_halalas',
  'missing_hours_deduction_halalas',
  'additions_json',
  'manual_additions_halalas',
  'manual_deductions_halalas',
  'advances_halalas',
  'total_deductions_halalas',
  'gross_salary_halalas',
  'final_salary_halalas',
  'net_salary_halalas',
  'schedule_snapshot_json',
  'absence_entries_json',
  'deductions_json',
  'mudad_file_id',
  'status',
  'approved_at',
  'approved_by_uid',
  'paid_at',
  'paid_by_uid',
  'notes',
  'audit_log_json',
  'created_by_uid',
  'created_by_email',
  'created_at',
  'updated_at',
];

export function buildPayrollEntryMutationStatement(row) {
  return {
    sql: `INSERT INTO payroll_entries
      (id, salon_id, period_id, employee_id, payroll_month, employee_name, job_title,
       base_salary_halalas, allowances_halalas, work_days, monthly_hours, daily_rate_halalas,
       hourly_rate_halalas, absence_days, absence_deduction_halalas, expected_work_hours,
       actual_worked_hours, missing_hours, overtime_hours, attendance_summary_json,
       detected_extra_hours, overtime_enabled, financial_overtime_hours, overtime_multiplier,
       overtime_value_halalas, overtime_bonus_halalas, delay_deduction_halalas,
       insurance_deduction_halalas, gosi_insurance_category, gosi_policy_version,
       gosi_contributory_wage_halalas, employer_gosi_contribution_halalas, gosi_snapshot_json,
       gosi_calculated_at, labor_policy_version, fixed_actual_wage_halalas,
       wage_source_updated_at, overtime_actual_hourly_halalas,
       overtime_basic_hourly_halalas, other_deductions_halalas,
       missing_hours_deduction_halalas,
       additions_json, manual_additions_halalas, manual_deductions_halalas, advances_halalas,
       total_deductions_halalas, gross_salary_halalas, final_salary_halalas, net_salary_halalas,
       schedule_snapshot_json, absence_entries_json, deductions_json, mudad_file_id, status,
       approved_at, approved_by_uid, paid_at, paid_by_uid, notes, audit_log_json,
       created_by_uid, created_by_email, created_at, updated_at)
      VALUES (${PAYROLL_ENTRY_MUTATION_COLUMNS.map(() => '?').join(', ')})
      ON CONFLICT(salon_id, employee_id, payroll_month) DO UPDATE SET
        period_id = excluded.period_id, employee_name = excluded.employee_name, job_title = excluded.job_title,
        base_salary_halalas = excluded.base_salary_halalas,
        allowances_halalas = excluded.allowances_halalas, work_days = excluded.work_days,
        monthly_hours = excluded.monthly_hours, daily_rate_halalas = excluded.daily_rate_halalas,
        hourly_rate_halalas = excluded.hourly_rate_halalas, absence_days = excluded.absence_days,
        absence_deduction_halalas = excluded.absence_deduction_halalas,
        expected_work_hours = excluded.expected_work_hours, actual_worked_hours = excluded.actual_worked_hours,
        missing_hours = excluded.missing_hours, overtime_hours = excluded.overtime_hours,
        attendance_summary_json = excluded.attendance_summary_json,
        detected_extra_hours = excluded.detected_extra_hours, overtime_enabled = excluded.overtime_enabled,
        financial_overtime_hours = excluded.financial_overtime_hours,
        overtime_multiplier = excluded.overtime_multiplier,
        overtime_value_halalas = excluded.overtime_value_halalas,
        overtime_bonus_halalas = excluded.overtime_bonus_halalas,
        delay_deduction_halalas = excluded.delay_deduction_halalas,
        insurance_deduction_halalas = excluded.insurance_deduction_halalas,
        gosi_insurance_category = excluded.gosi_insurance_category,
        gosi_policy_version = excluded.gosi_policy_version,
        gosi_contributory_wage_halalas = excluded.gosi_contributory_wage_halalas,
        employer_gosi_contribution_halalas = excluded.employer_gosi_contribution_halalas,
        gosi_snapshot_json = excluded.gosi_snapshot_json,
        gosi_calculated_at = excluded.gosi_calculated_at,
        labor_policy_version = excluded.labor_policy_version,
        fixed_actual_wage_halalas = excluded.fixed_actual_wage_halalas,
        wage_source_updated_at = excluded.wage_source_updated_at,
        overtime_actual_hourly_halalas = excluded.overtime_actual_hourly_halalas,
        overtime_basic_hourly_halalas = excluded.overtime_basic_hourly_halalas,
        other_deductions_halalas = excluded.other_deductions_halalas,
        missing_hours_deduction_halalas = excluded.missing_hours_deduction_halalas,
        additions_json = excluded.additions_json,
        manual_additions_halalas = excluded.manual_additions_halalas,
        manual_deductions_halalas = excluded.manual_deductions_halalas,
        advances_halalas = excluded.advances_halalas,
        total_deductions_halalas = excluded.total_deductions_halalas,
        gross_salary_halalas = excluded.gross_salary_halalas, final_salary_halalas = excluded.final_salary_halalas,
        net_salary_halalas = excluded.net_salary_halalas,
        schedule_snapshot_json = excluded.schedule_snapshot_json,
        absence_entries_json = excluded.absence_entries_json, deductions_json = excluded.deductions_json,
        mudad_file_id = excluded.mudad_file_id, status = excluded.status,
        approved_at = excluded.approved_at, approved_by_uid = excluded.approved_by_uid,
        paid_at = excluded.paid_at, paid_by_uid = excluded.paid_by_uid, notes = excluded.notes,
        audit_log_json = excluded.audit_log_json, updated_at = excluded.updated_at`,
    params: PAYROLL_ENTRY_MUTATION_COLUMNS.map((column) => row[column]),
  };
}

export async function upsertPayrollEntry(db, salonId, data, actor = {}, options = {}) {
  if (options.previewOnly === true) {
    db = createPayrollPreparationReadOnlyDb(db);
  }

  const employeeId = requiredId(data.employeeId || data.employee_id, 'employeeId');
  const payrollMonth = cleanText(data.payrollMonth || data.payroll_month);
  if (!/^\d{4}-\d{2}$/.test(payrollMonth)) {
    const error = new Error('invalid_payroll_month');
    error.code = 'core_payroll:invalid_month';
    throw error;
  }
  const existing = await dbFirst(db, 'SELECT * FROM payroll_entries WHERE salon_id = ? AND employee_id = ? AND payroll_month = ? LIMIT 1', [salonId, employeeId, payrollMonth]);
  if (existing && lockedStatus(existing.status) && data.allowLockedUpdate !== true) {
    throw new AppError(409, 'core_payroll:locked_entry');
  }
  // The requested payroll month is authoritative. Never calculate a
  // target bonus against a period belonging to a different month.
  const canonicalPeriod = await dbFirst(
    db,
    `SELECT id, payroll_month
       FROM payroll_periods
      WHERE salon_id = ?
        AND payroll_month = ?
      LIMIT 1`,
    [salonId, payrollMonth]
  );

  data = {
    ...data,
    periodId: canonicalPeriod?.id || null,
    period_id: canonicalPeriod?.id || null,
    payrollMonth,
    payroll_month: payrollMonth,
  };

  const now = nowIso();
  const status = cleanStatus(data.status || existing?.status || 'draft');
  let targetBonus = null;
  if (!['approved', 'paid'].includes(cleanText(existing?.status || '')) && data.skipTargetBonus !== true) {
    try {
      const targetData = {
        ...data,
        employeeId,
        payrollMonth,
      };

      if (options.previewOnly === true) {
        targetBonus = await prepareTargetBonusToPayrollData(
          db,
          salonId,
          targetData,
          actor,
          existing?.id || null
        );

        if (
          options.prepareTargetBonus === true &&
          typeof options.onPreparedTargetBonus !== 'function'
        ) {
          throw new AppError(
            409,
            'core_payroll:approval_concurrent_mutation'
          );
        }

        if (typeof options.onPreparedTargetBonus === 'function') {
          options.onPreparedTargetBonus(targetBonus);
        }
      } else {
        targetBonus = await applyTargetBonusToPayrollData(
          db,
          salonId,
          targetData,
          actor
        );
      }
      data = {
        ...data,
        additions: targetBonus.additions,
        manualAdditionsHalalas: targetBonus.manualAdditionsHalalas,
        grossSalaryHalalas: targetBonus.grossSalaryHalalas,
        finalSalaryHalalas: targetBonus.finalSalaryHalalas,
        netSalaryHalalas: targetBonus.netSalaryHalalas,
      };
    } catch (error) {
      if (!targetSchemaUnavailable(error)) throw error;
    }
  }
  const submittedDeductions = Array.isArray(data.deductions)
    ? data.deductions
    : Array.isArray(data.salaryDeductions)
      ? data.salaryDeductions
      : parseJsonArray(data.deductions_json);

  if (submittedDeductions.some((item) => cleanText(item?.kind) === 'advance')) {
    throw new AppError(400, 'core_payroll:manual_advance_not_allowed');
  }

  // Carryover authority is Core D1. Browser-submitted carryover items are
  // discarded and rebuilt from canonical payroll_carryover_adjustments.
  const submittedDeductionsWithoutCarryovers =
    withoutPayrollCarryoverItems(submittedDeductions);

  const activeCarryoverRows =
    await listPayrollCarryoverAdjustments(db, salonId, {
      employeeId,
      targetPayrollMonth: payrollMonth,
      status: 'active',
    });

  const canonicalCarryoverItems = activeCarryoverRows
    .filter((row) => {
      const carryoverStatus = cleanText(row.status);

      if (carryoverStatus === 'pending') return true;

      return (
        carryoverStatus === 'applied' &&
        Boolean(existing?.id) &&
        cleanText(
          row.target_payroll_entry_id ??
          row.targetPayrollEntryId
        ) === cleanText(existing.id)
      );
    })
    .map((row) => payrollCarryoverItem(row))
    .filter((item) => Number(item.amountHalalas || 0) > 0);

  const canonicalCarryoverAdditions =
    canonicalCarryoverItems.filter(
      (item) => item.direction === 'addition'
    );

  const canonicalCarryoverDeductions =
    canonicalCarryoverItems.filter(
      (item) => item.direction === 'deduction'
    );

  const obligationCanonical = options.previewOnly === true
    ? (() => null)()
    : await canonicalizePayrollObligationDeductions(
        db,
        salonId,
        {
          ...data,
          employeeId,
          payrollMonth,
          deductions: submittedDeductionsWithoutCarryovers,
        },
        actor
      );

  const previewObligationDeductions = options.previewOnly === true
    ? options.preparedObligations
      ? options.preparedObligations.obligationDeductions
      : await listPayrollObligationDeductions(
          db,
          salonId,
          { employeeId, payrollMonth }
        )
    : [];

  const canonicalNonCarryoverDeductions =
    options.previewOnly === true
      ? [
          ...withoutPayrollObligationDeductionItems(
            submittedDeductionsWithoutCarryovers
          ),
          ...previewObligationDeductions,
        ]
      : obligationCanonical.deductions;

  const canonicalDeductions = [
    ...withoutPayrollCarryoverItems(
      canonicalNonCarryoverDeductions
    ),
    ...canonicalCarryoverDeductions,
  ];

  const canonicalManualDeductionsHalalas =
    deductionItemsTotal(canonicalDeductions);

  const canonicalDeferrableManualDeductionsHalalas =
    deferrableDeductionItemsTotal(canonicalDeductions);

  const hasInternalCanonicalAdvance = Object.prototype.hasOwnProperty.call(
    options,
    'internalCanonicalAdvanceHalalas'
  );
  if (hasInternalCanonicalAdvance && options.previewOnly !== true) {
    throw new AppError(
      500,
      'core_payroll:internal_advance_override_requires_preview'
    );
  }

  let canonicalAdvanceHalalas = 0;
  if (hasInternalCanonicalAdvance) {
    const internalAdvance = Number(options.internalCanonicalAdvanceHalalas);
    if (!Number.isSafeInteger(internalAdvance) || internalAdvance < 0) {
      throw new AppError(
        500,
        'core_payroll:invalid_internal_advance_override'
      );
    }
    canonicalAdvanceHalalas = internalAdvance;
  } else {
    const canonicalAdvanceRows = await listPayrollAdvanceDeductions(
      db,
      salonId,
      { employeeId, payrollMonth }
    );
    canonicalAdvanceHalalas = Math.max(
      0,
      Number(canonicalAdvanceRows[0]?.amount_halalas || 0)
    );
  }
  const authority = await buildCanonicalPayrollAuthority(
    db,
    salonId,
    employeeId,
    payrollMonth,
    data,
    options
  );
  const submittedAdditions = Array.isArray(data.additions)
    ? data.additions
    : parseJsonArray(data.additions_json);

  const canonicalAdditions = [
    ...withoutPayrollCarryoverItems(submittedAdditions),
    ...canonicalCarryoverAdditions,
  ];

  const canonicalManualAdditionsHalalas =
    deductionItemsTotal(canonicalAdditions);
  const canonicalGrossSalaryHalalas =
    authority.baseSalaryHalalas +
    authority.allowancesHalalas +
    canonicalManualAdditionsHalalas +
    authority.overtimeValueHalalas;
  const courtOverride = await dbFirst(db,
    `SELECT MAX(max_total_deduction_bps) AS cap_bps
       FROM employee_payroll_deduction_overrides
      WHERE salon_id = ? AND employee_id = ? AND payroll_month = ?
        AND status = 'active' AND TRIM(labor_court_reference) <> ''`,
    [salonId, employeeId, payrollMonth]);
  const aggregateDeductionReadiness = evaluateCanonicalAggregateDeductionCap({
    grossSalaryHalalas: canonicalGrossSalaryHalalas,
    absenceDeductionHalalas: authority.absenceDeductionHalalas,
    missingHoursDeductionHalalas: authority.missingHoursDeductionHalalas,
    insuranceDeductionHalalas: authority.insuranceDeductionHalalas,
    manualDeductionsHalalas: canonicalManualDeductionsHalalas,
    advancesHalalas: canonicalAdvanceHalalas,
    activeCourtOverrideBps: courtOverride?.cap_bps ?? null,
    items: canonicalDeductions,
  });
  const canonicalLegacyOtherDeductionsHalalas = 0;
  // Partial payroll deferral is a collection-timing adjustment only.
  // Statutory deductions (including GOSI/social insurance) are never part of
  // the amount available for deferral.
  // Salary-advance installments own their own immutable rescheduling ledger.
  // A generic payroll deduction deferral must never pretend to defer an advance
  // while leaving salary_advance_installments unchanged.
  const canonicalDeferrableDeductionsHalalas =
    (authority.absenceDeductionHalalas - authority.statutorySickPayReductionHalalas) +
    authority.missingHoursDeductionHalalas +
    canonicalDeferrableManualDeductionsHalalas;

  const canonicalDeferredDeductionsHalalas =
    await getActivePayrollDeductionDeferralTotal(
      db,
      salonId,
      {
        employeeId,
        sourcePayrollMonth: payrollMonth,
      }
    );

  if (
    canonicalDeferredDeductionsHalalas >
    canonicalDeferrableDeductionsHalalas
  ) {
    throw new AppError(
      409,
      'core_payroll:partial_deduction_deferral_exceeds_available_deductions'
    );
  }

  const canonicalTotalDeductionsHalalas =
    authority.insuranceDeductionHalalas +
    authority.absenceDeductionHalalas +
    authority.missingHoursDeductionHalalas +
    canonicalManualDeductionsHalalas +
    canonicalAdvanceHalalas -
    canonicalDeferredDeductionsHalalas;

  const canonicalNetSalaryHalalas = Math.max(
    0,
    canonicalGrossSalaryHalalas - canonicalTotalDeductionsHalalas
  );
  data = {
    ...data,
    employeeName: cleanText(authority.employment.employee_name) || data.employeeName || data.employee_name,
    jobTitle: cleanText(authority.employment.job_title || authority.employment.title) || data.jobTitle || data.job_title,
    baseSalaryHalalas: authority.baseSalaryHalalas,
    allowancesHalalas: authority.allowancesHalalas,
    workDays: authority.workDays,
    monthlyHours: authority.monthlyHours,
    dailyRateHalalas: authority.dailyRateHalalas,
    hourlyRateHalalas: authority.hourlyRateHalalas,
    absenceDays: Number(authority.summary.approvedAbsenceDays || 0),
    absenceDeductionHalalas: authority.absenceDeductionHalalas,
    expectedWorkHours: Number(authority.summary.totalScheduledHours || 0),
    actualWorkedHours: Number(authority.summary.totalActualWorkedHours || 0),
    missingHours: Number(authority.summary.totalMissingHours || 0),
    overtimeHours: authority.financialOvertimeHours,
    attendanceSummary: authority.summary,
    detectedExtraHours: authority.detectedExtraHours,
    overtimeEnabled: Boolean(authority.overtimeEnabled),
    financialOvertimeHours: authority.financialOvertimeHours,
    overtimeMultiplier: authority.overtimeMultiplier,
    overtimeValueHalalas: authority.overtimeValueHalalas,
    overtimeBonusHalalas: authority.overtimeValueHalalas,
    delayDeductionHalalas: 0,
    insuranceDeductionHalalas: authority.insuranceDeductionHalalas,
    gosiInsuranceCategory: authority.gosiSnapshot?.insuranceCategory || null,
    gosiPolicyVersion: authority.gosiSnapshot?.policyVersion || null,
    gosiContributoryWageHalalas: authority.gosiSnapshot?.contributoryWage?.appliedHalalas || 0,
    employerGosiContributionHalalas: authority.employerGosiContributionHalalas,
    gosiSnapshot: authority.gosiSnapshot,
    gosiCalculatedAt: now,
    laborPolicyVersion: authority.laborPolicyVersion,
    fixedActualWageHalalas:
      authority.fixedActualWageHalalas,
    wageSourceUpdatedAt:
      authority.wageSourceUpdatedAt,
    overtimeActualHourlyHalalas:
      authority.overtimeActualHourlyHalalas,
    overtimeBasicHourlyHalalas:
      authority.overtimeBasicHourlyHalalas,
    additions: canonicalAdditions,
    deductions: canonicalDeductions,
    otherDeductionsHalalas: canonicalLegacyOtherDeductionsHalalas,
    manualAdditionsHalalas: canonicalManualAdditionsHalalas,
    manualDeductionsHalalas: canonicalManualDeductionsHalalas,
    advancesHalalas: canonicalAdvanceHalalas,
    missingHoursDeductionHalalas: authority.missingHoursDeductionHalalas,
    totalDeductionsHalalas: canonicalTotalDeductionsHalalas,
    grossSalaryHalalas: canonicalGrossSalaryHalalas,
    netSalaryHalalas: canonicalNetSalaryHalalas,
    finalSalaryHalalas: canonicalNetSalaryHalalas,
    scheduleSnapshot: {
      aggregateDeductionReadiness,
      workDays: authority.workDays,
      monthlyHours: authority.monthlyHours,
      dailyScheduledHours: authority.dailyScheduledHours,
      payrollSetupComplete: authority.payrollSetupComplete,
      payrollSetupMissing: authority.payrollSetupMissing,
      monthlyHoursSource: authority.monthlyHoursSource,
      attendancePayrollMode: authority.summary.attendancePayrollMode || 'required',
      attendancePayrollExemptionReason: authority.summary.attendancePayrollExemptionReason || null,
      attendancePolicyCoverage: authority.summary.attendancePolicyCoverage || null,
      attendancePolicySnapshot: authority.summary.attendancePolicySnapshot || null,
      attendancePolicyRevision: authority.summary.attendancePolicyRevision ?? null,
      laborPolicyVersion: authority.laborPolicyVersion,
      fixedActualWageHalalas: authority.fixedActualWageHalalas,
      wageSourceUpdatedAt: authority.wageSourceUpdatedAt,
      attendanceDeductionWageBasis: 'actual_wage',
      overtimeCalculationBasis:
        'actual_hourly_plus_50pct_basic_hourly',
      overtimeFinancialAuthority:
        'reconciled_cash_overtime_only',
      reconciledOvertimeMinutes:
        authority.reconciledOvertimeMinutes,
      overtimeSourceSnapshot:
        authority.overtimeSourceSnapshot,
    },
  };

  const overtimeEnabled = activeFlag(data.overtimeEnabled);
  const auditLog = existing?.audit_log_json || jsonText([{ action: 'created', byUid: optionalText(actor.uid) || null, at: now }], []);
  const row = {
    id: existing?.id || requiredId(data.id || generatedId('payroll')),
    salon_id: salonId,
    period_id: optionalText(data.periodId || data.period_id) || null,
    employee_id: employeeId,
    payroll_month: payrollMonth,
    employee_name: optionalText(data.employeeName || data.employee_name) || existing?.employee_name || null,
    job_title: optionalText(data.jobTitle || data.job_title) || existing?.job_title || null,
    base_salary_halalas: intMoney(data.baseSalaryHalalas ?? data.base_salary_halalas),
    allowances_halalas: intMoney(data.allowancesHalalas ?? data.allowances_halalas),
    work_days: optionalNumber(data.workDays ?? data.work_days),
    monthly_hours: optionalNumber(data.monthlyHours ?? data.monthly_hours),
    daily_rate_halalas: intMoney(data.dailyRateHalalas ?? data.daily_rate_halalas),
    hourly_rate_halalas: intMoney(data.hourlyRateHalalas ?? data.hourly_rate_halalas),
    absence_days: Number(data.absenceDays ?? data.absence_days ?? 0) || 0,
    absence_deduction_halalas: intMoney(data.absenceDeductionHalalas ?? data.absence_deduction_halalas),
    expected_work_hours: data.expectedWorkHours ?? data.expected_work_hours ?? null,
    actual_worked_hours: data.actualWorkedHours ?? data.actual_worked_hours ?? null,
    missing_hours: data.missingHours ?? data.missing_hours ?? null,
    overtime_hours: data.overtimeHours ?? data.overtime_hours ?? null,
    attendance_summary_json: jsonText(data.attendanceSummary ?? data.attendance_summary, null),
    detected_extra_hours: numberValue(data.detectedExtraHours ?? data.detected_extra_hours, 0),
    overtime_enabled: overtimeEnabled,
    financial_overtime_hours: numberValue(data.financialOvertimeHours ?? data.financial_overtime_hours, 0),
    overtime_multiplier: numberValue(data.overtimeMultiplier ?? data.overtime_multiplier, 1.5),
    overtime_value_halalas: intMoney(data.overtimeValueHalalas ?? data.overtime_value_halalas),
    overtime_bonus_halalas: intMoney(data.overtimeBonusHalalas ?? data.overtime_bonus_halalas),
    delay_deduction_halalas: intMoney(data.delayDeductionHalalas ?? data.delay_deduction_halalas),
    insurance_deduction_halalas: intMoney(data.insuranceDeductionHalalas ?? data.insurance_deduction_halalas),
    gosi_insurance_category: optionalText(
      data.gosiInsuranceCategory ?? data.gosi_insurance_category
    ) || null,
    gosi_policy_version: optionalText(
      data.gosiPolicyVersion ?? data.gosi_policy_version
    ) || null,
    gosi_contributory_wage_halalas: intMoney(
      data.gosiContributoryWageHalalas ??
        data.gosi_contributory_wage_halalas
    ),
    employer_gosi_contribution_halalas: intMoney(
      data.employerGosiContributionHalalas ??
        data.employer_gosi_contribution_halalas
    ),
    gosi_snapshot_json:
      data.gosiSnapshot || data.gosi_snapshot
        ? JSON.stringify(data.gosiSnapshot ?? data.gosi_snapshot)
        : null,
    gosi_calculated_at: optionalText(
      data.gosiCalculatedAt ?? data.gosi_calculated_at
    ) || (data.gosiSnapshot || data.gosi_snapshot ? now : null),
    labor_policy_version:
      optionalText(
        data.laborPolicyVersion ??
          data.labor_policy_version
      ) || null,
    fixed_actual_wage_halalas:
      intMoney(
        data.fixedActualWageHalalas ??
          data.fixed_actual_wage_halalas
      ),
    wage_source_updated_at:
      optionalText(
        data.wageSourceUpdatedAt ??
          data.wage_source_updated_at
      ) || null,
    overtime_actual_hourly_halalas:
      intMoney(
        data.overtimeActualHourlyHalalas ??
          data.overtime_actual_hourly_halalas
      ),
    overtime_basic_hourly_halalas:
      intMoney(
        data.overtimeBasicHourlyHalalas ??
          data.overtime_basic_hourly_halalas
      ),
    other_deductions_halalas: intMoney(data.otherDeductionsHalalas ?? data.other_deductions_halalas),
    missing_hours_deduction_halalas: intMoney(data.missingHoursDeductionHalalas ?? data.missing_hours_deduction_halalas),
    additions_json: jsonText(data.additions ?? data.additions_json, []),
    manual_additions_halalas: intMoney(data.manualAdditionsHalalas ?? data.manual_additions_halalas),
    manual_deductions_halalas: intMoney(data.manualDeductionsHalalas ?? data.manual_deductions_halalas),
    advances_halalas: intMoney(data.advancesHalalas ?? data.advances_halalas),
    total_deductions_halalas: intMoney(data.totalDeductionsHalalas ?? data.total_deductions_halalas),
    gross_salary_halalas: intMoney(data.grossSalaryHalalas ?? data.gross_salary_halalas),
    final_salary_halalas: intMoney(data.finalSalaryHalalas ?? data.final_salary_halalas),
    net_salary_halalas: intMoney(data.netSalaryHalalas ?? data.net_salary_halalas ?? data.finalSalaryHalalas ?? data.final_salary_halalas),
    schedule_snapshot_json: JSON.stringify(data.scheduleSnapshot ?? data.schedule_snapshot ?? null),
    absence_entries_json: JSON.stringify(data.absenceEntries ?? data.absence_entries ?? []),
    deductions_json: JSON.stringify(data.deductions ?? data.salaryDeductions ?? []),
    mudad_file_id: optionalText(data.mudadFileId || data.mudad_file_id) || null,
    status,
    approved_at: data.approvedAt === undefined ? existing?.approved_at || null : optionalText(data.approvedAt) || null,
    approved_by_uid: data.approvedByUid === undefined ? existing?.approved_by_uid || null : optionalText(data.approvedByUid) || null,
    paid_at: data.paidAt === undefined ? existing?.paid_at || null : optionalText(data.paidAt) || null,
    paid_by_uid: data.paidByUid === undefined ? existing?.paid_by_uid || null : optionalText(data.paidByUid) || null,
    notes: optionalText(data.notes) || existing?.notes || null,
    audit_log_json: data.auditLog ? jsonText(data.auditLog, []) : auditLog,
    created_by_uid: existing?.created_by_uid || optionalText(actor.uid) || null,
    created_by_email: existing?.created_by_email || optionalText(actor.email) || null,
    created_at: existing?.created_at || now,
    updated_at: now,
  };
  if (options.requireApprovalReadiness === true || ['approved', 'paid'].includes(status)) {
    await assertPayrollApprovalReady(
      db,
      salonId,
      row,
      {
        validateCanonicalPolicy: true,
      }
    );
  }
  if (options.previewOnly === true) {
    return { ...row, preview: true };
  }

  const payrollMutation = buildPayrollEntryMutationStatement(row);
  const review = options[DIRECT_PAYMENT_REQUEST];
  if (review) {
    if (existing?.updated_at !== review.expectedUpdatedAt || existing?.id !== row.id ||
        !['draft', 'reviewed'].includes(existing.status) || row.net_salary_halalas !== review.paidNetHalalas) {
      throw new AppError(409, 'core_payroll:direct_payment_review_stale');
    }
    payrollMutation.sql += " WHERE payroll_entries.id = ? AND payroll_entries.updated_at = ? AND payroll_entries.status IN ('draft','reviewed')";
    payrollMutation.params.push(existing.id, review.expectedUpdatedAt);
  }
  const mutationResult = await dbRun(db, payrollMutation.sql, payrollMutation.params);
  if (review && changes(mutationResult) !== 1) throw new AppError(409, 'core_payroll:direct_payment_review_stale');
  const saved = await dbFirst(db, 'SELECT * FROM payroll_entries WHERE salon_id = ? AND employee_id = ? AND payroll_month = ? LIMIT 1', [salonId, employeeId, payrollMonth]);
  if (review && (saved?.id !== row.id || saved?.updated_at !== row.updated_at)) {
    throw new AppError(409, 'core_payroll:direct_payment_review_stale');
  }
  if (saved?.id) {
    await dbRun(
      db,
      `UPDATE salary_advance_installments
          SET payroll_entry_id = ?, updated_at = ?
        WHERE salon_id = ?
          AND payroll_month = ?
          AND status = 'scheduled'
          AND advance_id IN (
            SELECT id
              FROM salary_advances
             WHERE salon_id = ?
               AND employee_id = ?
          )`,
      [saved.id, nowIso(), salonId, payrollMonth, salonId, employeeId]
    );
  }

  if (targetBonus?.targetSummary?.id && saved?.id) {
    await dbRun(
      db,
      `UPDATE employee_target_period_summaries
          SET payroll_entry_id = ?,
              updated_at = ?
        WHERE salon_id = ? AND id = ?`,
      [saved.id, nowIso(), salonId, targetBonus.targetSummary.id]
    ).catch((error) => {
      if (!targetSchemaUnavailable(error)) throw error;
    });
  }
  return saved;
}



export async function deferPayrollDeductions(
  db,
  salonId,
  data = {},
  actor = {},
  options = {}
) {
  const employeeId = requiredId(
    data.employeeId ?? data.employee_id,
    'employee_id'
  );

  const originalPayrollMonth = cleanText(
    data.originalPayrollMonth ??
    data.original_payroll_month
  );

  const targetPayrollMonth = cleanText(
    data.targetPayrollMonth ??
    data.target_payroll_month
  );

  payrollMonthBoundsCanonical(originalPayrollMonth);
  payrollMonthBoundsCanonical(targetPayrollMonth);

  if (targetPayrollMonth <= originalPayrollMonth) {
    throw new AppError(
      400,
      'core_payroll:partial_deduction_deferral_target_must_be_future'
    );
  }

  const amountHalalas = Number(
    data.amountHalalas ?? data.amount_halalas
  );

  if (
    !Number.isSafeInteger(amountHalalas) ||
    amountHalalas <= 0
  ) {
    throw new AppError(
      400,
      'core_payroll:invalid_partial_deduction_deferral_amount'
    );
  }

  const requestKey = cleanText(
    data.requestKey ?? data.request_key
  );

  if (!requestKey) {
    throw new AppError(
      400,
      'core_payroll:partial_deduction_deferral_request_key_required'
    );
  }

  const reason = cleanText(data.reason);

  if (!reason) {
    throw new AppError(
      400,
      'core_payroll:partial_deduction_deferral_reason_required'
    );
  }

  const existingDeferralRequest =
    await findPayrollDeductionDeferralByRequest(
      db,
      salonId,
      employeeId,
      requestKey
    );

  if (existingDeferralRequest) {
    // Delegate exact payload comparison to the repository so retry
    // semantics have one canonical authority. An identical request
    // returns the existing record; changed payload throws conflict.
    const deferral =
      await createPayrollDeductionDeferralRecord(
        db,
        salonId,
        {
          employeeId,
          requestKey,
          sourcePayrollMonth: originalPayrollMonth,
          targetPayrollMonth,
          amountHalalas,
          reason,
          note: data.note,
        },
        actor
      );

    return {
      employeeId,
      originalPayrollMonth,
      targetPayrollMonth,
      requestKey,
      amountHalalas,
      idempotent: true,
      deferral,
    };
  }

  const sourceEntry = await dbFirst(
    db,
    `SELECT id, status
       FROM payroll_entries
      WHERE salon_id = ?
        AND employee_id = ?
        AND payroll_month = ?
      LIMIT 1`,
    [salonId, employeeId, originalPayrollMonth]
  );

  if (
    sourceEntry &&
    ['approved', 'paid'].includes(
      cleanText(sourceEntry.status).toLowerCase()
    )
  ) {
    throw new AppError(
      409,
      'core_payroll:partial_deduction_deferral_source_payroll_locked'
    );
  }

  const targetEntry = await dbFirst(
    db,
    `SELECT id, status
       FROM payroll_entries
      WHERE salon_id = ?
        AND employee_id = ?
        AND payroll_month = ?
      LIMIT 1`,
    [salonId, employeeId, targetPayrollMonth]
  );

  if (
    targetEntry &&
    ['approved', 'paid'].includes(
      cleanText(targetEntry.status).toLowerCase()
    )
  ) {
    throw new AppError(
      409,
      'core_payroll:partial_deduction_deferral_target_payroll_locked'
    );
  }

  for (const month of [
    originalPayrollMonth,
    targetPayrollMonth,
  ]) {
    const period = await dbFirst(
      db,
      `SELECT status
         FROM payroll_periods
        WHERE salon_id = ?
          AND payroll_month = ?
        LIMIT 1`,
      [salonId, month]
    );

    if (
      period &&
      LOCKED_PAYROLL_PERIOD_STATUSES.has(
        cleanText(period.status || 'open').toLowerCase()
      )
    ) {
      throw new AppError(
        409,
        'core_payroll:partial_deduction_deferral_period_locked'
      );
    }
  }

  const authority =
    await buildCanonicalPayrollAuthority(
      db,
      salonId,
      employeeId,
      originalPayrollMonth,
      {},
      options
    );

  const obligationCanonical =
    await canonicalizePayrollObligationDeductions(
      db,
      salonId,
      {
        employeeId,
        payrollMonth: originalPayrollMonth,
        deductions: [],
      }
    );

  const canonicalManualDeductions =
    Array.isArray(obligationCanonical?.deductions)
      ? obligationCanonical.deductions
      : [];

  const deferrableManualHalalas =
    deferrableDeductionItemsTotal(
      canonicalManualDeductions
    );

  // Generic payroll deduction deferral owns only attendance/manual
  // collection timing. Salary-advance installments have their own
  // canonical rescheduling ledger and must use that dedicated path.

  const eligibleHalalas =
    Number(authority.absenceDeductionHalalas || 0) -
    Number(authority.statutorySickPayReductionHalalas || 0) +
    Number(authority.missingHoursDeductionHalalas || 0) +
    deferrableManualHalalas;

  const alreadyDeferredHalalas =
    await getActivePayrollDeductionDeferralTotal(
      db,
      salonId,
      {
        employeeId,
        sourcePayrollMonth: originalPayrollMonth,
      }
    );

  const remainingEligibleHalalas = Math.max(
    0,
    eligibleHalalas - alreadyDeferredHalalas
  );

  if (amountHalalas > remainingEligibleHalalas) {
    throw new AppError(
      409,
      'core_payroll:partial_deduction_deferral_exceeds_available_deductions'
    );
  }

  const deferral =
    await createPayrollDeductionDeferralRecord(
      db,
      salonId,
      {
        employeeId,
        requestKey,
        sourcePayrollMonth: originalPayrollMonth,
        targetPayrollMonth,
        amountHalalas,
        reason,
        note: data.note,
      },
      actor
    );

  return {
    employeeId,
    originalPayrollMonth,
    targetPayrollMonth,
    requestKey,
    amountHalalas,
    eligibleHalalas,
    alreadyDeferredHalalas,
    remainingEligibleBeforeHalalas:
      remainingEligibleHalalas,
    remainingEligibleAfterHalalas: Math.max(
      0,
      remainingEligibleHalalas - amountHalalas
    ),
    deferral,
  };
}

export async function deferAttendanceDeduction(
  db,
  salonId,
  data = {},
  actor = {},
  options = {}
) {
  const employeeId = requiredId(
    data.employeeId || data.employee_id,
    'employeeId'
  );

  let originalPayrollMonth;
  let targetPayrollMonth;

  try {
    originalPayrollMonth =
      payrollMonthBoundsCanonical(
        data.originalPayrollMonth ||
          data.original_payroll_month ||
          data.payrollMonth ||
          data.payroll_month
      ).payrollMonth;

    targetPayrollMonth =
      payrollMonthBoundsCanonical(
        data.targetPayrollMonth ||
          data.target_payroll_month
      ).payrollMonth;
  } catch (error) {
    if (error instanceof AppError) throw error;

    throw new AppError(
      400,
      'core_payroll:invalid_month'
    );
  }

  if (targetPayrollMonth <= originalPayrollMonth) {
    throw new AppError(
      400,
      'core_payroll:attendance_deferral_target_must_be_future'
    );
  }

  const reason = cleanText(data.reason);

  if (!reason) {
    throw new AppError(
      400,
      'core_payroll:deduction_reason_required'
    );
  }

  const sourceEntry = await dbFirst(
    db,
    `SELECT id, status
       FROM payroll_entries
      WHERE salon_id = ?
        AND employee_id = ?
        AND payroll_month = ?
      LIMIT 1`,
    [
      salonId,
      employeeId,
      originalPayrollMonth,
    ]
  );

  if (
    sourceEntry &&
    ['approved', 'paid'].includes(
      cleanText(sourceEntry.status).toLowerCase()
    )
  ) {
    throw new AppError(
      409,
      'core_payroll:attendance_deferral_source_payroll_locked'
    );
  }

  const targetEntry = await dbFirst(
    db,
    `SELECT id, status
       FROM payroll_entries
      WHERE salon_id = ?
        AND employee_id = ?
        AND payroll_month = ?
      LIMIT 1`,
    [
      salonId,
      employeeId,
      targetPayrollMonth,
    ]
  );

  if (
    targetEntry &&
    ['approved', 'paid'].includes(
      cleanText(targetEntry.status).toLowerCase()
    )
  ) {
    throw new AppError(
      409,
      'core_payroll:attendance_deferral_target_payroll_locked'
    );
  }

  const lockedPeriodStatuses = new Set([
    'closed',
    'approved',
    'paid',
    'locked',
    'posted',
    'posted_to_payroll',
  ]);

  for (const month of [
    originalPayrollMonth,
    targetPayrollMonth,
  ]) {
    const period = await dbFirst(
      db,
      `SELECT status
         FROM payroll_periods
        WHERE salon_id = ?
          AND payroll_month = ?
        LIMIT 1`,
      [salonId, month]
    );

    if (
      period &&
      lockedPeriodStatuses.has(
        cleanText(period.status || 'open')
          .toLowerCase()
      )
    ) {
      throw new AppError(
        409,
        'core_payroll:attendance_deferral_period_locked'
      );
    }
  }

  const authority =
    await buildCanonicalPayrollAuthority(
      db,
      salonId,
      employeeId,
      originalPayrollMonth,
      {},
      options
    );

  const amountHalalas = Number(
    authority.rawMissingHoursDeductionHalalas || 0
  );

  if (amountHalalas <= 0) {
    throw new AppError(
      409,
      'core_payroll:attendance_deduction_not_present'
    );
  }

  const obligation =
    await createCanonicalAttendanceDeductionObligation(
      db,
      salonId,
      {
        employeeId,
        originalPayrollMonth,
        targetPayrollMonth,
        amountHalalas,
        reason,
        note: data.note,
      },
      actor
    );

  const scheduled = obligation.installments.find(
    (item) =>
      cleanText(item.status) === 'scheduled' &&
      cleanText(item.targetPayrollMonth) ===
        targetPayrollMonth &&
      Number(item.amountHalalas || 0) ===
        amountHalalas
  );

  if (!scheduled) {
    throw new AppError(
      409,
      'core_payroll:attendance_deferral_idempotency_conflict'
    );
  }

  return {
    employeeId,
    originalPayrollMonth,
    targetPayrollMonth,
    amountHalalas,
    sourceType: 'attendance',
    sourceRef: obligation.sourceRef,
    obligation,
    attendanceAuthority: {
      totalMissingHours: Number(
        authority.summary?.totalMissingHours || 0
      ),
      rawMissingHoursDeductionHalalas:
        amountHalalas,
      collectedInOriginalPayrollHalalas: 0,
    },
  };
}

export async function refreshPayrollDraftForRestRescheduling(
  db,
  salonId,
  entry,
  actor = {},
  options = {}
) {
  if (
    !entry ||
    entry.salon_id !== salonId ||
    !['draft', 'reviewed'].includes(entry.status)
  ) {
    throw new AppError(
      409,
      'core_payroll:rest_rescheduling_draft_conflict'
    );
  }

  if (!options.externalAttendanceDb) {
    throw new AppError(
      503,
      'core_payroll:attendance_unavailable'
    );
  }

  const additions = JSON.parse(
    entry.additions_json || '[]'
  );

  const deductions = JSON.parse(
    entry.deductions_json || '[]'
  );

  if (
    !Array.isArray(additions) ||
    !Array.isArray(deductions)
  ) {
    throw new AppError(
      409,
      'core_payroll:invalid_draft_adjustments'
    );
  }

  const preview = await previewPayrollEntry(
    db,
    salonId,
    {
      ...entry,
      id: entry.id,
      employeeId: entry.employee_id,
      payrollMonth: entry.payroll_month,
      status: entry.status,
      additions,
      deductions,
      notes: entry.notes
    },
    actor,
    options
  );

  const financialColumns = [
    'base_salary_halalas',
    'allowances_halalas',
    'work_days',
    'monthly_hours',
    'daily_rate_halalas',
    'hourly_rate_halalas',
    'absence_days',
    'absence_deduction_halalas',
    'expected_work_hours',
    'actual_worked_hours',
    'missing_hours',
    'overtime_hours',
    'attendance_summary_json',
    'detected_extra_hours',
    'overtime_enabled',
    'financial_overtime_hours',
    'overtime_multiplier',
    'overtime_value_halalas',
    'overtime_bonus_halalas',
    'delay_deduction_halalas',
    'insurance_deduction_halalas',
    'gosi_insurance_category',
    'gosi_policy_version',
    'gosi_contributory_wage_halalas',
    'employer_gosi_contribution_halalas',
    'gosi_snapshot_json',
    'gosi_calculated_at',
    'labor_policy_version',
    'fixed_actual_wage_halalas',
    'wage_source_updated_at',
    'overtime_actual_hourly_halalas',
    'overtime_basic_hourly_halalas',
    'missing_hours_deduction_halalas',
    'other_deductions_halalas',
    'total_deductions_halalas',
    'gross_salary_halalas',
    'final_salary_halalas',
    'net_salary_halalas',
    'schedule_snapshot_json'
  ];

  const preservedColumns = [
    'manual_additions_halalas',
    'manual_deductions_halalas',
    'advances_halalas',
    'additions_json',
    'deductions_json'
  ];

  // A rest swap must not silently rewrite independent
  // financial obligations or manual adjustments.

  for (const column of preservedColumns) {
    if (
      column.endsWith('_json')
        ? JSON.stringify(
            JSON.parse(entry[column] || '[]')
          ) !== JSON.stringify(
            JSON.parse(preview[column] || '[]')
          )
        : Number(entry[column] || 0) !==
          Number(preview[column] || 0)
    ) {
      throw new AppError(
        409,
        'core_payroll:rest_rescheduling_adjustment_conflict'
      );
    }
  }

  for (const column of financialColumns) {
    if (
      !Object.hasOwn(preview, column) ||
      preview[column] === undefined
    ) {
      throw new AppError(
        409,
        'core_payroll:rest_rescheduling_preview_incomplete'
      );
    }

    if (
      column.endsWith('_halalas') &&
      !Number.isSafeInteger(preview[column])
    ) {
      throw new AppError(
        409,
        'core_payroll:rest_rescheduling_invalid_amount'
      );
    }
  }

  const changedColumns = financialColumns.filter(
    column =>
      column !== 'gosi_calculated_at' &&
      entry[column] !== preview[column]
  );

  if (!changedColumns.length) {
    const currentGuard =
      buildPayrollApprovalRowGuard(entry);

    const current = await dbFirst(
      db,
      `SELECT *
         FROM payroll_entries
        WHERE salon_id = ?
          AND employee_id = ?
          AND id = ?
          AND status IN ('draft', 'reviewed')
          AND ${currentGuard.sql}
        LIMIT 1`,
      [
        salonId,
        entry.employee_id,
        entry.id,
        ...currentGuard.params
      ]
    );

    if (!current) {
      throw new AppError(
        409,
        'core_payroll:rest_rescheduling_draft_conflict'
      );
    }

    return {
      entry: current,
      changed: false,
      previousNetHalalas:
        Number(entry.net_salary_halalas),
      resultingNetHalalas:
        Number(entry.net_salary_halalas)
    };
  }

  const guard = buildPayrollApprovalRowGuard(entry);

  const now = nowIso();

  const auditLog = parseJsonArray(
    entry.audit_log_json
  ).concat({
    action: 'weekly_rest_rescheduling_recalculation',
    byUid: optionalText(actor.uid) || null,
    at: now,
    previousNetHalalas:
      Number(entry.net_salary_halalas),
    resultingNetHalalas:
      Number(preview.net_salary_halalas)
  });

  const savedRows = await dbAll(
    db,
    `UPDATE payroll_entries
       SET ${financialColumns.map(
         column => `${column} = ?`
       ).join(', ')},
           audit_log_json = ?,
           updated_at = ?
     WHERE salon_id = ?
       AND employee_id = ?
       AND id = ?
       AND status IN ('draft', 'reviewed')
       AND ${guard.sql}
       AND NOT EXISTS (
         SELECT 1
           FROM employee_attendance_policy_locked_ranges l
          WHERE l.salon_id = payroll_entries.salon_id
            AND (
              l.employee_id IS NULL OR
              l.employee_id = payroll_entries.employee_id
            )
            AND l.date_from <=
              date(payroll_entries.payroll_month || '-01',
                   '+1 month', '-1 day')
            AND l.date_to >=
              payroll_entries.payroll_month || '-01'
       )
     RETURNING *`,
    [
      ...financialColumns.map(
        column => preview[column]
      ),
      JSON.stringify(auditLog),
      now,
      salonId,
      entry.employee_id,
      entry.id,
      ...guard.params
    ]
  );

  if (
    !Array.isArray(savedRows) ||
    savedRows.length !== 1 ||
    savedRows[0].id !== entry.id
  ) {
    throw new AppError(
      409,
      'core_payroll:rest_rescheduling_draft_conflict'
    );
  }

  const saved = savedRows[0];

  if (
    saved.salon_id !== salonId ||
    saved.employee_id !== entry.employee_id ||
    saved.payroll_month !== entry.payroll_month ||
    saved.status !== entry.status
  ) {
    throw new AppError(
      409,
      'core_payroll:rest_rescheduling_saved_scope_mismatch'
    );
  }

  for (const column of financialColumns) {
    if (saved[column] !== preview[column]) {
      throw new AppError(
        409,
        'core_payroll:rest_rescheduling_saved_value_mismatch'
      );
    }
  }

  return {
    entry: saved,
    changed: true,
    previousNetHalalas:
      Number(entry.net_salary_halalas),
    resultingNetHalalas:
      Number(saved.net_salary_halalas)
  };
}

export async function refreshExistingPayrollDraftForRequest(
  db,
  salonId,
  employeeId,
  payrollMonth,
  actor = {},
  options = {}
) {
  const entry = await dbFirst(
    db,
    `SELECT * FROM payroll_entries
      WHERE salon_id = ?
        AND employee_id = ?
        AND payroll_month = ?
      LIMIT 1`,
    [salonId, employeeId, payrollMonth]
  );

  if (!entry || !['draft', 'reviewed'].includes(entry.status)) {
    return null;
  }

  const preview = await previewPayrollEntry(
    db,
    salonId,
    {
      ...entry,
      id: entry.id,
      employeeId: entry.employee_id,
      payrollMonth: entry.payroll_month,
      status: entry.status,
      additions: parseJsonArray(entry.additions_json),
      deductions: parseJsonArray(entry.deductions_json),
      absenceEntries: parseJsonArray(entry.absence_entries_json),
      notes: entry.notes,
      auditLog: parseJsonArray(entry.audit_log_json).concat({
        action: 'canonical_employee_request_payroll_refresh',
        byUid: optionalText(actor.uid) || null,
        at: nowIso(),
      }),
    },
    actor,
    options
  );

  const preserved = new Set([
    'id',
    'salon_id',
    'employee_id',
    'payroll_month',
    'status',
    'approved_at',
    'approved_by_uid',
    'paid_at',
    'paid_by_uid',
    'created_at',
    'created_by_uid',
    'created_by_email',
    'mudad_file_id',
    'notes',
    'absence_entries_json',
  ]);

  const columns = PAYROLL_ENTRY_MUTATION_COLUMNS.filter(
    column => !preserved.has(column)
  );

  for (const column of columns) {
    if (!Object.hasOwn(preview, column) || preview[column] === undefined) {
      throw new AppError(409, 'core_payroll:request_preview_incomplete');
    }
  }

  const guard = buildPayrollApprovalRowGuard(entry);

  const results = await dbBatch(db, [
    {
      sql: `UPDATE payroll_entries
              SET (${columns.join(', ')}) = (
                SELECT ${columns.map(
                  column => `json_extract(body, '$.${column}')`
                ).join(', ')}
                FROM (SELECT ? AS body)
              )
            WHERE salon_id = ?
              AND employee_id = ?
              AND id = ?
              AND status IN ('draft', 'reviewed')
              AND ${guard.sql}
            RETURNING id`,
      params: [
        JSON.stringify(preview),
        salonId,
        employeeId,
        entry.id,
        ...guard.params,
      ],
    },
    {
      sql: `UPDATE salary_advance_installments
              SET payroll_entry_id = ?, updated_at = ?
            WHERE salon_id = ?
              AND payroll_month = ?
              AND status = 'scheduled'
              AND changes() = 1
              AND advance_id IN (
                SELECT id FROM salary_advances
                 WHERE salon_id = ? AND employee_id = ?
              )
              AND EXISTS (
                SELECT 1 FROM payroll_entries
                 WHERE salon_id = ? AND id = ?
                   AND status IN ('draft', 'reviewed')
              )`,
      params: [
        entry.id,
        nowIso(),
        salonId,
        payrollMonth,
        salonId,
        employeeId,
        salonId,
        entry.id,
      ],
    },
  ]);

  const updatedRows = results?.[0]?.results;

  if (
    !Array.isArray(updatedRows) ||
    updatedRows.length !== 1 ||
    updatedRows[0]?.id !== entry.id
  ) {
    throw new AppError(409, 'core_payroll:request_draft_conflict');
  }

  return entry.id;
}

export async function previewPayrollEntry(db, salonId, data, actor = {}, options = {}) {
  return upsertPayrollEntry(db, salonId, {
    ...data,
    skipTargetBonus: true,
  }, actor, {
    ...options,
    previewOnly: true,
  });
}

export async function updatePayrollEntryAdjustments(db, salonId, id, data, actor = {}, options = {}) {
  const existing = await getPayrollEntry(db, salonId, id);
  if (lockedStatus(existing.status)) throw new AppError(409, 'core_payroll:locked_entry');
  return upsertPayrollEntry(db, salonId, {
    ...data,
    id: existing.id,
    employeeId: existing.employee_id,
    payrollMonth: existing.payroll_month,
    periodId: existing.period_id,
    status: existing.status || 'draft',
    auditLog: parseJsonArray(existing.audit_log_json).concat({
      action: 'adjusted',
      byUid: optionalText(actor.uid) || null,
      byEmail: optionalText(actor.email) || null,
      at: nowIso(),
    }),
  }, actor, options);
}

export async function togglePayrollOvertime(db, salonId, id, data, actor = {}, options = {}) {
  const existing = await getPayrollEntry(db, salonId, id);
  if (lockedStatus(existing.status)) throw new AppError(409, 'core_payroll:locked_entry');
  // Overtime eligibility and multiplier are canonical employee-employment policy.
  // A payroll-entry toggle would create a second source of truth, so the legacy
  // endpoint fails closed instead of pretending a browser flag is authoritative.
  throw new AppError(409, 'core_payroll:overtime_policy_managed_on_employment');
}

export function createPayrollPreparationReadOnlyDb(db) {
  const rejectWrite = () => {
    throw new AppError(
      409,
      'core_payroll:approval_concurrent_mutation',
    );
  };

  const wrapStatement = statement => Object.freeze({
    bind(...params) {
      return wrapStatement(statement.bind(...params));
    },
    first(...args) {
      return statement.first(...args);
    },
    all(...args) {
      return statement.all(...args);
    },
    raw(...args) {
      return statement.raw(...args);
    },
    run: rejectWrite,
  });

  return Object.freeze({
    prepare(sql) {
      if (
        typeof sql !== 'string' ||
        !/^\s*SELECT\b/i.test(sql) ||
        /;|--|\/\*/.test(sql)
      ) {
        rejectWrite();
      }

      return wrapStatement(db.prepare(sql));
    },
    batch: rejectWrite,
    exec: rejectWrite,
    dump: rejectWrite,
  });
}

export function prepareAtomicPayrollApprovalDraft(originalRow, calculatedRow, options = {}) {
  if (
    !originalRow ||
    !calculatedRow ||
    calculatedRow.preview !== true
  ) {
    throw new AppError(409, 'core_payroll:approval_concurrent_mutation');
  }

  const { preview, ...row } = calculatedRow;

  for (const column of PAYROLL_ENTRY_MUTATION_COLUMNS) {
    if (!Object.prototype.hasOwnProperty.call(row, column)) {
      throw new AppError(409, 'core_payroll:approval_concurrent_mutation');
    }
  }

  const original = Object.freeze({ ...originalRow });
  const calculated = Object.freeze({ ...row });

  if (options.rowOnly === true) {
    // Preserve identity and evidence validation without
    // constructing the oversized compatibility statement.
    buildPayrollDraftMutationParts(original, calculated);

    return Object.freeze({
      originalRow: original,
      calculatedRow: calculated,
      mutation: null,
    });
  }

  const mutation = buildAtomicPayrollDraftUpdate(
    original,
    calculated,
  );

  return Object.freeze({
    originalRow: original,
    calculatedRow: calculated,
    mutation: Object.freeze({
      sql: mutation.sql,
      params: Object.freeze([...mutation.params]),
    }),
  });
}

function buildPayrollDraftMutationParts(originalRow, calculatedRow) {
  if (
    !originalRow?.id ||
    !calculatedRow?.id ||
    originalRow.id !== calculatedRow.id ||
    originalRow.salon_id !== calculatedRow.salon_id ||
    originalRow.employee_id !== calculatedRow.employee_id ||
    originalRow.payroll_month !== calculatedRow.payroll_month ||
    !['draft', 'reviewed'].includes(originalRow.status) ||
    originalRow.status !== calculatedRow.status
  ) {
    throw new AppError(409, 'core_payroll:approval_concurrent_mutation');
  }

  const immutableColumns = new Set([
    'id',
    'salon_id',
    'employee_id',
    'payroll_month',
    'created_at',
    'created_by_uid',
    'status',
    'approved_at',
    'approved_by_uid',
    'paid_at',
    'paid_by_uid',
  ]);

  const columns = PAYROLL_ENTRY_MUTATION_COLUMNS.filter(
    column => !immutableColumns.has(column)
  );

  if (!columns.length) {
    throw new AppError(409, 'core_payroll:approval_concurrent_mutation');
  }

  const guard = buildPayrollApprovalRowGuard(originalRow);

  return {
    sql: `
      UPDATE payroll_entries
         SET ${columns.map(column => `${column} = ?`).join(', ')}
       WHERE salon_id = ?
         AND id = ?
         AND status IN ('draft', 'reviewed')
    `,
    params: [
      ...columns.map(column => calculatedRow[column] ?? null),
      originalRow.salon_id,
      originalRow.id,
    ],
    guard,
  };
}

// Compatibility contract for existing repository tests.
// Production approval uses the bounded D1 transaction plan.
export function buildAtomicPayrollDraftUpdate(originalRow, calculatedRow) {
  const parts = buildPayrollDraftMutationParts(
    originalRow,
    calculatedRow
  );

  return {
    sql: `${parts.sql.trimEnd()} AND ${parts.guard.sql}`,
    params: [
      ...parts.params,
      ...parts.guard.params,
    ],
  };
}

export function buildD1SafePayrollDraftPlan(
  originalRow,
  calculatedRow,
  guardId
) {
  const parts = buildPayrollDraftMutationParts(
    originalRow,
    calculatedRow
  );

  const guard = parts.guard;

  if (typeof guardId !== 'string' || !guardId.trim()) {
    throw new AppError(
      409,
      'core_payroll:approval_evidence_incomplete'
    );
  }

  const evidence = {
    sql: `INSERT INTO payroll_approval_transaction_guards
      (id, salon_id, payroll_entry_id, transition_matches)
      VALUES (?, ?, ?, CASE WHEN EXISTS (
        SELECT 1 FROM payroll_entries
        WHERE salon_id = ?
          AND id = ?
          AND status IN ('draft', 'reviewed')
          AND ${guard.sql}
      ) THEN 1 ELSE 0 END)`,
    params: [
      guardId,
      originalRow.salon_id,
      originalRow.id,
      originalRow.salon_id,
      originalRow.id,
      ...guard.params,
    ],
  };

  const mutation = {
    sql: parts.sql.trimEnd()
      + ` AND EXISTS (
        SELECT 1 FROM payroll_approval_transaction_guards
        WHERE id = ?
          AND salon_id = ?
          AND payroll_entry_id = ?
          AND transition_matches = 1
      )`,
    params: [
      ...parts.params,
      guardId,
      originalRow.salon_id,
      originalRow.id,
    ],
  };

  for (const statement of [evidence, mutation]) {
    if (
      statement.params.length > 100 ||
      (statement.sql.match(/\?/g) || []).length !==
        statement.params.length
    ) {
      throw new AppError(
        409,
        'core_payroll:approval_evidence_incomplete'
      );
    }
  }

  return Object.freeze({
    evidence: Object.freeze({
      sql: evidence.sql,
      params: Object.freeze(evidence.params),
    }),
    mutation: Object.freeze({
      sql: mutation.sql,
      params: Object.freeze(mutation.params),
    }),
  });
}

// Keep SQL expression depth logarithmic while preserving
// predicate order, bound parameter order and SQLite NULL semantics.
function buildBalancedPayrollSqlAnd(predicates) {
  if (
    !Array.isArray(predicates) ||
    predicates.length === 0 ||
    predicates.some(
      predicate =>
        typeof predicate !== 'string' || !predicate.trim()
    )
  ) {
    throw new AppError(
      409,
      'core_payroll:approval_evidence_incomplete'
    );
  }

  function combine(start, end) {
    if (end - start === 1) {
      return predicates[start];
    }

    const middle = start + Math.floor((end - start) / 2);

    return `(${combine(start, middle)} AND ${combine(middle, end)})`;
  }

  return combine(0, predicates.length);
}

export function buildPayrollApprovalRowGuard(entry, allowedStatuses = ['draft', 'reviewed']) {
  if (
    !entry ||
    !allowedStatuses.includes(entry.status)
  ) {
    throw new AppError(
      409,
      'core_payroll:approval_concurrent_mutation'
    );
  }

  const columns = PAYROLL_ENTRY_MUTATION_COLUMNS;

  const params = columns.map(column => {
    if (
      !Object.prototype.hasOwnProperty.call(entry, column) ||
      entry[column] === undefined
    ) {
      throw new AppError(
        409,
        'core_payroll:approval_evidence_incomplete'
      );
    }

    return entry[column];
  });

  return {
    sql: buildBalancedPayrollSqlAnd(
      columns.map(column => `${column} IS ?`)
    ),
    params,
  };
}

export function buildPayrollApprovalTransactionAssertion(
  salonId,
  payrollEntryId,
  guardId
) {
  return {
    sql: `INSERT INTO payroll_approval_transaction_guards (
            id,
            salon_id,
            payroll_entry_id,
            transition_matches
          ) VALUES (
            ?, ?, ?,
            CASE WHEN changes() = 1 THEN 1 ELSE 0 END
          )`,
    params: [
      guardId,
      salonId,
      payrollEntryId,
    ],
  };
}

export function buildPayrollApprovalTransactionCleanup(
  salonId,
  payrollEntryId,
  guardIds
) {
  return {
    sql: `DELETE FROM payroll_approval_transaction_guards
           WHERE salon_id = ?
             AND payroll_entry_id = ?
             AND id IN (${guardIds.map(() => '?').join(', ')})`,
    params: [
      salonId,
      payrollEntryId,
      ...guardIds,
    ],
  };
}

async function appendAtomicPayrollTargetApproval(
  db,
  salonId,
  entry,
  actor,
  now,
  statements,
  guardIds,
  preparedSummary = null
) {
  let summaries;

  try {
    summaries = preparedSummary
      ? [preparedSummary]
      : await dbAll(
      db,
      `SELECT *
         FROM employee_target_period_summaries
        WHERE salon_id = ?
          AND employee_id = ?
          AND payroll_entry_id = ?
        LIMIT 2`,
      [salonId, entry.employee_id, entry.id]
    );
  } catch (error) {
    if (!targetSchemaUnavailable(error)) throw error;

    const targetItems = parseJsonArray(entry.additions_json)
      .filter(item =>
        cleanText(item.source || item.sourceType || item.source_type)
          === 'employee_target_bonus'
      );

    if (targetItems.length) throw error;
    return;
  }

  const items = parseJsonArray(entry.additions_json)
    .filter(item =>
      cleanText(item.source || item.sourceType || item.source_type)
        === 'employee_target_bonus'
    );

  if (summaries.length > 1 || items.length > 1) {
    throw new AppError(
      409,
      'core_payroll:ambiguous_target_summary'
    );
  }

  const summary = summaries[0];

  if (!summary) {
    if (items.length) {
      throw new AppError(
        409,
        'core_payroll:target_summary_missing'
      );
    }
    return;
  }

  const bonus = Number(summary.earned_bonus_amount || 0);
  const itemBonus = items.length
    ? Number(items[0].amountHalalas ?? items[0].amount_halalas ?? 0)
    : 0;

  const itemReference = items.length
    ? cleanText(items[0].targetSummaryId || items[0].sourceReference)
    : null;

  if (
    summary.salon_id !== salonId ||
    summary.employee_id !== entry.employee_id ||
    summary.payroll_entry_id !== entry.id ||
    bonus !== itemBonus ||
    (items.length && itemReference !== summary.id) ||
    cleanText(summary.payroll_month) !== cleanText(entry.payroll_month) ||
    !['open', 'under_review', 'posted_to_payroll'].includes(summary.status)
  ) {
    throw new AppError(
      409,
      'core_payroll:target_summary_mismatch'
    );
  }

  const evidenceColumns = [
    'id',
    'salon_id',
    'employee_id',
    'payroll_period_id',
    'payroll_month',
    'period_start',
    'period_end',
    'plan_id',
    'plan_snapshot_json',
    'total_eligible_services',
    'total_refunds',
    'net_target_amount',
    'achieved_tier_id',
    'achieved_tier_snapshot_json',
    'earned_bonus_amount',
    'status',
    'approved_at',
    'approved_by_uid',
    'payroll_entry_id',
    'created_at',
    'updated_at',
  ];

  const evidenceParams = evidenceColumns.map(column => {
    if (
      !Object.prototype.hasOwnProperty.call(summary, column) ||
      summary[column] === undefined
    ) {
      throw new AppError(
        409,
        'core_payroll:target_evidence_incomplete'
      );
    }

    return summary[column];
  });

  const targetGuardId = generatedId(
    'payroll_approval_target_guard'
  );

  guardIds.push(targetGuardId);

  statements.push({
    sql: `UPDATE employee_target_period_summaries
             SET status = 'posted_to_payroll',
                 approved_at = ?,
                 approved_by_uid = ?,
                 updated_at = ?
           WHERE ${evidenceColumns.map(column => `${column} IS ?`).join(' AND ')}`,
    params: [
      now,
      optionalText(actor.uid) || null,
      now,
      ...evidenceParams,
    ],
  });

  statements.push(
    buildPayrollApprovalTransactionAssertion(
      salonId,
      entry.id,
      targetGuardId
    )
  );

  const audit = auditInsertStatement(
    salonId,
    {
      action: 'employee_target_bonus_posted_to_payroll',
      entityType: 'employee_target_period_summary',
      entityId: summary.id,
      source: 'payroll',
      before: summary,
      after: {
        ...summary,
        status: 'posted_to_payroll',
        approved_at: now,
        approved_by_uid: optionalText(actor.uid) || null,
        updated_at: now,
      },
      meta: {
        payrollEntryId: entry.id,
        employeeId: entry.employee_id,
        payrollMonth: entry.payroll_month,
        earnedBonusHalalas: bonus,
        atomicApproval: true,
      },
      createdAt: now,
    },
    actor
  );

  statements.push(audit.statement);

  const auditGuardId = generatedId(
    'payroll_approval_target_audit_guard'
  );

  guardIds.push(auditGuardId);

  statements.push(
    buildPayrollApprovalTransactionAssertion(
      salonId,
      entry.id,
      auditGuardId
    )
  );
}

function appendAtomicPayrollCarryoverApproval(salonId, entry, now, statements, guardIds) {
  const items = [];
  const seen = new Set();
  for (const [direction, values] of [["addition",parseJsonArray(entry.additions_json)],["deduction",parseJsonArray(entry.deductions_json)]]) {
    for (const item of values) {
      if (cleanText(item?.sourceType ?? item?.source_type) !== PAYROLL_CARRYOVER_SOURCE_TYPE) continue;
      const id = cleanText(item.sourceId ?? item.source_id);
      const amount = Number(item.amountHalalas ?? item.amount_halalas);
      if (!id || seen.has(id) || !Number.isSafeInteger(amount) || amount <= 0 || item.direction !== direction) {
        throw new AppError(409,"core_payroll:approval_evidence_incomplete");
      }
      seen.add(id);
      items.push({id,direction,amount});
    }
  }
  for (const item of items) {
    statements.push({
      sql: `UPDATE payroll_carryover_adjustments
              SET status = 'applied', target_payroll_entry_id = ?, applied_at = ?, updated_at = ?
            WHERE salon_id = ? AND id = ? AND employee_id = ?
              AND target_payroll_month = ? AND status = 'pending'
              AND direction = ? AND amount_halalas = ?`,
      params: [entry.id,now,now,salonId,item.id,entry.employee_id,entry.payroll_month,item.direction,item.amount],
    });
    const guardId = generatedId("payroll_approval_carryover_guard");
    guardIds.push(guardId);
    statements.push(buildPayrollApprovalTransactionAssertion(salonId,entry.id,guardId));
  }
  const completenessGuardId = generatedId("payroll_approval_carryover_completeness_guard");
  guardIds.push(completenessGuardId);
  statements.push({
    sql: `INSERT INTO payroll_approval_transaction_guards
            (id,salon_id,payroll_entry_id,transition_matches)
          VALUES (?,?,?,CASE WHEN NOT EXISTS (
            SELECT 1 FROM payroll_carryover_adjustments
             WHERE salon_id = ? AND employee_id = ? AND target_payroll_month = ?
               AND status = 'pending'
          ) THEN 1 ELSE 0 END)`,
    params: [completenessGuardId,salonId,entry.id,salonId,entry.employee_id,entry.payroll_month],
  });
}

const DIRECT_PAYMENT_REQUEST = Symbol('directPayrollPayment');

export async function approvePayrollEntry(db, salonId, id, actor = {}, options = {}) {
  const direct = options[DIRECT_PAYMENT_REQUEST];
  let existing = await getPayrollEntry(db, salonId, id);
  if (direct) {
    if (!['draft', 'reviewed'].includes(cleanText(existing.status)) ||
        existing.updated_at !== direct.expectedUpdatedAt ||
        existing.net_salary_halalas !== direct.paidNetHalalas) {
      throw new AppError(409, 'core_payroll:direct_payment_review_stale');
    }
  }
  if (cleanText(existing.status) === 'paid') throw new AppError(409, 'core_payroll:already_paid');
  if (cleanText(existing.status) === 'approved') return existing;

  // Approval is a hard authority boundary: refresh every derived financial and
  // attendance field from canonical Core D1 immediately before locking. Browser
  // snapshots are never sufficient evidence for approval.
  const originalPayrollRow = existing;
  const preparationDb = createPayrollPreparationReadOnlyDb(db);

  const preparedObligations =
    await preparePayrollObligationTransaction(
      preparationDb,
      salonId,
      {
        employeeId: existing.employee_id,
        payrollMonth: existing.payroll_month,
        deductions: parseJsonArray(existing.deductions_json),
      },
      actor
    );

  let preparedTargetBonus = null;

  const calculatedPayrollRow = await upsertPayrollEntry(preparationDb, salonId, {
    ...existing,
    id: existing.id,
    employeeId: existing.employee_id,
    employeeName: existing.employee_name,
    payrollMonth: existing.payroll_month,
    periodId: existing.period_id,
    status: existing.status || 'draft',
    additions: parseJsonArray(existing.additions_json),
    deductions: parseJsonArray(existing.deductions_json),
    notes: existing.notes,
    auditLog: parseJsonArray(existing.audit_log_json).concat({
      action: 'canonical_recalculation_before_approval',
      byUid: optionalText(actor.uid) || null,
      byEmail: optionalText(actor.email) || null,
      at: nowIso(),
    }),
  }, actor, {
    ...options,
    previewOnly: true,
    preparedObligations,
    prepareTargetBonus: true,
    onPreparedTargetBonus(prepared) {
      preparedTargetBonus = prepared;
    },
    requireApprovalReadiness: true,
  });

  const preparedDraft = prepareAtomicPayrollApprovalDraft(
    originalPayrollRow,
    calculatedPayrollRow,
    { rowOnly: true }
  );

  existing = preparedDraft.calculatedRow;

  await assertPayrollApprovalReady(
    db,
    salonId,
    existing,
    {
      validateCanonicalPolicy: true,
    }
  );
  await assertPayrollObligationSnapshotCurrent(db, salonId, existing);
  const now = nowIso();


  if (direct && existing.net_salary_halalas !== direct.paidNetHalalas) {
    throw new AppError(409, 'core_payroll:direct_payment_review_stale');
  }
  const approvalAuditLog = appendAudit(existing, 'approved', actor);
  const snapshotStatement = await buildApprovalSnapshotStatement(
    db,
    salonId,
    existing,
    actor,
    now,
    {
      transitionGuard: {
        status: 'approved',
        auditLogJson: approvalAuditLog,
        updatedAt: now,
      },
    }
  );
  const approvalRowGuard =
    buildPayrollApprovalRowGuard(existing);

  const transitionGuardId =
    generatedId('payroll_approval_transition');

  const snapshotGuardId =
    generatedId('payroll_approval_snapshot_guard');

  const draftGuardId =
    generatedId('payroll_atomic_draft_guard');

  const draftEvidenceGuardId =
    generatedId('payroll_draft_evidence_guard');

  const d1SafeDraft = buildD1SafePayrollDraftPlan(
    originalPayrollRow,
    preparedDraft.calculatedRow,
    draftEvidenceGuardId
  );

  const guardIds = [
    draftEvidenceGuardId,
    draftGuardId,
    transitionGuardId,
    snapshotGuardId,
  ];

  const preparedTargetStatements = [];

  if (preparedTargetBonus) {
    const {
      ledgerMutation,
      targetSnapshot,
      evidenceGuard,
    } = preparedTargetBonus;

    if (
      !ledgerMutation ||
      !Array.isArray(ledgerMutation.statements) ||
      !targetSnapshot?.row ||
      !targetSnapshot?.mutation ||
      typeof targetSnapshot.mutation.sql !== 'string' ||
      !Array.isArray(targetSnapshot.mutation.params) ||
      typeof evidenceGuard?.sql !== 'string' ||
      !Array.isArray(evidenceGuard.params) ||
      targetSnapshot.row.salon_id !== salonId ||
      targetSnapshot.row.employee_id !== existing.employee_id ||
      targetSnapshot.row.payroll_month !== existing.payroll_month ||
      targetSnapshot.row.payroll_entry_id !== existing.id
    ) {
      throw new AppError(
        409,
        'core_payroll:target_evidence_incomplete'
      );
    }

    preparedTargetStatements.push({
      sql: `SELECT CASE
              WHEN (${evidenceGuard.sql}) THEN 1
              ELSE json_extract(
                'PAYROLL_TARGET_EVIDENCE_CONFLICT',
                '$.value'
              )
            END AS asserted`,
      params: [...evidenceGuard.params],
    });

    preparedTargetStatements.push(
      ...ledgerMutation.statements,
      targetSnapshot.mutation
    );

    const targetMutationGuardId =
      generatedId('payroll_target_mutation_guard');

    guardIds.push(targetMutationGuardId);

    preparedTargetStatements.push(
      buildPayrollApprovalTransactionAssertion(
        salonId,
        existing.id,
        targetMutationGuardId
      )
    );
  }

  const statements = [
    ...preparedObligations.statements,
    ...preparedTargetStatements,
    d1SafeDraft.evidence,
    d1SafeDraft.mutation,
    buildPayrollApprovalTransactionAssertion(
      salonId,
      existing.id,
      draftGuardId
    ),
    {
      sql: `UPDATE payroll_entries
         SET status = 'approved',
             approved_at = COALESCE(approved_at, ?),
             approved_by_uid = COALESCE(approved_by_uid, ?),
             audit_log_json = ?,
             updated_at = ?
       WHERE salon_id = ?
         AND id = ?
         AND status IN ('draft', 'reviewed')
         AND ${approvalRowGuard.sql}`,
      params: [
        now,
        optionalText(actor.uid) || null,
        approvalAuditLog,
        now,
        salonId,
        existing.id,
        ...approvalRowGuard.params,
      ],
    },
    buildPayrollApprovalTransactionAssertion(
      salonId,
      existing.id,
      transitionGuardId
    ),
    { sql: snapshotStatement.sql, params: snapshotStatement.params },
    buildPayrollApprovalTransactionAssertion(
      salonId,
      existing.id,
      snapshotGuardId
    ),
  ];

  await appendAtomicPayrollTargetApproval(
    preparationDb,
    salonId,
    existing,
    actor,
    now,
    statements,
    guardIds,
    preparedTargetBonus?.targetSnapshot?.row || null
  );

  appendAtomicPayrollCarryoverApproval(salonId,existing,now,statements,guardIds);

  // Recheck the tenant policy in the same transaction as the snapshot.
  // The trusted route supplies the version. Historical approvals stay separate.
  const policy = options.paymentPolicy;
  if (policy) {
    const guardId = generatedId('payroll_payment_policy_guard');
    guardIds.push(guardId);
    statements.unshift({
      sql: `INSERT INTO payroll_approval_transaction_guards
              (id,salon_id,payroll_entry_id,transition_matches)
            VALUES (?,?,?,CASE WHEN COALESCE((
              SELECT visibility = 'private' AND value_json = ? AND updated_at IS ?
                FROM salon_settings WHERE salon_id = ? AND setting_key = ?
            ), ?) THEN 1 ELSE 0 END)`,
      params: [guardId, salonId, existing.id, JSON.stringify(direct ? 'direct' : 'two_step'),
        policy.updatedAt, salonId, PAYROLL_PAYMENT_MODE_KEY, !policy.configured && !direct ? 1 : 0],
    });
  }

  if (direct) {
    const paymentDate = payrollRiyadhTodayKey(new Date(now));
    if (direct.expectedPaymentDate !== undefined && direct.expectedPaymentDate !== paymentDate) {
      throw new AppError(409, 'core_payroll:direct_payment_date_changed');
    }
    const historical = validateHistoricalPayment({
      paymentDate,
      paidNetHalalas: direct.paidNetHalalas,
      reason: direct.reason,
    }, existing, paymentDate);
    const paymentStatements = await buildPayrollPaymentStatements(
      preparationDb,
      salonId,
      { ...existing, audit_log_json: approvalAuditLog },
      actor,
      now,
      historical,
      {
        atomicDirect: true,
        preparedSettlement: preparedObligations.preparedSettlement,
      }
    );
    for (const paymentStatement of paymentStatements) {
      statements.push(paymentStatement);
      const guardId = generatedId('payroll_direct_payment_step');
      guardIds.push(guardId);
      const assertion = buildPayrollApprovalTransactionAssertion(salonId, existing.id, guardId);
      if (paymentStatement.expectedChanges !== undefined) {
        assertion.sql = assertion.sql.replace('changes() = 1', 'changes() = ?');
        assertion.params.push(paymentStatement.expectedChanges);
      }
      statements.push(assertion);
    }
    const guardId = generatedId('payroll_direct_payment_installment_guard');
    guardIds.push(guardId);
    statements.push({
      sql: `INSERT INTO payroll_approval_transaction_guards
              (id,salon_id,payroll_entry_id,transition_matches)
            VALUES (?,?,?,CASE WHEN NOT EXISTS (
              SELECT 1 FROM salary_advance_installments i JOIN salary_advances a
                ON a.salon_id=i.salon_id AND a.id=i.advance_id
              WHERE i.salon_id=? AND a.employee_id=? AND i.payroll_month=? AND i.status='scheduled'
            ) AND NOT EXISTS (
              SELECT 1 FROM employee_payroll_obligation_installments i JOIN employee_payroll_obligations o
                ON o.salon_id=i.salon_id AND o.id=i.obligation_id
              WHERE i.salon_id=? AND o.employee_id=? AND i.target_payroll_month=? AND i.status='scheduled'
            ) THEN 1 ELSE 0 END)`,
      params: [guardId,salonId,existing.id,salonId,existing.employee_id,existing.payroll_month,
        salonId,existing.employee_id,existing.payroll_month],
    });
  }

  try {
    statements.push(
      buildPayrollApprovalTransactionCleanup(
        salonId,
        existing.id,
        guardIds
      )
    );

    await dbBatch(db, statements);
  } catch (error) {
    if (direct) throw error;
    const current = await getPayrollEntry(db, salonId, existing.id);
    if (['approved', 'paid'].includes(cleanText(current.status))) {
      return current;
    }
    throw error;
  }

  const approvedEntry = await getPayrollEntry(db, salonId, existing.id);
  if (!['approved', 'paid'].includes(cleanText(approvedEntry.status))) {
    throw new AppError(409, 'core_payroll:approval_concurrent_mutation');
  }
  if (direct && cleanText(approvedEntry.status) !== 'paid') {
    throw new AppError(409, 'core_payroll:payment_concurrent_mutation');
  }
  return approvedEntry;
}

// Called after the HTTP role and tenant policy checks.
export async function recordDirectPayrollPayment(db, salonId, id, data = {}, actor = {}, options = {}) {
  if (!Number.isSafeInteger(data.paidNetHalalas) || data.paidNetHalalas < 0 ||
      !cleanText(data.expectedUpdatedAt) || !cleanText(data.reason)) {
    throw new AppError(400, 'core_payroll:direct_payment_evidence_required');
  }
  if (data.expectedPaymentDate !== undefined && data.expectedPaymentDate !== payrollRiyadhTodayKey()) {
    throw new AppError(409, 'core_payroll:direct_payment_date_changed');
  }
  return approvePayrollEntry(db, salonId, id, actor, {
    ...options,
    [DIRECT_PAYMENT_REQUEST]: data,
  });
}

export async function recordLatePayrollApproval(
  db,
  salonId,
  id,
  data = {},
  actor = {},
  options = {}
) {
  let existing = await getPayrollEntry(db, salonId, id);
  const currentStatus = cleanText(existing.status || 'draft');

  if (currentStatus === 'paid') {
    throw new AppError(409, 'core_payroll:already_paid');
  }

  const approvalDate = validDate(
    data.approvalDate || data.approval_date,
    'approvalDate'
  );
  const bounds = payrollMonthBoundsCanonical(existing.payroll_month);
  if (approvalDate < bounds.monthStart || approvalDate > bounds.monthEnd) {
    throw new AppError(400, 'core_payroll:late_approval_date_outside_period');
  }

  const today = payrollRiyadhTodayKey();
  if (approvalDate >= today) {
    throw new AppError(400, 'core_payroll:late_approval_date_must_be_past');
  }

  const approvedNetHalalas = Number(
    data.approvedNetHalalas ?? data.approved_net_halalas
  );
  if (
    !Number.isSafeInteger(approvedNetHalalas) ||
    approvedNetHalalas < 0
  ) {
    throw new AppError(400, 'core_payroll:late_approval_amount_invalid');
  }

  const reason = optionalText(data.reason);
  if (!reason) {
    throw new AppError(400, 'core_payroll:late_approval_reason_required');
  }

  if (currentStatus === 'approved') {
    const existingSnapshot = await latestPayrollApprovalSnapshot(
      db,
      salonId,
      existing.id
    );
    const snapshotEntry = parseJsonObject(existingSnapshot?.entry_snapshot_json);
    const lateApprovalRecord = snapshotEntry.late_approval_record;
    // The latest snapshot is only a candidate. Require the historical marker
    // and the matching current approval audit event before acknowledging a retry.
    // A standard approval (including after reopen) is a different operation.
    const approvalAudit = parseJsonArray(existing.audit_log_json)
      .findLast((entry) => ['approved', 'late_approval_recorded', 'reopened'].includes(entry?.action));
    const matchesExistingHistoricalApproval =
      snapshotEntry.id === existing.id &&
      lateApprovalRecord &&
      approvalAudit?.action === 'late_approval_recorded' &&
      cleanText(lateApprovalRecord.recorded_at) !== '' &&
      cleanText(lateApprovalRecord.recorded_at) === cleanText(approvalAudit.at) &&
      payrollApprovalDateKey(lateApprovalRecord.effective_approval_date) === approvalDate &&
      Number(lateApprovalRecord.approved_net_halalas ?? -1) === approvedNetHalalas &&
      optionalText(lateApprovalRecord.reason) === reason &&
      payrollApprovalDateKey(approvalAudit.effectiveApprovalDate) === approvalDate &&
      Number(approvalAudit.approvedNetHalalas ?? -1) === approvedNetHalalas &&
      optionalText(approvalAudit.reason) === reason &&
      payrollApprovalDateKey(existing.approved_at) === approvalDate &&
      payrollApprovalDateKey(existingSnapshot?.approved_at) === approvalDate &&
      Number(existingSnapshot?.approved_net_halalas ?? -1) ===
        approvedNetHalalas;

    if (matchesExistingHistoricalApproval) {
      return { ...existing, idempotent: true };
    }

    throw new AppError(409, 'core_payroll:already_approved');
  }
  if (!['draft', 'reviewed'].includes(currentStatus)) {
    throw new AppError(409, 'core_payroll:late_approval_invalid_status');
  }

  // Late approval records a historical decision, but the live mutable payroll
  // row must still satisfy today's canonical Core invariants before it can cross
  // the approved boundary. A previously saved draft may predate current GOSI,
  // overtime, obligation, carryover, or deduction-compliance rules.
  //
  // Preserve the pre-refresh row for the historical snapshot. The canonical
  // refresh below is only the live state that D1 approval guards evaluate.
  const historicalSourceEntry = existing;

  existing = await upsertPayrollEntry(
    db,
    salonId,
    {
      ...existing,
      id: existing.id,
      employeeId: existing.employee_id,
      employeeName: existing.employee_name,
      payrollMonth: existing.payroll_month,
      periodId: existing.period_id,
      status: currentStatus,
      additions: parseJsonArray(existing.additions_json),
      deductions: parseJsonArray(existing.deductions_json),
      notes: existing.notes,
      auditLog: parseJsonArray(existing.audit_log_json).concat({
        action: 'canonical_recalculation_before_late_approval',
        byUid: optionalText(actor.uid) || null,
        byEmail: optionalText(actor.email) || null,
        at: nowIso(),
      }),
    },
    actor,
    { ...options, requireApprovalReadiness: true }
  );

  if (!['draft', 'reviewed'].includes(cleanText(existing.status))) {
    throw new AppError(
      409,
      'core_payroll:late_approval_concurrent_mutation'
    );
  }
  await assertPayrollApprovalReady(
    db,
    salonId,
    existing,
    {
      validateCanonicalPolicy: true,
    }
  );
  await assertPayrollObligationSnapshotCurrent(db, salonId, existing);

  const now = nowIso();
  const auditEntry = {
    action: 'late_approval_recorded',
    byUid: optionalText(actor.uid) || null,
    byEmail: optionalText(actor.email) || null,
    at: now,
    effectiveApprovalDate: approvalDate,
    approvedNetHalalas,
    systemCalculatedNetHalalasAtRecording: Math.max(
      0,
      Number(existing.net_salary_halalas ?? existing.final_salary_halalas ?? 0)
    ),
    reason,
    previousStatus: currentStatus,
  };

  // A late approval records a historical fact; it must not pretend that today's
  // attendance state is what existed on the historical approval date.
  // The explicitly entered approved amount is therefore the immutable carryover
  // baseline. The current Core row remains available for later final reconciliation.
  const historicalSnapshotEntry = {
    ...historicalSourceEntry,
    status: 'approved',
    approved_at: approvalDate,
    approved_by_uid: optionalText(actor.uid) || null,
    net_salary_halalas: approvedNetHalalas,
    final_salary_halalas: approvedNetHalalas,
    late_approval_record: {
      effective_approval_date: approvalDate,
      approved_net_halalas: approvedNetHalalas,
      recorded_at: now,
      recorded_by_uid: optionalText(actor.uid) || null,
      recorded_by_email: optionalText(actor.email) || null,
      reason,
    },
  };

  const lateApprovalAuditLog = appendAuditEntry(
    existing,
    auditEntry
  );
  const snapshotStatement = await buildApprovalSnapshotStatement(
    db,
    salonId,
    historicalSourceEntry,
    actor,
    approvalDate,
    {
      approvedNetHalalas,
      createdAt: now,
      entrySnapshot: historicalSnapshotEntry,
      transitionGuard: {
        status: 'approved',
        auditLogJson: lateApprovalAuditLog,
        updatedAt: now,
      },
    }
  );

  const approvalRowGuard =
    buildPayrollApprovalRowGuard(existing);

  const transitionGuardId =
    generatedId('payroll_approval_transition');

  const snapshotGuardId =
    generatedId('payroll_approval_snapshot_guard');

  const guardIds = [transitionGuardId, snapshotGuardId];

  const statements = [
    {
      sql: `UPDATE payroll_entries
               SET status = 'approved',
                   approved_at = ?,
                   approved_by_uid = ?,
                   audit_log_json = ?,
                   updated_at = ?
             WHERE salon_id = ?
               AND id = ?
               AND status IN ('draft', 'reviewed')
               AND ${approvalRowGuard.sql}`,
      params: [
        approvalDate,
        optionalText(actor.uid) || null,
        lateApprovalAuditLog,
        now,
        salonId,
        existing.id,
        ...approvalRowGuard.params,
      ],
    },
    buildPayrollApprovalTransactionAssertion(
      salonId,
      existing.id,
      transitionGuardId
    ),
    { sql: snapshotStatement.sql, params: snapshotStatement.params },
    buildPayrollApprovalTransactionAssertion(
      salonId,
      existing.id,
      snapshotGuardId
    ),
  ];

  // Carryovers already present in this payroll month are considered applied by
  // the historical approval, but the system records that application now.
  await appendAtomicPayrollTargetApproval(
    db,
    salonId,
    existing,
    actor,
    now,
    statements,
    guardIds
  );

  appendAtomicPayrollCarryoverApproval(salonId,existing,now,statements,guardIds);

  statements.push(
      buildPayrollApprovalTransactionCleanup(
        salonId,
        existing.id,
        guardIds
      )
    );

    await dbBatch(db, statements);

  const current = await getPayrollEntry(db, salonId, existing.id);
  const transitionSnapshot = await getPayrollApprovalSnapshot(
    db,
    salonId,
    snapshotStatement.id
  );
  const matchesRequestedHistoricalApproval =
    cleanText(current.status) === 'approved' &&
    payrollApprovalDateKey(current.approved_at) === approvalDate &&
    Number(transitionSnapshot?.approved_net_halalas ?? -1) ===
      approvedNetHalalas &&
    payrollApprovalDateKey(transitionSnapshot?.approved_at) ===
      approvalDate;

  if (!matchesRequestedHistoricalApproval) {
    throw new AppError(
      409,
      'core_payroll:late_approval_concurrent_mutation'
    );
  }

  return current;
}

export async function reopenPayrollEntry(db, salonId, id, data = {}, actor = {}) {
  const existing = await getPayrollEntry(db, salonId, id);
  const currentStatus = cleanText(existing.status || 'draft');
  if (currentStatus === 'paid') throw new AppError(409, 'core_payroll:paid_reopen_not_allowed');
  if (currentStatus !== 'approved') throw new AppError(409, 'core_payroll:not_approved');

  const nextStatus = cleanStatus(data.status || data.nextStatus || data.next_status || 'draft');
  if (!['draft', 'reviewed'].includes(nextStatus)) {
    throw new AppError(400, 'core_payroll:invalid_reopen_status');
  }

  const downstreamAppliedCarryover = await dbFirst(
    db,
    `SELECT id, target_payroll_entry_id, target_payroll_month
       FROM payroll_carryover_adjustments
      WHERE salon_id = ?
        AND source_payroll_entry_id = ?
        AND status = 'applied'
      LIMIT 1`,
    [salonId, existing.id]
  );
  if (downstreamAppliedCarryover) {
    throw new AppError(
      409,
      'core_payroll:reopen_has_applied_downstream_carryover'
    );
  }

  const recordedHistoricalSettlement = await dbFirst(
    db,
    `SELECT id
       FROM payroll_historical_settlements
      WHERE salon_id = ?
        AND source_payroll_entry_id = ?
        AND status = 'recorded'
      LIMIT 1`,
    [salonId, existing.id]
  );
  if (recordedHistoricalSettlement) {
    throw new AppError(
      409,
      'core_payroll:reopen_has_recorded_historical_settlement'
    );
  }

  const now = nowIso();
  const reason = optionalText(data.reason) || 'recalculate_approved_payroll';
  const rowGuard = buildPayrollApprovalRowGuard(existing, ['approved']);
  const statements = [
    {
      sql: `UPDATE payroll_entries
               SET status = ?,
                   approved_at = NULL,
                   approved_by_uid = NULL,
                   audit_log_json = ?,
                   updated_at = ?
             WHERE salon_id = ?
               AND id = ?
                AND status = 'approved'
                AND ${rowGuard.sql}
                AND NOT EXISTS (
                  SELECT 1 FROM payroll_carryover_adjustments c
                   WHERE c.salon_id = payroll_entries.salon_id
                     AND c.source_payroll_entry_id = payroll_entries.id
                     AND c.status = 'applied'
                )
                AND NOT EXISTS (
                  SELECT 1 FROM payroll_historical_settlements h
                   WHERE h.salon_id = payroll_entries.salon_id
                     AND h.source_payroll_entry_id = payroll_entries.id
                     AND h.status = 'recorded'
                )`,
      params: [
        nextStatus,
        appendAuditEntry(existing, {
          action: 'reopened',
          byUid: optionalText(actor.uid) || null,
          byEmail: optionalText(actor.email) || null,
          at: now,
          reason,
          previousStatus: currentStatus,
          previousApprovedAt: existing.approved_at || null,
          previousApprovedByUid: existing.approved_by_uid || null,
        }),
        now,
        salonId,
        existing.id,
        ...rowGuard.params,
      ],
    },
    {
      sql: `UPDATE payroll_carryover_adjustments
               SET status = 'pending',
                   target_payroll_entry_id = NULL,
                   applied_at = NULL,
                   updated_at = ?
             WHERE salon_id = ?
               AND target_payroll_entry_id = ?
               AND target_payroll_month = ?
               AND status = 'applied'`,
      params: [
        now,
        salonId,
        existing.id,
        existing.payroll_month,
      ],
    },
    {
      sql: `UPDATE payroll_carryover_adjustments
               SET status = 'void',
                   amount_halalas = 0,
                   updated_at = ?
             WHERE salon_id = ?
               AND source_payroll_entry_id = ?
               AND status = 'pending'`,
      params: [
        now,
        salonId,
        existing.id,
      ],
    },
  ];

  // Reopening an approved payroll releases its target projection.
  // Previous approval evidence remains available in immutable audit logs.
  const reopenGuardId = generatedId(
    'payroll_reopen_target_guard'
  );

  statements.splice(
    1,
    0,
    buildPayrollApprovalTransactionAssertion(
      salonId,
      existing.id,
      reopenGuardId
    )
  );

  const linkedTargets = await dbAll(
    db,
    `SELECT *
       FROM employee_target_period_summaries
      WHERE salon_id = ?
        AND employee_id = ?
        AND payroll_entry_id = ?
        AND payroll_month = ?`,
    [
      salonId,
      existing.employee_id,
      existing.id,
      existing.payroll_month,
    ]
  );

  if (linkedTargets.length > 1) {
    throw new AppError(
      409,
      'core_payroll:ambiguous_target_summary'
    );
  }

  const reopenGuardIds = [reopenGuardId];

  for (const targetSummary of linkedTargets) {
    if (targetSummary.status !== 'posted_to_payroll') continue;

    statements.push({
      sql: `UPDATE employee_target_period_summaries
               SET status = 'open',
                   approved_at = NULL,
                   approved_by_uid = NULL,
                   updated_at = ?
             WHERE salon_id = ?
               AND employee_id = ?
               AND id = ?
               AND payroll_entry_id = ?
               AND status = 'posted_to_payroll'
               AND approved_at IS ?
               AND approved_by_uid IS ?
               AND updated_at IS ?
               AND earned_bonus_amount IS ?`,
      params: [
        now,
        salonId,
        existing.employee_id,
        targetSummary.id,
        existing.id,
        targetSummary.approved_at,
        targetSummary.approved_by_uid,
        targetSummary.updated_at,
        targetSummary.earned_bonus_amount,
      ],
    });

    const targetGuardId = generatedId(
      'payroll_reopen_target_transition'
    );

    reopenGuardIds.push(targetGuardId);

    statements.push(
      buildPayrollApprovalTransactionAssertion(
        salonId,
        existing.id,
        targetGuardId
      )
    );

    const audit = auditInsertStatement(
      salonId,
      {
        action: 'employee_target_summary_reopened',
        entityType: 'employee_target_period_summary',
        entityId: targetSummary.id,
        source: 'payroll',
        before: targetSummary,
        after: {
          ...targetSummary,
          status: 'open',
          approved_at: null,
          approved_by_uid: null,
          updated_at: now,
        },
        meta: {
          payrollEntryId: existing.id,
          payrollMonth: existing.payroll_month,
          reason,
        },
        createdAt: now,
      },
      actor
    );

    statements.push(audit.statement);

    const auditGuardId = generatedId(
      'payroll_reopen_target_audit'
    );

    reopenGuardIds.push(auditGuardId);

    statements.push(
      buildPayrollApprovalTransactionAssertion(
        salonId,
        existing.id,
        auditGuardId
      )
    );
  }

  statements.push(
    buildPayrollApprovalTransactionCleanup(
      salonId,
      existing.id,
      reopenGuardIds
    )
  );

  await dbBatch(db, statements);

  const reopened = await getPayrollEntry(db, salonId, existing.id);
  if (cleanText(reopened.status) !== nextStatus) {
    throw new AppError(409, 'core_payroll:reopen_concurrent_mutation');
  }

  return reopened;
}

async function buildPayrollPaymentStatements(db, salonId, existing, actor, now, historical, options = {}) {
  const installments = await dbAll(
    db,
    `SELECT sai.advance_id, COUNT(*) AS installment_count, COALESCE(SUM(sai.amount_halalas), 0) AS amount_halalas,
            json_group_array(json_array(sai.id, sai.amount_halalas)) AS installment_identity,
            sa.remaining_halalas AS parent_remaining, sa.paid_halalas AS parent_paid,
            sa.approved_halalas AS parent_approved, sa.payment_status AS parent_status
       FROM salary_advance_installments sai
       JOIN salary_advances sa
         ON sa.salon_id = sai.salon_id
        AND sa.id = sai.advance_id
      WHERE sai.salon_id = ?
        AND sa.employee_id = ?
        AND sai.payroll_month = ?
        AND sai.status = 'scheduled'
      GROUP BY sai.advance_id`,
    [salonId, existing.employee_id, existing.payroll_month]
  );
  const scheduledAdvanceHalalas = installments.reduce(
    (total, installment) => total + Math.max(0, Number(installment.amount_halalas || 0)),
    0
  );
  if (scheduledAdvanceHalalas !== Math.max(0, Number(existing.advances_halalas || 0))) {
    throw new AppError(409, 'core_payroll:advance_deduction_mismatch');
  }

  const obligationStatements = await payrollObligationPaidStatements(
    db,
    salonId,
    existing,
    now,
    {
      requirePayrollPaid: true,
      atomicDirect: options.atomicDirect === true,
      ...(options.preparedSettlement !== undefined
        ? { preparedSettlement: options.preparedSettlement }
        : {}),
    }
  );

  const statements = [
    {
      sql: `UPDATE payroll_entries
               SET status = 'paid',
                   approved_at = COALESCE(approved_at, ?),
                   approved_by_uid = COALESCE(approved_by_uid, ?),
                   paid_at = COALESCE(paid_at, ?),
                   paid_by_uid = COALESCE(paid_by_uid, ?),
                   audit_log_json = ?,
                   updated_at = ?
             WHERE salon_id = ?
               AND id = ?
               AND status = 'approved'`,
      params: [
        now,
        optionalText(actor.uid) || null,
        now,
        optionalText(actor.uid) || null,
        historical
          ? appendAuditEntry(existing, {
              action: 'paid',
              actualPaymentDate: historical.paymentDate,
              actualPaymentHalalas: historical.paidNetHalalas,
              paymentEvidence: historical.reason,
              byUid: actor.uid,
              byEmail: actor.email,
              at: now,
            })
          : appendAudit(existing, 'paid', actor),
        now,
        salonId,
        existing.id,
      ],
    },
  ];

  for (const installment of installments) {
    const amount = Math.max(0, Number(installment.amount_halalas || 0));
    statements.push(
      {
        sql: `UPDATE salary_advances
                 SET paid_halalas = MIN(approved_halalas, paid_halalas + ?),
                     remaining_halalas = MAX(0, remaining_halalas - ?),
                     payment_status = CASE
                       WHEN remaining_halalas <= ? THEN 'repaid'
                       ELSE 'partially_repaid'
                     END,
                     updated_at = ?
               WHERE salon_id = ?
                 AND id = ?
                 AND EXISTS (
                   SELECT 1
                     FROM salary_advance_installments
                    WHERE salon_id = ?
                      AND advance_id = ?
                      AND payroll_month = ?
                      AND status = 'scheduled'
                 )
                 ${options.atomicDirect ? `AND remaining_halalas >= ? AND paid_halalas + ? <= approved_halalas
                   AND employee_id = ? AND remaining_halalas = ? AND paid_halalas = ?
                   AND approved_halalas = ? AND payment_status = ?
                   AND NOT EXISTS (SELECT 1 FROM json_each(?) j WHERE NOT EXISTS (
                     SELECT 1 FROM salary_advance_installments i WHERE i.salon_id = salary_advances.salon_id
                       AND i.advance_id = salary_advances.id AND i.payroll_month = ? AND i.status = 'scheduled'
                       AND i.id = json_extract(j.value, '$[0]') AND i.amount_halalas = json_extract(j.value, '$[1]')))
                   AND (SELECT COALESCE(SUM(amount_halalas),0) FROM salary_advance_installments
                     WHERE salon_id=? AND advance_id=? AND payroll_month=? AND status='scheduled') = ?` : ''}
                 AND EXISTS (
                   SELECT 1
                     FROM payroll_entries pe
                    WHERE pe.salon_id = ?
                      AND pe.id = ?
                      AND pe.status = 'paid'
                 )`,
        params: [
          amount,
          amount,
          amount,
          now,
          salonId,
          installment.advance_id,
          salonId,
          installment.advance_id,
          existing.payroll_month,
          ...(options.atomicDirect ? [amount, amount, existing.employee_id, installment.parent_remaining, installment.parent_paid, installment.parent_approved, installment.parent_status, installment.installment_identity, existing.payroll_month, salonId, installment.advance_id, existing.payroll_month, amount] : []),
          salonId,
          existing.id,
        ],
      },
      {
        expectedChanges: Number(installment.installment_count),
        sql: `UPDATE salary_advance_installments
                 SET status = 'deducted',
                     payroll_entry_id = ?,
                     deducted_at = ?,
                     updated_at = ?
               WHERE salon_id = ?
                 AND advance_id = ?
                 AND payroll_month = ?
                 AND status = 'scheduled'
                 AND EXISTS (
                   SELECT 1
                     FROM payroll_entries pe
                    WHERE pe.salon_id = ?
                      AND pe.id = ?
                      AND pe.status = 'paid'
                 )`,
        params: [
          existing.id,
          now,
          now,
          salonId,
          installment.advance_id,
          existing.payroll_month,
          salonId,
          existing.id,
        ],
      }
    );
  }

  statements.push(...obligationStatements);
  return statements;
}

export async function markPayrollEntryPaid(db, salonId, id, actor = {}, options = {}) {
  const existing = await getPayrollEntry(db, salonId, id);
  let paymentEntry = existing;
  if (options.historicalPayment !== undefined && ['approved', 'paid'].includes(cleanText(existing.status))) {
    const approval = parseJsonArray(existing.audit_log_json)
      .findLast((event) => ['approved', 'late_approval_recorded', 'reopened'].includes(event?.action));
    if (approval?.action === 'late_approval_recorded') {
      const snapshot = await latestPayrollApprovalSnapshot(db, salonId, existing.id);
      const marker = parseJsonObject(snapshot?.entry_snapshot_json)?.late_approval_record;
      const amount = snapshot?.approved_net_halalas;
      if (!marker || !Number.isSafeInteger(amount) || amount < 0 ||
          amount !== approval.approvedNetHalalas || amount !== marker.approved_net_halalas ||
          marker.recorded_at !== approval.at ||
          marker.effective_approval_date !== approval.effectiveApprovalDate ||
          payrollApprovalDateKey(snapshot.approved_at) !== approval.effectiveApprovalDate ||
          payrollApprovalDateKey(existing.approved_at) !== approval.effectiveApprovalDate) {
        throw new AppError(409, 'core_payroll:historical_payment_amount_mismatch');
      }
      paymentEntry = { ...existing, net_salary_halalas: amount };
    }
  }
  const historical = options.historicalPayment === undefined
    ? null
    : validateHistoricalPayment(options.historicalPayment, paymentEntry, payrollRiyadhTodayKey());
  if (cleanText(existing.status) === 'paid') {
    if (historical && !matchesHistoricalPayment(parseJsonArray(existing.audit_log_json), historical)) {
      throw new AppError(409, 'core_payroll:historical_payment_already_recorded');
    }
    return existing;
  }
  if (cleanText(existing.status) !== 'approved') throw new AppError(409, 'core_payroll:not_approved');
  await assertPayrollApprovalReady(
    db,
    salonId,
    existing,
    {
      validateCanonicalPolicy: false,
    }
  );
  const snapshot = await latestPayrollApprovalSnapshot(db, salonId, existing.id);
  const now = nowIso();
  const paymentStatements = await buildPayrollPaymentStatements(db, salonId, existing, actor, now, historical, { atomicDirect: true });
  // Compare the complete reviewed row before any payment side effects.
  const rowGuard = buildPayrollApprovalRowGuard(existing, ['approved']);
  paymentStatements[0].sql += ` AND ${rowGuard.sql}`;
  paymentStatements[0].params.push(...rowGuard.params);
  const statements = [];
  const guardIds = [];
  const appendChecked = (statement) => {
    statements.push(statement);
    const guardId = generatedId('payroll_standard_payment_step');
    guardIds.push(guardId);
    const assertion = buildPayrollApprovalTransactionAssertion(salonId, existing.id, guardId);
    if (statement.expectedChanges !== undefined) {
      assertion.sql = assertion.sql.replace('changes() = 1', 'changes() = ?');
      assertion.params.push(statement.expectedChanges);
    }
    statements.push(assertion);
  };
  if (!snapshot) {
    appendChecked(await buildApprovalSnapshotStatement(db, salonId, existing, actor, optionalText(existing.approved_at) || now));
  }
  for (const statement of paymentStatements) appendChecked(statement);

  const guardId = generatedId('payroll_standard_payment_installment_guard');
  guardIds.push(guardId);
  statements.push({
    sql: `INSERT INTO payroll_approval_transaction_guards
            (id,salon_id,payroll_entry_id,transition_matches)
          VALUES (?,?,?,CASE WHEN NOT EXISTS (
            SELECT 1 FROM salary_advance_installments i JOIN salary_advances a
              ON a.salon_id=i.salon_id AND a.id=i.advance_id
            WHERE i.salon_id=? AND a.employee_id=? AND i.payroll_month=? AND i.status='scheduled'
          ) AND NOT EXISTS (
            SELECT 1 FROM employee_payroll_obligation_installments i JOIN employee_payroll_obligations o
              ON o.salon_id=i.salon_id AND o.id=i.obligation_id
            WHERE i.salon_id=? AND o.employee_id=? AND i.target_payroll_month=? AND i.status='scheduled'
          ) THEN 1 ELSE 0 END)`,
    params: [guardId,salonId,existing.id,salonId,existing.employee_id,existing.payroll_month,
      salonId,existing.employee_id,existing.payroll_month],
  });
  statements.push(buildPayrollApprovalTransactionCleanup(salonId, existing.id, guardIds));
  await dbBatch(db, statements);

  const paidEntry = await getPayrollEntry(db, salonId, existing.id);
  if (cleanText(paidEntry.status) !== 'paid') {
    throw new AppError(409, 'core_payroll:payment_concurrent_mutation');
  }

  if (historical && !matchesHistoricalPayment(parseJsonArray(paidEntry.audit_log_json), historical)) {
    throw new AppError(409, 'core_payroll:historical_payment_already_recorded');
  }

  return paidEntry;
}


export async function reversePayrollEntryPayment(
  db,
  salonId,
  id,
  data = {},
  actor = {}
) {
  const existing = await getPayrollEntry(db, salonId, id);
  const currentStatus = cleanText(existing.status);

  if (currentStatus === 'approved') return existing;
  if (currentStatus !== 'paid') {
    throw new AppError(409, 'core_payroll:not_paid');
  }

  const reason = cleanText(data.reason);
  if (!reason) {
    throw new AppError(400, 'core_payroll:payment_reversal_reason_required');
  }

  const now = nowIso();

  const installments = await dbAll(
    db,
    `SELECT
       advance_id,
       SUM(amount_halalas) AS amount_halalas, COUNT(*) AS installment_count
     FROM salary_advance_installments
    WHERE salon_id = ?
      AND payroll_entry_id = ?
      AND payroll_month = ?
      AND status = 'deducted'
    GROUP BY advance_id`,
    [salonId, existing.id, existing.payroll_month]
  );

  const obligationStatements =
    await payrollObligationPaymentReversalStatements(
      db,
      salonId,
      existing,
      now,
      { requirePayrollApproved: true }
    );

  const auditLog = appendAuditEntry(existing, {
    action: 'payment_reversed',
    byUid: optionalText(actor.uid) || null,
    byEmail: optionalText(actor.email) || null,
    at: now,
    reason,
    previousPaidAt: optionalText(existing.paid_at) || null,
    previousPaidByUid: optionalText(existing.paid_by_uid) || null,
  });

  const statements = [
    {
      sql: `UPDATE payroll_entries
               SET status = 'approved',
                   paid_at = NULL,
                   paid_by_uid = NULL,
                   audit_log_json = ?,
                   updated_at = ?
             WHERE salon_id = ?
               AND id = ?
               AND status = 'paid'`,
      params: [
        auditLog,
        now,
        salonId,
        existing.id,
      ],
    },
  ];

  const rowGuard = buildPayrollApprovalRowGuard(existing, ['paid']);
  statements[0].sql += ` AND ${rowGuard.sql}`;
  statements[0].params.push(...rowGuard.params);

  for (const installment of installments) {
    const amount = Math.max(0, Number(installment.amount_halalas || 0));

    statements.push({
      sql: `UPDATE salary_advances
               SET paid_halalas = MAX(0, paid_halalas - ?),
                   remaining_halalas =
                     MIN(approved_halalas, remaining_halalas + ?),
                   payment_status = CASE
                     WHEN paid_halalas <= ? THEN 'paid'
                     ELSE 'partially_repaid'
                   END,
                   updated_at = ?
             WHERE salon_id = ?
               AND id = ?
               AND EXISTS (
                 SELECT 1
                   FROM salary_advance_installments sai
                  WHERE sai.salon_id = ?
                    AND sai.advance_id = ?
                    AND sai.payroll_entry_id = ?
                    AND sai.payroll_month = ?
                    AND sai.status = 'deducted'
               )
               AND (SELECT SUM(amount_halalas) FROM salary_advance_installments
                     WHERE salon_id = ? AND advance_id = ? AND payroll_entry_id = ?
                       AND payroll_month = ? AND status = 'deducted') IS ?
               AND EXISTS (
                 SELECT 1
                   FROM payroll_entries pe
                  WHERE pe.salon_id = ?
                    AND pe.id = ?
                    AND pe.status = 'approved'
               )`,
      params: [
        amount,
        amount,
        amount,
        now,
        salonId,
        installment.advance_id,
        salonId,
        installment.advance_id,
        existing.id,
        existing.payroll_month,
        salonId, installment.advance_id, existing.id, existing.payroll_month, amount,
        salonId,
        existing.id,
      ],
    });
  }

  statements.push({
    expectedChanges: installments.reduce((sum, row) => sum + Number(row.installment_count), 0),
    sql: `UPDATE salary_advance_installments
             SET status = 'scheduled',
                 deducted_at = NULL,
                 updated_at = ?
           WHERE salon_id = ?
             AND payroll_entry_id = ?
             AND payroll_month = ?
             AND status = 'deducted'
             AND EXISTS (
               SELECT 1
                 FROM payroll_entries pe
                WHERE pe.salon_id = ?
                  AND pe.id = ?
                  AND pe.status = 'approved'
             )`,
    params: [
      now,
      salonId,
      existing.id,
      existing.payroll_month,
      salonId,
      existing.id,
    ],
  });

  statements.push(...obligationStatements);

  const checked = [];
  const guardIds = [];
  for (const statement of statements) {
    checked.push(statement);
    const guardId = generatedId('payroll_reversal_step');
    guardIds.push(guardId);
    const assertion = buildPayrollApprovalTransactionAssertion(salonId, existing.id, guardId);
    if (statement.expectedChanges !== undefined) {
      assertion.sql = assertion.sql.replace('changes() = 1', 'changes() = ?');
      assertion.params.push(statement.expectedChanges);
    }
    checked.push(assertion);
  }
  const guardId = generatedId('payroll_reversal_completion');
  guardIds.push(guardId);
  checked.push({
    sql: `INSERT INTO payroll_approval_transaction_guards
      (id,salon_id,payroll_entry_id,transition_matches)
      VALUES (?,?,?,CASE WHEN NOT EXISTS (
        SELECT 1 FROM salary_advance_installments WHERE salon_id=? AND payroll_entry_id=?
          AND payroll_month=? AND status='deducted'
      ) AND NOT EXISTS (
        SELECT 1 FROM employee_payroll_obligation_installments WHERE salon_id=?
          AND applied_payroll_entry_id=? AND status='applied'
      ) THEN 1 ELSE 0 END)`,
    params: [guardId,salonId,existing.id,salonId,existing.id,existing.payroll_month,salonId,existing.id],
  });
  checked.push(buildPayrollApprovalTransactionCleanup(salonId, existing.id, guardIds));
  await dbBatch(db, checked);

  const approvedEntry = await getPayrollEntry(db, salonId, existing.id);
  if (cleanText(approvedEntry.status) !== 'approved') {
    throw new AppError(
      409,
      'core_payroll:payment_reversal_concurrent_mutation'
    );
  }

  const staleDeductedAdvance = await dbFirst(
    db,
    `SELECT id
       FROM salary_advance_installments
      WHERE salon_id = ?
        AND payroll_entry_id = ?
        AND payroll_month = ?
        AND status = 'deducted'
      LIMIT 1`,
    [salonId, existing.id, existing.payroll_month]
  );
  if (staleDeductedAdvance) {
    throw new AppError(
      409,
      'core_payroll:payment_reversal_advance_incomplete'
    );
  }

  const staleAppliedObligation = await dbFirst(
    db,
    `SELECT id
       FROM employee_payroll_obligation_installments
      WHERE salon_id = ?
        AND applied_payroll_entry_id = ?
        AND status = 'applied'
      LIMIT 1`,
    [salonId, existing.id]
  );
  if (staleAppliedObligation) {
    throw new AppError(
      409,
      'core_payroll:payment_reversal_obligation_incomplete'
    );
  }

  return approvedEntry;
}
