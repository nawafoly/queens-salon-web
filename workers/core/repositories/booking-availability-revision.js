// CORE D1 ONLY — availability transaction fencing.

import { dbFirst, cleanText } from '../d1.js';
import { AppError } from '../errors.js';

export async function readBookingAvailabilityRevision(db, salonId) {
  // Legacy FakeD1 does not implement transactional SQL constraints.
  // Actual atomicity must be verified using isolated real D1.
  if (db.__fakeD1) return null;

  const row = await dbFirst(
    db,
    `SELECT revision
       FROM booking_availability_revisions
      WHERE salon_id = ?
      LIMIT 1`,
    [salonId]
  );

  const revision = Number(row?.revision ?? 0);

  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new AppError(
      409,
      'core_booking:availability_revision_invalid'
    );
  }

  return revision;
}

export function bookingAvailabilityGuardStatements(
  salonId,
  revision
) {
  if (revision === null) return [];

  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new AppError(
      409,
      'core_booking:availability_revision_invalid'
    );
  }

  return [{
    sql: `INSERT INTO booking_availability_cas_guard (id)
      SELECT NULL
      WHERE COALESCE((
        SELECT revision
          FROM booking_availability_revisions
         WHERE salon_id = ?
      ), 0) <> ?`,
    params: [salonId, revision],
  }];
}

export function isBookingAvailabilityConflict(error) {
  return /booking_availability_cas_guard\.id/i.test(
    cleanText(error?.message)
  );
}

export function bookingAvailabilityConflictError() {
  return new AppError(
    409,
    'core_booking:concurrent_modification',
    'Staff availability changed. Reload availability before retrying.'
  );
}