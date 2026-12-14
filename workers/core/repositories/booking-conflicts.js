// CORE D1 ONLY.
// Read-only operational review of existing bookings.

import {
  cleanText,
  dbAll,
  validDate,
} from '../d1.js';

import { AppError } from '../errors.js';

import {
  resolveStaffBookingDay,
  staffCanPerformService,
} from './booking-staff-policy.js';

import {
  getStaff,
  staffIsActive,
} from './staff.js';

import {
  resolveOperationalStaffBookingRange,
} from './booking-item-operational-staff.js';

import {
  readBookingAvailabilityRevision,
} from './booking-availability-revision.js';

export async function listBookingAvailabilityConflicts(
  db,
  salonId,
  query = {}
) {
  const date = validDate(query.date, 'date');
  const calendarDate = new Date(date + 'T00:00:00.000Z');

  if (
    !Number.isFinite(calendarDate.getTime()) ||
    calendarDate.toISOString().slice(0, 10) !== date
  ) {
    throw new AppError(400, 'core_validation:invalid_date');
  }

  const cursor = cleanText(query.cursor);

  const requestedLimit = Number(query.limit ?? 100);

  if (
    !Number.isSafeInteger(requestedLimit) ||
    requestedLimit < 1 ||
    requestedLimit > 200
  ) {
    throw new AppError(
      400,
      'core_booking:invalid_conflict_review_limit'
    );
  }

  const revision =
    await readBookingAvailabilityRevision(
      db, salonId
    );


  if (query.availabilityRevision != null) {
    const expectedRevision = Number(query.availabilityRevision);

    if (
      !Number.isSafeInteger(expectedRevision) ||
      expectedRevision < 0
    ) {
      throw new AppError(
        400,
        'core_booking:invalid_availability_revision'
      );
    }

    if (expectedRevision !== revision) {
      throw new AppError(
        409,
        'core_booking:concurrent_modification',
        'Availability changed between conflict review pages.'
      );
    }
  }

  const loadPage = () => dbAll(
    db,
    `SELECT
       b.id AS booking_id,
       b.public_id,
       b.status AS booking_status,
       b.buffer_min,
       bi.id AS booking_item_id,
       bi.service_id,
       bi.service_name_snapshot,
       COALESCE(
         NULLIF(TRIM(bi.staff_id), ''),
         b.staff_id
       ) AS staff_id,
       COALESCE(
         NULLIF(TRIM(bi.booking_date), ''),
         b.booking_date
       ) AS booking_date,
       COALESCE(
         bi.start_time, b.start_time
       ) AS start_time,
       COALESCE(
         bi.end_time, b.end_time
       ) AS end_time
     FROM booking_items bi
     JOIN bookings b
       ON b.id = bi.booking_id
      AND b.salon_id = bi.salon_id
     WHERE bi.salon_id = ?
       AND b.deleted_at IS NULL
       AND b.completed_at IS NULL
       AND LOWER(b.status) IN ('confirmed', 'booked')
       AND COALESCE(
         NULLIF(TRIM(bi.booking_date), ''),
         b.booking_date
       ) = ?
       AND bi.id > ?
     ORDER BY bi.id
     LIMIT ?`,
    [
      salonId,
      date,
      cursor,
      requestedLimit + 1,
    ]
  );

  const rows = await loadPage();

  const hasMore = rows.length > requestedLimit;

  const page = rows.slice(0, requestedLimit);

  const conflicts = [];
  const staffCache = new Map();
  const serviceCache = new Map();

  function addConflict(row, reason, source) {
    conflicts.push({
      bookingId: row.booking_id,
      publicId: row.public_id ?? null,
      bookingItemId: row.booking_item_id,
      serviceId: row.service_id,
      serviceName: row.service_name_snapshot,
      staffId: row.staff_id || null,
      bookingDate: row.booking_date,
      startTime: row.start_time,
      endTime: row.end_time,
      bufferMin: Number(row.buffer_min ?? 0),
      bookingStatus: row.booking_status,
      reason,
      source,
      requiresReview: true,
    });
  }

  for (const row of page) {
    const staffId = cleanText(row.staff_id);

    if (!staffId) {
      addConflict(
        row,
        'staff_unassigned',
        'booking_items'
      );
      continue;
    }

    if (!staffCache.has(staffId)) {
      staffCache.set(
        staffId,
        await getStaff(db, salonId, staffId)
      );
    }

    const staff = staffCache.get(staffId);

    if (!staffIsActive(staff)) {
      addConflict(
        row,
        'staff_inactive',
        'staff'
      );
      continue;
    }

    let range;

    try {
      range = resolveOperationalStaffBookingRange(
        row, row
      );
    } catch (error) {
      if (![
        'core_booking_item:service_schedule_requires_review',
        'core_validation:invalid_time',
      ].includes(error?.code)) {
        throw error;
      }

      addConflict(
        row,
        'service_schedule_requires_review',
        'booking_items'
      );

      continue;
    }

    const day = await resolveStaffBookingDay(
      db,
      salonId,
      staff,
      row.booking_date,
      range.startTime,
      range.occupiedEnd
    );

    if (!day.available) {
      addConflict(
        row,
        day.reason || 'staff_unavailable',
        day.source || 'hr_schedule'
      );

      continue;
    }

    const serviceKey = JSON.stringify([
      staffId,
      row.service_id,
    ]);

    if (!serviceCache.has(serviceKey)) {
      serviceCache.set(
        serviceKey,
        await staffCanPerformService(
          db,
          salonId,
          staffId,
          row.service_id,
          { allowInactiveCatalogService: true }
        )
      );
    }

    if (!serviceCache.get(serviceKey)) {
      addConflict(
        row,
        'staff_service_not_assigned',
        'staff_services'
      );
    }
  }


  const finalRows = await loadPage();

  if (JSON.stringify(finalRows) !== JSON.stringify(rows)) {
    throw new AppError(
      409,
      'core_booking:concurrent_modification',
      'Bookings changed during conflict review.'
    );
  }

  const finalRevision =
    await readBookingAvailabilityRevision(
      db, salonId
    );

  if (finalRevision !== revision) {
    throw new AppError(
      409,
      'core_booking:concurrent_modification',
      'Availability changed during conflict review.'
    );
  }

  return {
    date,
    availabilityRevision: finalRevision,
    scannedCount: page.length,
    conflictCount: conflicts.length,
    conflicts,
    hasMore,
    nextCursor: hasMore
      ? page.at(-1).booking_item_id
      : null,
  };
}
