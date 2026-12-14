// CORE D1 ONLY — operational booking authorization revocation.
// Does not cancel appointments, attendance, payroll or compensation.
// Callers must enforce administrative authorization before invoking this method.

import {
  cleanText,
  dbAll,
  dbFirst,
  nowIso,
  requiredId,
} from '../d1.js';

import { AppError } from '../errors.js';

export async function revokeOvertimeBookingAuthorization(
  db,
  salonId,
  idValue,
  input = {},
  actor = {}
) {
  const requestId = requiredId(idValue, 'requestId');
  const actorUid = cleanText(actor.uid);
  const reason = cleanText(input.reason ?? input.note);

  if (!actorUid) {
    throw new AppError(
      403,
      'core_overtime:booking_revocation_actor_required'
    );
  }

  if (reason.length < 3 || reason.length > 1000) {
    throw new AppError(
      400,
      'core_overtime:booking_revocation_reason_required'
    );
  }

  const existing = await dbFirst(
    db,
    `SELECT *
       FROM employee_overtime_booking_revocations
      WHERE salon_id = ? AND request_id = ?
      LIMIT 1`,
    [salonId, requestId]
  );

  if (existing) {
    return {
      revocation: existing,
      idempotent: true,
    };
  }

  const rows = await dbAll(
    db,
    `INSERT INTO employee_overtime_booking_revocations (
       salon_id,
       overtime_record_id,
       request_id,
       employee_id,
       date_key,
       reason,
       revoked_by_uid,
       revoked_at
     )
     SELECT overtime.salon_id,
            overtime.id,
            overtime.request_id,
            overtime.employee_id,
            overtime.date_key,
            ?, ?, ?
       FROM employee_overtime_records overtime
       JOIN employee_requests request
         ON request.salon_id = overtime.salon_id
        AND request.id = overtime.request_id
        AND request.employee_id = overtime.employee_id
      WHERE overtime.salon_id = ?
        AND overtime.request_id = ?
        AND request.request_type = 'overtime'
        AND request.status = 'completed'
        AND request.execution_status = 'completed'
        AND request.source_reference_type = 'overtime'
        AND request.source_reference_id = overtime.id
     ON CONFLICT(salon_id, overtime_record_id)
     DO NOTHING
     RETURNING *`,
    [reason, actorUid, nowIso(), salonId, requestId]
  );

  if (rows.length === 1) {
    return {
      revocation: rows[0],
      idempotent: false,
    };
  }

  const concurrent = await dbFirst(
    db,
    `SELECT *
       FROM employee_overtime_booking_revocations
      WHERE salon_id = ? AND request_id = ?
      LIMIT 1`,
    [salonId, requestId]
  );

  if (concurrent) {
    return {
      revocation: concurrent,
      idempotent: true,
    };
  }

  throw new AppError(
    409,
    'core_overtime:booking_revocation_requires_completed_request'
  );
}


export async function getOvertimeBookingRevocation(
  db,
  salonId,
  idValue
) {
  const requestId = requiredId(idValue, 'requestId');

  return await dbFirst(
    db,
    `SELECT *
       FROM employee_overtime_booking_revocations
      WHERE salon_id = ?
        AND request_id = ?
      LIMIT 1`,
    [salonId, requestId]
  ) || null;
}
