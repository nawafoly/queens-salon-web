// CORE D1 ONLY. Audited correction of a specific service's historical staff
// attribution. This must never write to payments, income or invoices.
import { cleanText, dbAll, dbBatch, dbFirst, nowIso, requiredId } from '../d1.js';
import { AppError } from '../errors.js';
import { auditInsertWhenPreviousUpdateChanged } from './audit.js';
import { loadTargetIdentityIndex, resolveTargetEmployeeId } from './employee-targets.js';
import { prepareDraftTargetSummaryTransfer } from './booking-item-target-reconciliation.js';

// Read-only picker data for one historical service. The same employment-date
// rule is enforced again by the audited correction write below. Do not filter
// by *current* service specialties: assignments may have changed since the
// service was delivered.
export async function listBookingItemStaffCorrectionCandidates(db, salonId, bookingIdValue, itemIdValue) {
  const bookingId = requiredId(bookingIdValue, 'bookingId');
  const itemId = requiredId(itemIdValue, 'bookingItemId');
  const booking = await dbFirst(db,
    'SELECT booking_date, status, deleted_at FROM bookings WHERE salon_id = ? AND id = ? LIMIT 1',
    [salonId, bookingId]);
  if (!booking || booking.deleted_at) throw new AppError(404, 'core_booking:not_found');
  if (cleanText(booking.status).toLowerCase() !== 'completed') {
    throw new AppError(409, 'core_booking_item:completed_booking_required');
  }
  const item = await dbFirst(db,
    'SELECT booking_date FROM booking_items WHERE salon_id = ? AND booking_id = ? AND id = ? LIMIT 1',
    [salonId, bookingId, itemId]);
  if (!item) throw new AppError(404, 'core_booking_item:not_found');

  const serviceDate = cleanText(item.booking_date) || cleanText(booking.booking_date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(serviceDate)) {
    throw new AppError(409, 'core_booking_item:service_date_requires_review');
  }

  const rows = await dbAll(db,
    `SELECT DISTINCT s.id, s.name
       FROM staff s
       JOIN employee_employment e
         ON e.salon_id = s.salon_id AND e.employee_id = s.id
      WHERE s.salon_id = ?
        AND e.start_date IS NOT NULL AND TRIM(e.start_date) <> ''
        AND e.start_date <= ?
        AND (e.end_date IS NULL OR TRIM(e.end_date) = '' OR e.end_date >= ?)
      ORDER BY s.name, s.id`,
    [salonId, serviceDate, serviceDate]);

  let excludedLegacyIdentityCount = 0;
  const candidates = [];
  for (const row of rows) {
    const id = cleanText(row.id);
    const name = cleanText(row.name);
    if (!id || !name) continue;
    try {
      if (requiredId(id, 'staffId') !== id) {
        excludedLegacyIdentityCount += 1;
        continue;
      }
    } catch {
      excludedLegacyIdentityCount += 1;
      continue;
    }
    candidates.push({ id, name });
  }

  return { serviceDate, candidates, excludedLegacyIdentityCount };
}

export async function correctCompletedBookingItemStaff(db, salonId, bookingIdValue, data = {}, actor = {}) {
  const bookingId = requiredId(bookingIdValue, 'bookingId');
  const itemId = requiredId(data.bookingItemId, 'bookingItemId');
  const requestedStaffId = cleanText(data.staffId);
  const nextStaffId = requiredId(data.staffId, 'staffId');
  // requiredId decodes legacy percent-escaped IDs. Never silently redirect
  // a human historical correction to a different physical staff record.
  if (requestedStaffId !== nextStaffId) {
    throw new AppError(409, 'core_booking_item:noncanonical_staff_identity_requires_review');
  }
  const reason = cleanText(data.reason);
  const expectedStaffId = data.expectedStaffId == null ? '' : cleanText(data.expectedStaffId);

  if (!Object.hasOwn(data, 'expectedStaffId')) {
    throw new AppError(400, 'core_booking_item:expected_staff_required');
  }
  if (reason.length < 10 || reason.length > 1000) {
    throw new AppError(400, 'core_booking_item:correction_reason_required');
  }
  if (!cleanText(actor.uid) || !cleanText(actor.userId)) {
    throw new AppError(403, 'core_booking_item:authenticated_actor_required');
  }

  const booking = await dbFirst(db,
    'SELECT id, public_id, booking_date, status, deleted_at, completed_at FROM bookings WHERE salon_id = ? AND id = ? LIMIT 1',
    [salonId, bookingId]);
  if (!booking || booking.deleted_at) throw new AppError(404, 'core_booking:not_found');
  if (cleanText(booking.status).toLowerCase() !== 'completed') {
    throw new AppError(409, 'core_booking_item:completed_booking_required');
  }

  const item = await dbFirst(db,
    'SELECT id, booking_id, staff_id, service_id, service_name_snapshot, booking_date FROM booking_items WHERE salon_id = ? AND booking_id = ? AND id = ? LIMIT 1',
    [salonId, bookingId, itemId]);
  if (!item) throw new AppError(404, 'core_booking_item:not_found');

  const previousStaffId = cleanText(item.staff_id);
  if (previousStaffId === nextStaffId) return { bookingId, bookingItemId: itemId, staffId: nextStaffId, unchanged: true };
  if (previousStaffId !== expectedStaffId) {
    throw new AppError(409, 'core_booking_item:concurrent_staff_change');
  }

  const target = await dbFirst(db,
    'SELECT id, name FROM staff WHERE salon_id = ? AND id = ? LIMIT 1',
    [salonId, nextStaffId]);
  if (!target) throw new AppError(404, 'core_booking_item:target_staff_not_found');

  const workDate = cleanText(item.booking_date) || cleanText(booking.booking_date);
  const employment = await dbFirst(db,
    'SELECT start_date, end_date FROM employee_employment WHERE salon_id = ? AND employee_id = ? LIMIT 1',
    [salonId, nextStaffId]);
  // No invented historical eligibility: require the canonical HR employment
  // period to include the date when this service was actually delivered.
  if (!employment || !cleanText(employment.start_date) || workDate < cleanText(employment.start_date) ||
      (cleanText(employment.end_date) && workDate > cleanText(employment.end_date))) {
    throw new AppError(409, 'core_booking_item:target_not_employed_on_service_date');
  }

  // Historical specialist attribution can change an already closed day's
  // specialist KPI/read models even when the money ledger stays immutable.
  const closedDay = await dbFirst(db,
    'SELECT id FROM day_audit_closings WHERE salon_id = ? AND audit_date = ? LIMIT 1',
    [salonId, workDate]);
  if (closedDay) throw new AppError(409, 'core_booking_item:closed_financial_day_requires_review');

  // Employee targets are an independent financial performance read model.
  // A historical reassignment with an existing attributed ledger needs its
  // own atomic target reconciliation workflow; never leave stale bonuses.
  // Reconcile only the exact service's canonical target attribution. Other
  // services in the same booking must retain their independently owned rows.
  const targetRows = await dbAll(db,
    'SELECT id, employee_id, transaction_type, source_reference, eligible_amount, payroll_period_id FROM employee_target_ledger WHERE salon_id = ? AND booking_id = ? AND booking_item_id = ? LIMIT 3',
    [salonId, bookingId, itemId]);
  const targetRow = targetRows.length === 1 ? targetRows[0] : null;
  if (targetRows.length > 1 || (targetRow && (
    cleanText(targetRow.employee_id) !== previousStaffId ||
    cleanText(targetRow.transaction_type) !== 'service_completed' ||
    cleanText(targetRow.source_reference) !== `service:${itemId}`
  ))) {
    throw new AppError(409, 'core_booking_item:target_ledger_reconciliation_required');
  }

  // Even an open bonus snapshot can be embedded in a draft payroll entry.
  // Do not silently rewrite its source ledger and leave a stale entitlement.
  const identityIndex = await loadTargetIdentityIndex(db, salonId);
  const canonicalPreviousStaffId = resolveTargetEmployeeId(identityIndex, previousStaffId);
  const canonicalNextStaffId = resolveTargetEmployeeId(identityIndex, nextStaffId);
  // Historical staff IDs may be aliases of the employee profile owning the
  // bonus snapshot. Always guard both identities, not just booking item IDs.
  const targetEmployeeIds = [...new Set([
    previousStaffId, nextStaffId, canonicalPreviousStaffId, canonicalNextStaffId,
  ].filter(Boolean))];
  const targetEmployeePlaceholders = targetEmployeeIds.map(() => '?').join(', ');
  const targetSummaryGuard = `NOT EXISTS (
    SELECT 1 FROM employee_target_period_summaries
    WHERE salon_id = ? AND employee_id IN (${targetEmployeePlaceholders})
      AND period_start <= ? AND period_end >= ?)`;
  const targetSummary = await dbFirst(db,
    `SELECT id FROM employee_target_period_summaries
      WHERE salon_id = ? AND employee_id IN (${targetEmployeePlaceholders})
        AND period_start <= ? AND period_end >= ? LIMIT 1`,
    [salonId, ...targetEmployeeIds, workDate, workDate]);
  const summaryTransfer = targetSummary
    ? await prepareDraftTargetSummaryTransfer(db, salonId, {
        workDate, itemId, serviceId: item.service_id, targetRow,
        previousStaffId, nextStaffId, canonicalPreviousStaffId,
        canonicalNextStaffId, targetEmployeeIds,
      })
    : { snapshots: [], statements: [], atomicGuard: '', atomicGuardParams: [] };
  if (targetSummary && !summaryTransfer.snapshots.length) {
    throw new AppError(409, 'core_booking_item:target_summary_requires_review');
  }

  const payrollMonth = workDate.slice(0, 7);
  const lockedPayroll = await dbFirst(db,
    `SELECT id FROM payroll_entries
      WHERE salon_id = ? AND payroll_month = ?
        AND employee_id IN (?, ?)
        AND LOWER(COALESCE(status, 'draft')) IN ('approved', 'paid')
      LIMIT 1`,
    [salonId, payrollMonth, previousStaffId, nextStaffId]);
  if (lockedPayroll) {
    throw new AppError(409, 'core_booking_item:approved_payroll_requires_review');
  }

  const now = nowIso();
  const targetSnapshotGuard = summaryTransfer.snapshots.length
    ? summaryTransfer.atomicGuard
    : `AND ${targetSummaryGuard}`;
  const targetSnapshotParams = summaryTransfer.snapshots.length
    ? summaryTransfer.atomicGuardParams
    : [salonId, ...targetEmployeeIds, workDate, workDate];
  const targetLedgerGuard = targetRow
    ? `AND EXISTS (SELECT 1 FROM employee_target_ledger
         WHERE salon_id = ? AND id = ? AND booking_id = ? AND booking_item_id = ?
           AND employee_id = ? AND transaction_type = 'service_completed'
           AND source_reference = ?)
       AND NOT EXISTS (SELECT 1 FROM employee_target_ledger
         WHERE salon_id = ? AND booking_id = ? AND booking_item_id = ? AND id <> ?)`
    : `AND NOT EXISTS (SELECT 1 FROM employee_target_ledger
         WHERE salon_id = ? AND booking_id = ? AND booking_item_id = ?)`;
  const targetLedgerParams = targetRow
    ? [salonId, targetRow.id, bookingId, itemId, previousStaffId, `service:${itemId}`,
       salonId, bookingId, itemId, targetRow.id]
    : [salonId, bookingId, itemId];
  const update = {
    sql: `UPDATE booking_items
         SET staff_id = ?
         WHERE salon_id = ? AND booking_id = ? AND id = ?
           AND COALESCE(staff_id, '') = ?
           AND NOT EXISTS (SELECT 1 FROM day_audit_closings
             WHERE salon_id = ? AND audit_date = ?)
           ${targetLedgerGuard}
           ${targetSnapshotGuard}
           -- Recheck the payroll lock in the same atomic UPDATE, not solely
           -- in the earlier read. A concurrent payroll approval must win.
           AND NOT EXISTS (SELECT 1 FROM payroll_entries
             WHERE salon_id = ? AND payroll_month = ?
               AND employee_id IN (?, ?)
               AND LOWER(COALESCE(status, 'draft')) IN ('approved', 'paid'))
           AND EXISTS (SELECT 1 FROM bookings
              WHERE salon_id = ? AND id = ? AND deleted_at IS NULL
              AND LOWER(status) = 'completed')`,
    params: [nextStaffId, salonId, bookingId, itemId, expectedStaffId, salonId, workDate,
      ...targetLedgerParams, ...targetSnapshotParams,
      salonId, payrollMonth, previousStaffId, nextStaffId, salonId, bookingId],
  };
  const audit = auditInsertWhenPreviousUpdateChanged(salonId, {
    action: 'booking_item_staff_attribution_corrected',
    entityType: 'booking_item',
    entityId: itemId,
    description: reason,
    source: 'core-booking-attribution',
    before: { bookingId, itemId, staffId: previousStaffId, serviceId: item.service_id, serviceName: item.service_name_snapshot, serviceDate: workDate },
    after: { bookingId, itemId, staffId: nextStaffId, staffName: target.name, serviceDate: workDate },
    meta: { reason, parentBookingStatus: 'completed', financialLedgerChanged: false,
      targetLedgerReconciled: Boolean(targetRow), targetLedgerId: targetRow?.id || null,
      targetEligibleAmount: targetRow?.eligible_amount ?? null,
      targetSummaryTransfer: summaryTransfer.snapshots },
  }, actor).statement;
  // D1 batch executes these statements in one transaction. Recheck the
  // booking-item change inside the ledger UPDATE, keeping a racing stale
  // assignment from reattributing targets.
  const ledgerUpdate = targetRow ? {
    sql: `UPDATE employee_target_ledger
      SET employee_id = ?,
          details_json = json_set(CASE WHEN json_valid(details_json) THEN details_json ELSE '{}' END,
            '$.rawEmployeeId', ?, '$.bookingItemStaffId', ?),
          updated_at = ?
      WHERE salon_id = ? AND id = ? AND booking_id = ? AND booking_item_id = ?
        AND employee_id = ? AND transaction_type = 'service_completed'
        AND source_reference = ?
        AND EXISTS (SELECT 1 FROM booking_items
          WHERE salon_id = ? AND booking_id = ? AND id = ? AND staff_id = ?)`,
    params: [nextStaffId, nextStaffId, nextStaffId, now,
      salonId, targetRow.id, bookingId, itemId, previousStaffId, `service:${itemId}`,
      salonId, bookingId, itemId, nextStaffId],
  } : null;
  // The audit must immediately follow the guarded booking UPDATE: it uses
  // SQLite changes() to avoid logging failed CAS attempts. When a summary
  // transfer exists, assert the following ledger UPDATE inside the same D1
  // transaction *before* touching either snapshot. A racing day close or
  // payroll approval then aborts and rolls back the entire batch.
  const assertTransferredLedger = {
    sql: "SELECT CASE WHEN changes() = 1 THEN 1 ELSE json_extract('INVALID_LEDGER_TRANSFER', '$.value') END AS asserted",
    params: [],
  };
  const assertChangedItem = {
    sql: "SELECT CASE WHEN changes() = 1 THEN 1 ELSE json_extract('INVALID_STAFF_CAS', '$.value') END AS asserted",
    params: [],
  };
  const assertWrittenAudit = {
    sql: "SELECT CASE WHEN changes() = 1 THEN 1 ELSE json_extract('INVALID_STAFF_AUDIT', '$.value') END AS asserted",
    params: [],
  };

  const statements = [
    update,
    assertChangedItem,
    audit,
    assertWrittenAudit,
    ...(ledgerUpdate ? [
      ledgerUpdate,
      assertTransferredLedger,
      ...summaryTransfer.statements,
    ] : []),
  ];

  try {
    await dbBatch(db, statements);
  } catch (error) {
    if (/malformed JSON/i.test(cleanText(error?.message))) {
      throw new AppError(409, 'core_booking_item:concurrent_staff_change');
    }
    throw error;
  }
  return { bookingId, bookingItemId: itemId, staffId: nextStaffId, staffName: target.name,
    targetLedgerReconciled: Boolean(ledgerUpdate),
    targetSummariesReconciled: summaryTransfer.snapshots.length,
    unchanged: false, correctedAt: now };
}
