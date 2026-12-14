// CORE D1 ONLY — do not add Firestore fallback.

import {
  addMinutes,
  changes,
  cleanText,
  dbAll,
  dbBatch,
  dbFirst,
  dbRun,
  generatedId,
  integer,
  nowIso,
  normalizePhone,
  optionalText,
  placeholders,
  requiredId,
  requiredText,
  rowNotFound,
  validDate,
  validTime,
} from '../d1.js';
import { getClient } from './clients.js';
import { AppError } from '../errors.js';
import { auditInsertStatement } from './audit.js';
import { bookingExecutionStatements, bookingReconciliationStartStatements } from '../booking-execution.js';
import { getService, resolveBookingService, serviceIsActive } from './services.js';
import { getActivePromoForService } from './service-promo-prices.js';
import {
  getStaff,
  staffIsActive,
} from './staff.js';
import {
  resolveStaffBookingDay,
  staffCanPerformService,
} from './booking-staff-policy.js';
import {
  readBookingAvailabilityRevision,
  bookingAvailabilityGuardStatements,
  isBookingAvailabilityConflict,
  bookingAvailabilityConflictError,
} from './booking-availability-revision.js';
import { discountUsageStatements, resolveBookingDiscount } from './discount-application.js';


import { reconcileRequiredBookingEffects } from './booking-reconciliation.js';

const CANCELLED_STATUSES = new Set(["cancelled", "canceled", "rejected"]);
const LOCK_GRANULARITY_MIN = 5;
const BOOKING_REFERENCE_BASE = 10422;
const PRICE_ADJUSTMENT_REASONS = new Set([
  'catalog_pending_update',
  'management_approved',
  'special_price',
  'other',
]);

async function reconcileBookingDerivedEffects(
  db, salonId, bookingId, actorUid
) {
  return reconcileRequiredBookingEffects(
    db,
    salonId,
    bookingId,
    actorUid || ""
  );
}

function bookingPromotionGuardStatements(db, salonId, facts) {
  if (db.__fakeD1) return [];

  return facts.map(fact => ({
    sql: `INSERT INTO booking_availability_cas_guard (id)
          SELECT NULL
           WHERE (
             SELECT id
               FROM service_promo_prices
              WHERE salon_id = ?
                AND service_id = ?
                AND is_active = 1
                AND julianday(starts_at) <= julianday('now')
                AND julianday(ends_at) >= julianday('now')
              ORDER BY updated_at DESC
              LIMIT 1
           ) IS NOT ?`,
    params: [salonId, fact.serviceId, fact.promotionId],
  }));
}

function bookingDiscountSource(data = {}) {
  const raw =
    data.discountSnapshot ??
    data.discount_snapshot ??
    data.discount_snapshot_json;
  if (!raw) return '';
  if (typeof raw === 'object') return cleanText(raw.source).toLowerCase();
  try {
    const parsed = JSON.parse(String(raw));
    return cleanText(parsed?.source).toLowerCase();
  } catch {
    return '';
  }
}

function normalizeItems(data) {
  const items = Array.isArray(data.items) ? data.items : [];
  if (!items.length) {
    const error = new Error("booking_items_required");
    error.code = "core_booking:items_required";
    throw error;
  }
  return items;
}

function packageServiceIds(value) {
  try {
    const parsed = JSON.parse(String(value));

    if (
      !Array.isArray(parsed) ||
      parsed.some(item => typeof item !== "string" || !item.trim())
    ) {
      throw new Error("Invalid package service policy");
    }

    return parsed.map(item => cleanText(item));
  } catch {
    throw new AppError(409, "core_booking:package_service_policy_invalid");
  }
}

async function packageReservationId(bookingId, cartItemId) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${bookingId}\n${cartItemId}`)
  );
  const hex = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `booking_reserve_${hex.slice(0, 40)}`;
}

export async function buildAtomicPackageReservationStatements(
  db,
  salonId,
  bookingId,
  canonicalClientId,
  rows,
  actorUid,
  now
) {
  const covered = rows.filter((row) => Number(row.package_covered) === 1);
  if (!covered.length) return [];

  const statements = [];
  const packageState = new Map();

  for (const row of covered) {
    if (!row.client_package_id) {
      throw new AppError(400, "core_booking:client_package_required");
    }

    if (row.package_reservation_id) {
      const existing = await dbFirst(
        db,
        `SELECT * FROM package_transactions
          WHERE salon_id = ? AND id = ? AND client_package_id = ?
            AND canonical_client_id = ? AND booking_id = ? AND cart_item_id = ?
            AND type = 'reserve'
          LIMIT 1`,
        [
          salonId,
          row.package_reservation_id,
          row.client_package_id,
          canonicalClientId,
          bookingId,
          row.cart_item_id,
        ]
      );
      if (!existing || cleanText(existing.service_id) !== cleanText(row.service_id)) {
        throw new AppError(409, "core_booking:package_reservation_invalid");
      }

      const livePackage = await dbFirst(
        db,
        `SELECT * FROM client_packages
          WHERE salon_id = ? AND id = ? AND canonical_client_id = ?
          LIMIT 1`,
        [salonId, row.client_package_id, canonicalClientId]
      );

      if (
        !livePackage ||
        cleanText(livePackage.status).toLowerCase() !== "active" ||
        Number(livePackage.reserved_sessions || 0) <= 0
      ) {
        throw new AppError(409, "core_booking:package_reservation_not_live");
      }

      if (
        livePackage.expires_at &&
        (
          !Number.isFinite(Date.parse(livePackage.expires_at)) ||
          Date.parse(livePackage.expires_at) <= Date.parse(now)
        )
      ) {
        throw new AppError(409, "core_booking:client_package_expired");
      }

      let allowedServices;

      try {
        allowedServices = JSON.parse(livePackage.allowed_service_ids_json);

        if (!Array.isArray(allowedServices) ||
            allowedServices.some(id => typeof id !== "string" || !id.trim())) {
          throw new Error("Invalid service eligibility");
        }
      } catch {
        throw new AppError(409, "core_booking:package_service_policy_invalid");
      }

      if (
        allowedServices.length &&
        !allowedServices.includes(row.service_id)
      ) {
        throw new AppError(409, "core_booking:service_not_in_package");
      }

      const movements = await dbAll(
        db,
        `SELECT * FROM package_transactions
          WHERE salon_id = ?
            AND client_package_id = ?
            AND booking_id = ?
          ORDER BY created_at, id`,
        [salonId, row.client_package_id, bookingId]
      );

      const related = movements.filter(
        movement =>
          cleanText(movement.cart_item_id) === cleanText(row.cart_item_id) ||
          !cleanText(movement.cart_item_id)
      );

      // Do not infer a live reservation from an ambiguous historical ledger.
      const ambiguous = related.some(
        movement =>
          !cleanText(movement.cart_item_id) ||
          cleanText(movement.canonical_client_id) !== canonicalClientId ||
          cleanText(movement.service_id) !== cleanText(row.service_id)
      );

      if (ambiguous) {
        throw new AppError(409, "core_booking:package_reservation_review_required");
      }

      const sourceMovements = related.filter(
        movement => ["reserve", "redeem"].includes(cleanText(movement.type))
      );

      if (
        sourceMovements.length !== 1 ||
        cleanText(sourceMovements[0].id) !== cleanText(existing.id)
      ) {
        throw new AppError(409, "core_booking:package_reservation_review_required");
      }

      const ordered = [...related].sort((a, b) =>
        cleanText(a.created_at).localeCompare(cleanText(b.created_at)) ||
        cleanText(a.id).localeCompare(cleanText(b.id))
      );

      let sessionState = "remaining";
      let previousTimestamp = null;

      const transitions = {
        reserve: ["remaining", "reserved", -1, 1, 0],
        release: ["reserved", "remaining", 1, -1, 0],
        consume: ["reserved", "used", 0, -1, 1],
        restore: ["used", "remaining", 1, 0, -1],
        reapply_reserved: ["remaining", "reserved", -1, 1, 0],
        reapply_used: ["remaining", "used", -1, 0, 1],
      };

      for (const movement of ordered) {
        const transition = transitions[cleanText(movement.type)];
        const timestamp = Date.parse(movement.created_at);

        if (
          !transition ||
          !Number.isFinite(timestamp) ||
          (previousTimestamp !== null && timestamp <= previousTimestamp) ||
          sessionState !== transition[0] ||
          Number(movement.remaining_after) - Number(movement.remaining_before) !== transition[2] ||
          Number(movement.reserved_after) - Number(movement.reserved_before) !== transition[3] ||
          Number(movement.used_after) - Number(movement.used_before) !== transition[4]
        ) {
          throw new AppError(409, "core_booking:package_reservation_review_required");
        }

        sessionState = transition[1];
        previousTimestamp = timestamp;
      }

      if (sessionState !== "reserved") {
        throw new AppError(409, "core_booking:package_reservation_not_live");
      }

      continue;
    }

    let state = packageState.get(row.client_package_id);
    if (!state) {
      const packageRow = await dbFirst(
        db,
        `SELECT * FROM client_packages
          WHERE salon_id = ? AND id = ? AND canonical_client_id = ?
          LIMIT 1`,
        [salonId, row.client_package_id, canonicalClientId]
      );
      if (!packageRow) {
        throw new AppError(404, "core_booking:client_package_not_found");
      }
      const status = cleanText(packageRow.status).toLowerCase();
      if (status !== "active") {
        throw new AppError(409, "core_booking:client_package_not_active");
      }
      if (
        packageRow.expires_at &&
        Number.isFinite(Date.parse(packageRow.expires_at)) &&
        Date.parse(packageRow.expires_at) <= Date.parse(now)
      ) {
        throw new AppError(409, "core_booking:client_package_expired");
      }
      state = {
        row: packageRow,
        remaining: Number(packageRow.remaining_sessions || 0),
        reserved: Number(packageRow.reserved_sessions || 0),
        used: Number(packageRow.used_sessions || 0),
        status: packageRow.status,
        updatedAt: packageRow.updated_at,
      };
      packageState.set(row.client_package_id, state);
    }

    const allowedServiceIds = packageServiceIds(state.row.allowed_service_ids_json);
    if (allowedServiceIds.length && !allowedServiceIds.includes(row.service_id)) {
      throw new AppError(409, "core_booking:service_not_in_package");
    }
    if (state.remaining <= 0) {
      throw new AppError(409, "core_booking:package_balance_exhausted");
    }

    const before = {
      remaining: state.remaining,
      reserved: state.reserved,
      used: state.used,
      status: state.status,
      updatedAt: state.updatedAt,
    };
    state.remaining -= 1;
    state.reserved += 1;
    state.status =
      state.remaining === 0 && state.reserved === 0 ? "exhausted" : "active";
    state.updatedAt = now;
    const reservationId = await packageReservationId(bookingId, row.cart_item_id);
    row.package_reservation_id = reservationId;

    statements.push(
      {
        sql: `UPDATE client_packages
                SET remaining_sessions = ?, reserved_sessions = ?, used_sessions = ?,
                    status = ?, updated_at = ?
              WHERE salon_id = ? AND id = ? AND canonical_client_id = ?
                AND remaining_sessions = ? AND reserved_sessions = ? AND used_sessions = ?
                AND status = ? AND updated_at = ?`,
        params: [
          state.remaining,
          state.reserved,
          state.used,
          state.status,
          now,
          salonId,
          row.client_package_id,
          canonicalClientId,
          before.remaining,
          before.reserved,
          before.used,
          before.status,
          before.updatedAt,
        ],
      },
      {
        sql: `INSERT INTO package_transactions
          (id, salon_id, client_package_id, canonical_client_id, type, sessions_delta,
           remaining_before, remaining_after, reserved_before, reserved_after,
           used_before, used_after, service_id, booking_id, cart_item_id, invoice_id,
           reason, created_by_uid, created_at)
         SELECT ?, ?, ?, ?, 'reserve', -1, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL,
                'core_booking_atomic_reservation', ?, ?
          WHERE changes() = 1`,
        params: [
          reservationId,
          salonId,
          row.client_package_id,
          canonicalClientId,
          before.remaining,
          state.remaining,
          before.reserved,
          state.reserved,
          before.used,
          state.used,
          row.service_id,
          bookingId,
          row.cart_item_id,
          actorUid || null,
          now,
        ],
      }
    );
  }

  return statements;
}

function timeToMinutes(value) {
  const [hours, minutes] = validTime(value).split(":").map(Number);
  return hours * 60 + minutes;
}

function minutesToTime(value) {
  const normalized = Math.max(0, Math.min(24 * 60 - 1, Math.floor(value)));
  return `${String(Math.floor(normalized / 60)).padStart(2, "0")}:${String(normalized % 60).padStart(2, "0")}`;
}

function compareDateTime(leftDate, leftTime, rightDate, rightTime) {
  return `${leftDate}T${leftTime}`.localeCompare(`${rightDate}T${rightTime}`);
}

function salonTodayISO(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const read = (type) => parts.find((part) => part.type === type)?.value || "";
  return `${read("year")}-${read("month")}-${read("day")}`;
}

function assertBookingDateAllowed(bookingDate, allowPastDates) {
  if (allowPastDates || bookingDate >= salonTodayISO()) return;
  throw new AppError(
    400,
    "core_booking:past_date_not_allowed",
    "Past booking dates are only allowed through the authenticated internal booking route"
  );
}

function parseBookingReferenceNumber(value) {
  const match = cleanText(value).toUpperCase().match(/^MK-(\d+)$/);
  if (!match) return 0;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

function allocateBookingPublicId(db, salonId, now) {
  // FakeD1 retains its existing synchronous reference
  // model. Real D1 allocates inside the booking batch.
  if (db.__fakeD1) {
    const existingMax = db.rows("bookings").reduce(
      (max, row) => row.salon_id === salonId
        ? Math.max(max, parseBookingReferenceNumber(row.public_id))
        : max,
      BOOKING_REFERENCE_BASE
    );

    const current = Math.max(
      BOOKING_REFERENCE_BASE,
      Number(db.__bookingReferenceCounters?.get(salonId) || 0),
      existingMax
    );

    const next = current + 1;

    if (!Number.isSafeInteger(next)) {
      throw new AppError(
        500,
        "core_booking:reference_allocation_failed"
      );
    }

    return {
      publicId: `MK-${next}`,
      statements: [],
      commitFakeReference() {
        if (!db.__bookingReferenceCounters) {
          db.__bookingReferenceCounters = new Map();
        }

        db.__bookingReferenceCounters.set(
          salonId,
          Math.max(
            Number(db.__bookingReferenceCounters.get(salonId) || 0),
            next
          )
        );
      }
    };
  }

  return {
    publicId: null,
    statements: [{
      sql: `
        INSERT INTO booking_counters (
          salon_id,
          last_number,
          updated_at
        )
        VALUES (
          ?,
          MAX(
            ?,
            COALESCE((
              SELECT MAX(CAST(SUBSTR(public_id, 4) AS INTEGER))
              FROM bookings
              WHERE salon_id = ?
                AND UPPER(public_id) GLOB 'MK-[0-9]*'
                AND SUBSTR(public_id, 4) NOT GLOB '*[^0-9]*'
            ), 0)
          ) + 1,
          ?
        )
        ON CONFLICT(salon_id) DO UPDATE SET
          last_number = MAX(
            booking_counters.last_number + 1,
            excluded.last_number
          ),
          updated_at = excluded.updated_at
      `,
      params: [
        salonId,
        BOOKING_REFERENCE_BASE,
        salonId,
        now
      ]
    }],
    commitFakeReference() {}
  };
}

export function occupiedSlotTimes(startTime, endTime, slotStepMin, bufferMin) {
  const start = timeToMinutes(startTime);
  const end = timeToMinutes(endTime);
  if (end <= start) {
    const error = new Error("booking_invalid_range");
    error.code = "core_booking:invalid_time_range";
    throw error;
  }
  const until = Math.min(24 * 60, end + Math.max(0, bufferMin));
  const slots = [];
  for (let minute = start; minute < until; minute += slotStepMin) {
    slots.push(minutesToTime(minute));
  }
  return slots;
}

function conflictError(details = {}) {
  return new AppError(
    409,
    "core_booking:staff_slot_conflict",
    "A staff member cannot receive overlapping services",
    details
  );
}

export function findClientItemOverlap(rows = []) {
  const items = Array.isArray(rows) ? rows : [];
  for (let index = 0; index < items.length; index += 1) {
    const left = items[index] || {};
    const leftDate = cleanText(left.booking_date || left.bookingDate);
    const leftStart = cleanText(left.start_time || left.startTime);
    const leftEnd = cleanText(left.end_time || left.endTime);
    if (!leftDate || !leftStart || !leftEnd) continue;

    for (let otherIndex = index + 1; otherIndex < items.length; otherIndex += 1) {
      const right = items[otherIndex] || {};
      const rightDate = cleanText(right.booking_date || right.bookingDate);
      const rightStart = cleanText(right.start_time || right.startTime);
      const rightEnd = cleanText(right.end_time || right.endTime);
      if (!rightDate || !rightStart || !rightEnd || rightDate !== leftDate) continue;
      if (leftStart < rightEnd && rightStart < leftEnd) return { left, right };
    }
  }
  return null;
}

function isMissingGuestTableError(error) {
  return cleanText(error?.message).toLowerCase().includes("no such table: booking_party_guests");
}

async function listBookingGuestsByBookingIds(db, salonId, ids) {
  if (!ids.length) return [];
  try {
    return await dbAll(
      db,
      `SELECT * FROM booking_party_guests WHERE salon_id = ? AND booking_id IN (${placeholders(ids.length)})`,
      [salonId, ...ids]
    );
  } catch (error) {
    if (isMissingGuestTableError(error)) return [];
    throw error;
  }
}

async function getBookingGuestByBookingId(db, salonId, bookingId) {
  try {
    return await dbFirst(
      db,
      "SELECT * FROM booking_party_guests WHERE salon_id = ? AND booking_id = ? LIMIT 1",
      [salonId, bookingId]
    );
  } catch (error) {
    if (isMissingGuestTableError(error)) return null;
    throw error;
  }
}

function normalizeBookingGuestParticipant(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = requiredId(raw.id, "guestParticipant.id");
  const name = requiredText(raw.name, "guestParticipant.name", 200);
  const email = optionalText(raw.email) || null;
  if (!/^booking_guest_[A-Za-z0-9_-]+$/.test(id)) {
    throw new AppError(400, "core_booking:guest_participant_invalid");
  }
  return { id, name, email };
}

async function assertPartyBookingConsistency(
  db,
  salonId,
  { partyId, partyLeadClientId, partyMemberOrder, partySize, clientId }
) {
  if (!partyId) return;

  if (partyMemberOrder === 0 && clientId !== partyLeadClientId) {
    throw new AppError(400, "core_booking:party_lead_member_mismatch");
  }
  if (partyMemberOrder !== 0 && clientId === partyLeadClientId) {
    throw new AppError(400, "core_booking:party_lead_member_order_invalid");
  }

  const existing = db.__fakeD1 && typeof db.rows === "function"
    ? db.rows("bookings").filter(
        (row) =>
          row.salon_id === salonId &&
          cleanText(row.party_id) === partyId &&
          !row.deleted_at
      )
    : await dbAll(
        db,
        `SELECT id, client_id, party_lead_client_id, party_member_order, party_size
           FROM bookings
          WHERE salon_id = ? AND party_id = ? AND deleted_at IS NULL
          ORDER BY party_member_order, created_at, id`,
        [salonId, partyId]
      );

  for (const row of existing) {
    if (cleanText(row.party_lead_client_id) !== partyLeadClientId) {
      throw new AppError(409, "core_booking:party_lead_mismatch");
    }
    if (Number(row.party_size) !== partySize) {
      throw new AppError(409, "core_booking:party_size_mismatch");
    }
    if (Number(row.party_member_order) === partyMemberOrder) {
      throw new AppError(409, "core_booking:party_member_order_conflict");
    }
    if (cleanText(row.client_id) === clientId) {
      throw new AppError(409, "core_booking:party_client_duplicate");
    }
  }

  if (existing.length >= partySize) {
    throw new AppError(409, "core_booking:party_full");
  }
}

function clientScheduleConflict(details = {}) {
  return new AppError(
    409,
    "core_booking:client_schedule_conflict",
    "A client cannot receive overlapping services",
    details
  );
}

export function assertNoClientItemOverlap(rows = [], context = {}) {
  const conflict = findClientItemOverlap(rows);
  if (!conflict) return;
  throw clientScheduleConflict({
    ...context,
    conflictType: "client_schedule_conflict",
    source: "request_internal_overlap",
    leftItemId: cleanText(conflict.left?.id),
    rightItemId: cleanText(conflict.right?.id),
    leftCartItemId: cleanText(conflict.left?.cart_item_id || conflict.left?.cartItemId),
    rightCartItemId: cleanText(conflict.right?.cart_item_id || conflict.right?.cartItemId),
    leftServiceId: cleanText(conflict.left?.service_id || conflict.left?.serviceId),
    rightServiceId: cleanText(conflict.right?.service_id || conflict.right?.serviceId),
    leftStaffId: cleanText(conflict.left?.staff_id || conflict.left?.staffId),
    rightStaffId: cleanText(conflict.right?.staff_id || conflict.right?.staffId),
    bookingDate: cleanText(conflict.left?.booking_date || conflict.left?.bookingDate),
    leftStartTime: cleanText(conflict.left?.start_time || conflict.left?.startTime),
    leftEndTime: cleanText(conflict.left?.end_time || conflict.left?.endTime),
    rightStartTime: cleanText(conflict.right?.start_time || conflict.right?.startTime),
    rightEndTime: cleanText(conflict.right?.end_time || conflict.right?.endTime),
  });
}

export async function existingClientRangeConflict(
  db,
  salonId,
  clientId,
  bookingDate,
  startTime,
  endTime,
  excludeBookingId = ""
) {
  if (!clientId) return null;

  if (db.__fakeD1 && typeof db.rows === "function") {
    const bookings = db.rows("bookings");
    const items = db.rows("booking_items");
    for (const item of items) {
      const booking = bookings.find(
        (row) => row.id === item.booking_id && row.salon_id === salonId && row.client_id === clientId
      );
      if (!booking || booking.id === excludeBookingId) continue;
      if (CANCELLED_STATUSES.has(cleanText(booking.status).toLowerCase())) continue;
      const itemDate = cleanText(item.booking_date || booking.booking_date);
      const itemStart = cleanText(item.start_time || booking.start_time);
      const itemEnd = cleanText(item.end_time || booking.end_time);
      if (itemDate === bookingDate && itemStart < endTime && itemEnd > startTime) {
        return {
          id: booking.id,
          public_id: booking.public_id || "",
          booking_item_id: item.id || "",
          service_id: item.service_id || "",
          service_name_snapshot: item.service_name_snapshot || "",
          staff_id: item.staff_id || booking.staff_id || "",
          booking_date: itemDate,
          start_time: itemStart,
          end_time: itemEnd,
        };
      }
    }
    return null;
  }

  return dbFirst(
    db,
    `SELECT b.id,
            b.public_id,
            bi.id AS booking_item_id,
            bi.service_id,
            bi.service_name_snapshot,
            COALESCE(bi.staff_id, b.staff_id) AS staff_id,
            COALESCE(bi.booking_date, b.booking_date) AS booking_date,
            COALESCE(bi.start_time, b.start_time) AS start_time,
            COALESCE(bi.end_time, b.end_time) AS end_time
       FROM booking_items bi
       INNER JOIN bookings b ON b.id = bi.booking_id AND b.salon_id = bi.salon_id
      WHERE bi.salon_id = ?
        AND b.client_id = ?
        AND COALESCE(bi.booking_date, b.booking_date) = ?
        AND LOWER(b.status) NOT IN ('cancelled', 'canceled', 'rejected')
        AND b.id != ?
        AND COALESCE(bi.start_time, b.start_time) < ?
        AND COALESCE(bi.end_time, b.end_time) > ?
      LIMIT 1`,
    [salonId, clientId, bookingDate, excludeBookingId, endTime, startTime]
  );
}

async function existingRangeConflict(
  db,
  salonId,
  staffId,
  bookingDate,
  startTime,
  endTime,
  excludeBookingId = ""
) {
  if (!staffId) return null;

  if (db.__fakeD1 && typeof db.rows === "function") {
    const bookings = db.rows("bookings");
    const items = db.rows("booking_items");
    for (const item of items) {
      const booking = bookings.find(
        (row) => row.id === item.booking_id && row.salon_id === salonId
      );
      if (!booking || booking.id === excludeBookingId) continue;
      if (CANCELLED_STATUSES.has(cleanText(booking.status).toLowerCase())) continue;
      const itemStaffId = cleanText(item.staff_id || booking.staff_id);
      const itemDate = cleanText(item.booking_date || booking.booking_date);
      const itemStart = cleanText(item.start_time || booking.start_time);
      const itemEnd = cleanText(item.end_time || booking.end_time);
      if (
        itemStaffId === staffId &&
        itemDate === bookingDate &&
        itemStart < endTime &&
        itemEnd > startTime
      ) {
        return {
          id: booking.id,
          public_id: booking.public_id || "",
          booking_item_id: item.id || "",
          service_id: item.service_id || "",
          service_name_snapshot: item.service_name_snapshot || "",
          staff_id: itemStaffId,
          booking_date: itemDate,
          start_time: itemStart,
          end_time: itemEnd,
        };
      }
    }
    return null;
  }

  return dbFirst(
    db,
    `SELECT b.id,
            b.public_id,
            bi.id AS booking_item_id,
            bi.service_id,
            bi.service_name_snapshot,
            COALESCE(bi.staff_id, b.staff_id) AS staff_id,
            COALESCE(bi.booking_date, b.booking_date) AS booking_date,
            COALESCE(bi.start_time, b.start_time) AS start_time,
            COALESCE(bi.end_time, b.end_time) AS end_time
       FROM booking_items bi
       INNER JOIN bookings b ON b.id = bi.booking_id AND b.salon_id = bi.salon_id
      WHERE bi.salon_id = ?
        AND COALESCE(bi.staff_id, b.staff_id) = ?
        AND COALESCE(bi.booking_date, b.booking_date) = ?
        AND LOWER(b.status) NOT IN ('cancelled', 'canceled', 'rejected')
        AND b.id != ?
        AND COALESCE(bi.start_time, b.start_time) < ?
        AND COALESCE(bi.end_time, b.end_time) > ?
      LIMIT 1`,
    [salonId, staffId, bookingDate, excludeBookingId, endTime, startTime]
  );
}

export async function assertStaffRangeAvailable(
  db,
  salonId,
  staffId,
  bookingDate,
  startTime,
  endTime,
  excludeBookingId = "",
  conflictDetails = {}
) {
  if (!staffId) return;
  const staff = await getStaff(db, salonId, staffId);
  if (!staffIsActive(staff)) {
    const error = new Error("staff_inactive");
    error.code = "core_booking:staff_inactive";
    throw error;
  }
  const bookingDay = await resolveStaffBookingDay(
    db,
    salonId,
    staff,
    bookingDate,
    startTime,
    endTime
  );
  if (!bookingDay.available) {
    const error = new Error("staff_unavailable");
    error.code = "core_booking:staff_unavailable";
    error.reason = bookingDay.reason || "unavailable";
    throw error;
  }
  const existingConflict = await existingRangeConflict(
    db,
    salonId,
    staffId,
    bookingDate,
    startTime,
    endTime,
    excludeBookingId
  );
  if (existingConflict) {
    throw conflictError({
      ...conflictDetails,
      conflictType: "staff_slot_conflict",
      source: "existing_booking",
      staffId,
      bookingDate,
      startTime,
      conflictingBookingId: cleanText(existingConflict.id),
      conflictingBookingPublicId: cleanText(existingConflict.public_id),
      conflictingBookingItemId: cleanText(existingConflict.booking_item_id),
      conflictingServiceId: cleanText(existingConflict.service_id),
      conflictingServiceName: cleanText(existingConflict.service_name_snapshot),
      conflictingStaffId: cleanText(existingConflict.staff_id),
      conflictingBookingDate: cleanText(existingConflict.booking_date),
      conflictingStartTime: cleanText(existingConflict.start_time),
      conflictingEndTime: cleanText(existingConflict.end_time),
    });
  }
}

async function existingSlotLockConflict(db, salonId, lockRows = []) {
  for (const lock of lockRows) {
    if (!lock?.staff_id || !lock?.booking_date || !lock?.slot_time) continue;

    if (db.__fakeD1 && typeof db.rows === "function") {
      const match = db.rows("booking_slot_locks").find(
        (row) =>
          row.salon_id === salonId &&
          row.staff_id === lock.staff_id &&
          row.booking_date === lock.booking_date &&
          row.slot_time === lock.slot_time
      );
      if (!match) continue;
      const booking = db.rows("bookings").find(
        (row) => row.salon_id === salonId && row.id === match.booking_id
      ) || {};
      const item = db.rows("booking_items").find(
        (row) => row.id === match.booking_item_id && row.booking_id === match.booking_id
      ) || {};
      return {
        ...match,
        public_id: booking.public_id || "",
        service_id: item.service_id || "",
        service_name_snapshot: item.service_name_snapshot || "",
        start_time: item.start_time || booking.start_time || "",
        end_time: item.end_time || booking.end_time || "",
      };
    }

    const match = await dbFirst(
      db,
      `SELECT l.booking_id,
              l.booking_item_id,
              l.staff_id,
              l.booking_date,
              l.slot_time,
              b.public_id,
              bi.service_id,
              bi.service_name_snapshot,
              COALESCE(bi.start_time, b.start_time) AS start_time,
              COALESCE(bi.end_time, b.end_time) AS end_time
         FROM booking_slot_locks l
         LEFT JOIN bookings b
           ON b.salon_id = l.salon_id
          AND b.id = l.booking_id
         LEFT JOIN booking_items bi
           ON bi.salon_id = l.salon_id
          AND bi.booking_id = l.booking_id
          AND bi.id = l.booking_item_id
        WHERE l.salon_id = ?
          AND l.staff_id = ?
          AND l.booking_date = ?
          AND l.slot_time = ?
        LIMIT 1`,
      [salonId, lock.staff_id, lock.booking_date, lock.slot_time]
    );
    if (match) return match;
  }
  return null;
}

export async function listBookings(db, salonId, query = {}) {
  const date = cleanText(query.date || query.bookingDate);
  const staffId = cleanText(query.staffId || query.staff_id);
  const clientId = cleanText(query.clientId || query.client_id);
  const partyId = cleanText(query.partyId || query.party_id);
  const status = cleanText(query.status);

  const where = [
    "b.salon_id = ?",
    "b.deleted_at IS NULL",
  ];
  const params = [salonId];

  if (date) {
    where.push("b.booking_date = ?");
    params.push(date);
  }

  if (staffId) {
    where.push(`(
      b.staff_id = ?
      OR EXISTS (
        SELECT 1
          FROM booking_items assigned_item
         WHERE assigned_item.salon_id = b.salon_id
           AND assigned_item.booking_id = b.id
           AND assigned_item.staff_id = ?
      )
    )`);
    params.push(staffId, staffId);
  }

  if (clientId) {
    where.push("b.client_id = ?");
    params.push(clientId);
  }

  if (partyId) {
    where.push("b.party_id = ?");
    params.push(partyId);
  }

  if (status) {
    where.push("b.status = ?");
    params.push(status);
  }

  const rows = await dbAll(
    db,
    `SELECT b.*
       FROM bookings b
      WHERE ${where.join(" AND ")}
      ORDER BY ${
        date
          ? "b.start_time"
          : "b.booking_date DESC, b.start_time DESC"
      }
      LIMIT 500`,
    params
  );

  if (!rows.length) return [];

  // Hydrate only rows referenced by this page. Reading whole tenant tables here caused
  // D1 row-read amplification as client and invoice history grew.
  const chunk = (values) => {
    const groups = [];
    for (let index = 0; index < values.length; index += 80) {
      groups.push(values.slice(index, index + 80));
    }
    return groups;
  };

  const bookingIds = rows.map((row) => cleanText(row.id)).filter(Boolean);
  const clientIds = [...new Set(rows.map((row) => cleanText(row.client_id)).filter(Boolean))];
  const staffIds = [...new Set(rows.map((row) => cleanText(row.staff_id)).filter(Boolean))];
  const bookingIdChunks = chunk(bookingIds);
  const guestBookingIdChunks = chunk(
    rows
      .filter((row) => cleanText(row.client_id).startsWith("booking_guest_"))
      .map((row) => cleanText(row.id))
      .filter(Boolean)
  );
  const clientIdChunks = chunk(
    clientIds.filter((id) => !cleanText(id).startsWith("booking_guest_"))
  );
  const staffIdChunks = chunk(staffIds);

  const [
    clientGroups,
    staffGroups,
    invoiceGroups,
    itemGroups,
    guestGroups,
  ] = await Promise.all([
    Promise.all(
      clientIdChunks.map((ids) =>
        dbAll(
          db,
          `SELECT * FROM clients INDEXED BY sqlite_autoindex_clients_1 WHERE salon_id = ? AND id IN (${placeholders(ids.length)})`,
          [salonId, ...ids]
        )
      )
    ),
    Promise.all(
      staffIdChunks.map((ids) =>
        dbAll(
          db,
          `SELECT * FROM staff WHERE salon_id = ? AND id IN (${placeholders(ids.length)})`,
          [salonId, ...ids]
        )
      )
    ),
    Promise.all(
      bookingIdChunks.map((ids) =>
        dbAll(
          db,
          `SELECT * FROM invoices WHERE salon_id = ? AND booking_id IN (${placeholders(ids.length)}) ORDER BY issued_at DESC, created_at DESC, id DESC`,
          [salonId, ...ids]
        )
      )
    ),
    Promise.all(
      bookingIdChunks.map((ids) =>
        dbAll(
          db,
          `SELECT * FROM booking_items WHERE salon_id = ? AND booking_id IN (${placeholders(ids.length)}) ORDER BY COALESCE(booking_date, ''), COALESCE(start_time, ''), created_at, id`,
          [salonId, ...ids]
        )
      )
    ),
    Promise.all(
      guestBookingIdChunks.map((ids) =>
        listBookingGuestsByBookingIds(db, salonId, ids)
      )
    ),
  ]);

  const clients = clientGroups.flat();
  const staffRows = staffGroups.flat();
  const invoices = invoiceGroups.flat();

  const clientsById = new Map(clients.map((row) => [cleanText(row.id), row]));
  const staffById = new Map(staffRows.map((row) => [cleanText(row.id), row]));
  const guestsByBookingId = new Map(
    guestGroups.flat().map((row) => [cleanText(row.booking_id), row])
  );

  const itemsByBookingId = new Map();
  for (const item of itemGroups.flat()) {
    const bookingId = cleanText(item.booking_id);
    if (!itemsByBookingId.has(bookingId)) itemsByBookingId.set(bookingId, []);
    itemsByBookingId.get(bookingId).push(item);
  }

  const invoiceByBookingId = new Map();
  for (const invoice of invoices) {
    const bookingId = cleanText(invoice.booking_id);
    if (bookingId && !invoiceByBookingId.has(bookingId)) {
      invoiceByBookingId.set(bookingId, invoice);
    }
  }

  const enriched = rows.map((row) => {
    const client = clientsById.get(cleanText(row.client_id));
    const guest = guestsByBookingId.get(cleanText(row.id));
    const staff = staffById.get(cleanText(row.staff_id));
    const invoice = invoiceByBookingId.get(cleanText(row.id));

    const {
      creation_request_fingerprint: internalCreationFingerprint,
      ...publicRow
    } = row;

    return {
      ...publicRow,
      client_name: guest?.name || client?.name || null,
      client_phone: guest ? null : client?.phone_normalized || null,
      booking_guest: Boolean(guest),
      guest_email: guest?.email || null,
      staff_name: staff?.name || null,
      invoice_id: invoice?.id || null,
      invoice_number: invoice?.invoice_number || null,
      paid_halalas: Number(invoice?.paid_halalas || 0),
      items: itemsByBookingId.get(cleanText(row.id)) || [],
    };
  });

  const search = cleanText(query.search || query.q).toLowerCase();

  return enriched.filter((row) => {
    if (
      staffId &&
      cleanText(row.staff_id) !== staffId &&
      !(row.items || []).some((item) => cleanText(item.staff_id) === staffId)
    ) {
      return false;
    }

    if (!search) return true;

    return [
      row.id,
      row.public_id,
      row.client_id,
      row.client_name,
      row.client_phone,
      row.staff_name,
      ...(row.items || []).flatMap((item) => [
        item.service_name_snapshot,
        item.staff_id,
        item.booking_date,
        item.start_time,
      ]),
    ].some((value) => cleanText(value).toLowerCase().includes(search));
  });
}

export async function getPublicBookingTrack(db, salonId, publicId) {
  const code = cleanText(publicId).toUpperCase();
  if (!/^MK-\d{3,}$/.test(code)) throw new AppError(400, "core_booking:invalid_public_id");
  const row = await dbFirst(
    db,
    "SELECT id FROM bookings WHERE salon_id = ? AND public_id = ? AND deleted_at IS NULL LIMIT 1",
    [salonId, code]
  );
  if (!row) throw new AppError(404, "core_booking:not_found");
  const booking = await getBooking(db, salonId, row.id);
  const publicItems = await dbAll(
    db,
    `SELECT bi.id, bi.service_id, bi.service_name_snapshot, bi.staff_id,
            bst.name AS staff_name,
            bi.booking_date, bi.start_time, bi.end_time, bi.duration_minutes,
            s.section_id, ss.name AS section_name, s.category_id, sc.name AS category_name
       FROM booking_items bi
       LEFT JOIN services s
         ON s.salon_id = ? AND s.id = bi.service_id
       LEFT JOIN service_sections ss
         ON ss.salon_id = ? AND ss.id = s.section_id
       LEFT JOIN service_categories sc
         ON sc.salon_id = ? AND sc.id = s.category_id
       LEFT JOIN staff bst
         ON bst.salon_id = ? AND bst.id = bi.staff_id
      WHERE bi.booking_id = ?
      ORDER BY COALESCE(bi.booking_date, ''), COALESCE(bi.start_time, ''), bi.created_at, bi.id`,
    [salonId, salonId, salonId, salonId, booking.id]
  );
  return {
    id: booking.id,
    public_id: booking.public_id,
    status: booking.status,
    booking_date: booking.booking_date,
    start_time: booking.start_time,
    end_time: booking.end_time,
    staff_id: booking.staff_id,
    staff_name: booking.staff_name,
    updated_at: booking.updated_at,
    items: publicItems.map((item) => ({
      id: item.id,
      service_id: item.service_id,
      service_name_snapshot: item.service_name_snapshot,
      section_id: item.section_id,
      section_name: item.section_name,
      category_id: item.category_id,
      category_name: item.category_name,
      staff_id: item.staff_id,
      staff_name: item.staff_name,
      booking_date: item.booking_date,
      start_time: item.start_time,
      end_time: item.end_time,
      duration_minutes: item.duration_minutes,
    })),
  };
}

export async function getBooking(db, salonId, id) {
  const booking = await dbFirst(
    db,
    "SELECT * FROM bookings WHERE salon_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1",
    [salonId, requiredId(id)]
  );
  if (!booking) rowNotFound("booking");

  const [items, client, guest, staff, invoice] = await Promise.all([
    db.__fakeD1
      ? dbAll(
          db,
          "SELECT * FROM booking_items WHERE booking_id = ? ORDER BY COALESCE(booking_date, ''), COALESCE(start_time, ''), created_at, id",
          [booking.id]
        ).then(rows => rows
          .filter(row => cleanText(row.salon_id) === salonId)
          .map(row => ({
            ...row,
            staff_name: (db.rows("staff") || []).find(
              staffRow => staffRow.salon_id === salonId && staffRow.id === row.staff_id
            )?.name || null,
          })))
      : dbAll(
          db,
          `SELECT bi.*, st.name AS staff_name
             FROM booking_items bi
             LEFT JOIN staff st ON st.salon_id = bi.salon_id AND st.id = bi.staff_id
            WHERE bi.salon_id = ? AND bi.booking_id = ?
            ORDER BY COALESCE(bi.booking_date, ''), COALESCE(bi.start_time, ''), bi.created_at, bi.id`,
          [salonId, booking.id]
        ),
    dbFirst(
      db,
      "SELECT * FROM clients WHERE salon_id = ? AND id = ? LIMIT 1",
      [salonId, booking.client_id]
    ),
    cleanText(booking.client_id).startsWith("booking_guest_")
      ? getBookingGuestByBookingId(db, salonId, booking.id)
      : Promise.resolve(null),
    booking.staff_id
      ? dbFirst(
          db,
          "SELECT * FROM staff WHERE salon_id = ? AND id = ? LIMIT 1",
          [salonId, booking.staff_id]
        )
      : null,
    dbFirst(
      db,
      "SELECT * FROM invoices WHERE salon_id = ? AND booking_id = ? ORDER BY issued_at DESC LIMIT 1",
      [salonId, booking.id]
    ),
  ]);

  const {
    creation_request_fingerprint: internalCreationFingerprint,
    ...publicBooking
  } = booking;

  return {
    ...publicBooking,
    client_name: guest?.name || client?.name || null,
    client_phone: guest ? null : client?.phone_normalized || null,
    booking_guest: Boolean(guest),
    guest_email: guest?.email || null,
    staff_name: staff?.name || null,
    invoice_id: invoice?.id || null,
    invoice_number: invoice?.invoice_number || null,
    paid_halalas: Number(invoice?.paid_halalas || 0),
    items,
  };
}

function stableBookingRequest(value) {
  if (Array.isArray(value)) {
    return value.map(stableBookingRequest);
  }

  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(key => [key, stableBookingRequest(value[key])])
    );
  }

  return value;
}

async function bookingCreationFingerprint(salonId, data, actor, options) {
  const identity = typeof actor === "string"
    ? { uid: actor, userId: "" }
    : {
        uid: cleanText(actor?.uid),
        userId: cleanText(actor?.userId)
      };

  const serialized = JSON.stringify(stableBookingRequest({
    version: 1,
    salonId,
    identity,
    internal: options?.allowPastDates === true,
    permissions: {
      priceAdjustment: options?.allowPriceAdjustment === true,
      manualDiscount: options?.allowManualDiscount === true
    },
    request: data
  }));

  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(serialized)
  );

  return Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
}

function assertBookingCreationReplay(existing, fingerprint) {
  const stored = cleanText(existing.creation_request_fingerprint);

  if (!/^[a-f0-9]{64}$/.test(stored)) {
    throw new AppError(409, "core_booking:creation_replay_unverified");
  }

  if (stored !== fingerprint) {
    throw new AppError(409, "core_booking:creation_replay_conflict");
  }
}

export async function createBooking(db, salonId, data, actor = "", options = {}) {
  const actorUid = typeof actor === "string" ? actor : actor?.uid || "";
  const creationFingerprint = await bookingCreationFingerprint(
    salonId, data, actor, options
  );
  const requestedBookingId = optionalText(data.id);
  if (requestedBookingId) {
    const existing = await dbFirst(
      db,
      "SELECT * FROM bookings WHERE salon_id = ? AND id = ? LIMIT 1",
      [salonId, requiredId(requestedBookingId)]
    );
    if (existing) {
      assertBookingCreationReplay(existing, creationFingerprint);
      return getBooking(db, salonId, requestedBookingId);
    }
  }

  const clientId = requiredId(data.clientId || data.client_id, "clientId");
  const parentDate = validDate(
    data.bookingDate || data.booking_date || data.date,
    "bookingDate"
  );
  const allowPastDates = options?.allowPastDates === true;
  assertBookingDateAllowed(parentDate, allowPastDates);
  const parentStart = validTime(
    data.startTime || data.start_time || data.time,
    "startTime"
  );
  const parentStaffId = optionalText(data.staffId || data.staff_id) || null;
  const slotStepMin = integer(
    data.slotStepMin ?? data.slot_step_min,
    "slotStepMin",
    { min: 5, max: 120, fallback: 10 }
  );
  const bufferMin = integer(
    data.bufferMin ?? data.buffer_min,
    "bufferMin",
    { min: 0, max: 240, fallback: 0 }
  );
  const now = nowIso();
  const partyId = optionalText(data.partyId || data.party_id) || null;
  const guestParticipant = normalizeBookingGuestParticipant(
    data.guestParticipant || data.guest_participant
  );
  const partyLeadClientId = optionalText(data.partyLeadClientId || data.party_lead_client_id) || null;
  const partyMemberOrder = partyId
    ? integer(data.partyMemberOrder ?? data.party_member_order, "partyMemberOrder", { min: 0, max: 99, fallback: 0 })
    : null;
  const partySize = partyId
    ? integer(data.partySize ?? data.party_size, "partySize", { min: 2, max: 20, fallback: 2 })
    : null;
  if (partyId && !partyLeadClientId) {
    throw new AppError(400, "core_booking:party_lead_client_required");
  }
  if (partyId && partySize <= partyMemberOrder) {
    throw new AppError(400, "core_booking:party_member_order_invalid");
  }
  let bookingClient = null;
  if (guestParticipant) {
    if (
      cleanText(data.source || data.channel).toLowerCase() !== "internal" ||
      !partyId ||
      !partyMemberOrder ||
      guestParticipant.id !== clientId
    ) {
      throw new AppError(400, "core_booking:guest_participant_invalid");
    }
  } else {
    bookingClient = await getClient(db, salonId, clientId);
  }
  if (partyLeadClientId) await getClient(db, salonId, partyLeadClientId);
  await assertPartyBookingConsistency(db, salonId, {
    partyId,
    partyLeadClientId,
    partyMemberOrder,
    partySize,
    clientId,
  });
  const clientName = cleanText(guestParticipant?.name || bookingClient?.name);

  const itemInputs = normalizeItems(data);
  if (
    guestParticipant &&
    itemInputs.some((item) =>
      Boolean(
        item.packageCovered ||
        item.package_covered ||
        item.clientPackageId ||
        item.client_package_id ||
        item.packageReservationId ||
        item.package_reservation_id
      )
    )
  ) {
    throw new AppError(400, "core_booking:guest_package_not_allowed");
  }
  const availabilityRevision =
    await readBookingAvailabilityRevision(db, salonId);

  const rows = [];
  const lockRows = [];
  const localLocks = new Map();
  const promotionFacts = [];
  let subtotal = 0;
  let cursorDate = parentDate;
  let cursorTime = parentStart;

  for (let index = 0; index < itemInputs.length; index += 1) {
    const item = itemInputs[index];
    const service = await resolveBookingService(db, salonId, {
      serviceId: item.serviceId || item.service_id,
      serviceName:
        item.serviceName ||
        item.service_name ||
        item.serviceNameSnapshot ||
        item.service_name_snapshot,
    });
    if (!serviceIsActive(service)) {
      const error = new Error("service_inactive");
      error.code = "core_booking:service_inactive";
      throw error;
    }

    const quantity = integer(item.quantity, "quantity", {
      min: 1,
      max: 20,
      fallback: 1,
    });
    const rawPackageCoverage = item.packageCovered ?? item.package_covered ?? false;

    if (
      ![true, false, 1, 0].includes(rawPackageCoverage) ||
      (
        item.packageCovered !== undefined &&
        item.package_covered !== undefined &&
        Number(item.packageCovered) !== Number(item.package_covered)
      )
    ) {
      throw new AppError(400, "core_booking:package_coverage_invalid");
    }

    const packageCovered =
      rawPackageCoverage === true || rawPackageCoverage === 1;

    if (packageCovered && quantity !== 1) {
      throw new AppError(400, "core_booking:package_quantity_invalid");
    }

    const catalogUnit = integer(
      service.price_halalas,
      "catalogUnitPriceHalalas",
      { min: 0, max: 10_000_000 }
    );
    const activePromo = await getActivePromoForService(db, salonId, service.id, now);

    if (!packageCovered) {
      promotionFacts.push({
        serviceId: service.id,
        promotionId: activePromo?.id ?? null,
      });
    }
    const effectiveCatalogUnit = activePromo
      ? integer(activePromo.promo_price_halalas, "promoPriceHalalas", {
          min: 0,
          max: 10_000_000,
        })
      : catalogUnit;
    const unit = packageCovered ? 0 : integer(
      item.unitPriceHalalas ??
        item.unit_price_halalas ??
        effectiveCatalogUnit,
      "unitPriceHalalas",
      { min: 0, max: 10_000_000 }
    );
    const priceAdjusted = !packageCovered && unit !== effectiveCatalogUnit;
    const priceAdjustmentReason = priceAdjusted
      ? cleanText(
          item.priceAdjustmentReason ??
            item.price_adjustment_reason
        ).toLowerCase()
      : "";
    const priceAdjustmentNote = priceAdjusted
      ? optionalText(
          item.priceAdjustmentNote ??
            item.price_adjustment_note
        ) || null
      : null;

    if (priceAdjusted && options?.allowPriceAdjustment !== true) {
      throw new AppError(
        403,
        "core_booking:price_adjustment_forbidden",
        "Booking item price adjustment requires bookings.price.adjust"
      );
    }
    if (
      priceAdjusted &&
      !PRICE_ADJUSTMENT_REASONS.has(priceAdjustmentReason)
    ) {
      throw new AppError(
        400,
        "core_booking:price_adjustment_reason_required"
      );
    }

    const total = unit * quantity;
    const durationMinutes = Math.max(
      1,
      Number(service.duration_minutes || 0) * quantity
    );
    const bookingDate = validDate(
      item.bookingDate || item.booking_date || item.date || cursorDate,
      `items[${index}].bookingDate`
    );
    assertBookingDateAllowed(bookingDate, allowPastDates);
    const startTime = validTime(
      item.startTime || item.start_time || item.time ||
        (bookingDate === cursorDate ? cursorTime : parentStart),
      `items[${index}].startTime`
    );
    const endTime = validTime(
      item.endTime || item.end_time || addMinutes(startTime, durationMinutes),
      `items[${index}].endTime`
    );
    if (timeToMinutes(endTime) <= timeToMinutes(startTime)) {
      const error = new Error("booking_invalid_range");
      error.code = "core_booking:invalid_time_range";
      throw error;
    }
    if (timeToMinutes(startTime) % slotStepMin !== 0) {
      const error = new Error("booking_invalid_slot_alignment");
      error.code = "core_booking:invalid_slot_alignment";
      throw error;
    }
    const staffId = optionalText(item.staffId || item.staff_id) || parentStaffId;
    const itemId = requiredId(item.id || generatedId("booking_item"));
    const cartItemId = optionalText(
      item.cartItemId || item.cart_item_id
    ) || `item_${index}`;
    const conflictContext = {
      clientId,
      clientName,
      staffId: staffId || "",
      serviceId: cleanText(service.id),
      serviceName: cleanText(service.name),
      bookingDate,
      startTime,
      endTime,
      bufferMin,
      bookingItemId: itemId,
      cartItemId,
      itemIndex: index,
    };
    if (staffId && !(await staffCanPerformService(db, salonId, staffId, service.id))) {
      const error = new Error("staff_service_not_assigned");
      error.code = "core_booking:staff_service_not_assigned";
      throw error;
    }
    await assertStaffRangeAvailable(
      db,
      salonId,
      staffId,
      bookingDate,
      startTime,
      addMinutes(endTime, bufferMin),
      "",
      conflictContext
    );
    // Slot locks always use a fixed five-minute granularity. The UI slot step
    // remains configurable, but lock precision must not vary per request or two
    // concurrent bookings using different slot steps could overlap without
    // sharing a unique lock key.
    const slots = staffId
      ? occupiedSlotTimes(startTime, endTime, LOCK_GRANULARITY_MIN, bufferMin)
      : [];

    for (const slotTime of slots) {
      const lockKey = `${staffId}\u0000${bookingDate}\u0000${slotTime}`;
      const localConflict = localLocks.get(lockKey);
      if (localConflict) {
        throw conflictError({
          ...conflictContext,
          conflictType: "staff_slot_conflict",
          source: "request_internal_overlap",
          slotTime,
          conflictingBookingItemId: localConflict.bookingItemId,
          conflictingCartItemId: localConflict.cartItemId,
          conflictingServiceId: localConflict.serviceId,
          conflictingServiceName: localConflict.serviceName,
          conflictingStaffId: localConflict.staffId,
          conflictingBookingDate: localConflict.bookingDate,
          conflictingStartTime: localConflict.startTime,
          conflictingEndTime: localConflict.endTime,
        });
      }
      localLocks.set(lockKey, {
        bookingItemId: itemId,
        cartItemId,
        serviceId: cleanText(service.id),
        serviceName: cleanText(service.name),
        staffId: staffId || "",
        bookingDate,
        startTime,
        endTime,
      });
      lockRows.push({
        salon_id: salonId,
        staff_id: staffId,
        booking_date: bookingDate,
        slot_time: slotTime,
        booking_item_id: itemId,
      });
    }

    subtotal += total;
    rows.push({
      id: itemId,
      service_id: service.id,
      category_id: service.category_id || null,
      service_name_snapshot: service.name,
      staff_id: staffId,
      quantity,
      catalog_unit_price_halalas: catalogUnit,
      unit_price_halalas: unit,
      total_halalas: total,
      price_adjustment_reason: priceAdjusted ? priceAdjustmentReason : null,
      price_adjustment_note: priceAdjustmentNote,
      price_adjusted_by_uid: priceAdjusted ? actorUid || null : null,
      price_adjusted_at: priceAdjusted ? now : null,
      package_covered: packageCovered ? 1 : 0,
      client_package_id:
        optionalText(item.clientPackageId || item.client_package_id) || null,
      duration_minutes: durationMinutes,
      booking_date: bookingDate,
      start_time: startTime,
      end_time: endTime,
      cart_item_id: cartItemId,
      package_reservation_id:
        optionalText(
          item.packageReservationId || item.package_reservation_id
        ) || null,
    });

    cursorDate = bookingDate;
    cursorTime = endTime;
  }

  // One client cannot be in two services at the same time, regardless of staff.
  assertNoClientItemOverlap(rows, { clientId, clientName });
  for (const row of rows) {
    const existingClientConflict = await existingClientRangeConflict(
      db,
      salonId,
      clientId,
      row.booking_date,
      row.start_time,
      row.end_time,
      requestedBookingId || ""
    );
    if (existingClientConflict) {
      throw clientScheduleConflict({
        conflictType: "client_schedule_conflict",
        source: "existing_booking",
        clientId,
        clientName,
        bookingItemId: cleanText(row.id),
        cartItemId: cleanText(row.cart_item_id),
        serviceId: cleanText(row.service_id),
        serviceName: cleanText(row.service_name_snapshot),
        staffId: cleanText(row.staff_id),
        bookingDate: row.booking_date,
        startTime: row.start_time,
        endTime: row.end_time,
        conflictingBookingId: cleanText(existingClientConflict.id),
        conflictingBookingPublicId: cleanText(existingClientConflict.public_id),
        conflictingBookingItemId: cleanText(existingClientConflict.booking_item_id),
        conflictingServiceId: cleanText(existingClientConflict.service_id),
        conflictingServiceName: cleanText(existingClientConflict.service_name_snapshot),
        conflictingStaffId: cleanText(existingClientConflict.staff_id),
        conflictingBookingDate: cleanText(existingClientConflict.booking_date),
        conflictingStartTime: cleanText(existingClientConflict.start_time),
        conflictingEndTime: cleanText(existingClientConflict.end_time),
      });
    }
  }

  if (
    bookingDiscountSource(data) === "manual" &&
    options?.allowManualDiscount !== true
  ) {
    throw new AppError(
      403,
      "core_booking:manual_discount_forbidden",
      "Manual booking discount requires bookings.discount.apply"
    );
  }

  const discountApplication = await resolveBookingDiscount(
    db,
    salonId,
    clientId,
    data.source || data.channel || "dashboard",
    rows,
    data,
    actor
  );
  const discount = discountApplication.discountHalalas;
  const total = discountApplication.totalHalalas;
  const bookingId = requiredId(requestedBookingId || generatedId("booking"));
  const canonicalBookingClientId = cleanText(
    bookingClient?.canonical_client_id || bookingClient?.id || clientId
  );
  const packageStatements = await buildAtomicPackageReservationStatements(
    db,
    salonId,
    bookingId,
    canonicalBookingClientId,
    rows,
    actorUid,
    now
  );
  // Core D1 is the authority for human-readable booking numbers. Frontend
  // values are intentionally ignored so concurrent requests cannot reuse or
  // forge a sequence number.
  const referenceAllocation = allocateBookingPublicId(db, salonId, now);
  const publicId = referenceAllocation.publicId;
  const invoiceId =
    data.createInvoice === false
      ? ""
      : requiredId(data.invoiceId || generatedId("invoice"));
  const invoiceNumber =
    optionalText(data.invoiceNumber || data.invoice_number) || invoiceId || null;
  const orderedRows = [...rows].sort((left, right) =>
    compareDateTime(
      left.booking_date,
      left.start_time,
      right.booking_date,
      right.start_time
    )
  );
  const firstRow = orderedRows[0];
  const firstDayEnd = orderedRows
    .filter((row) => row.booking_date === firstRow.booking_date)
    .reduce(
      (latest, row) => (row.end_time > latest ? row.end_time : latest),
      firstRow.end_time
    );
  const parentEnd =
    optionalText(data.endTime || data.end_time) || firstDayEnd;
  const resolvedParentStaffId =
    parentStaffId ||
    (new Set(rows.map((row) => row.staff_id).filter(Boolean)).size === 1
      ? rows.find((row) => row.staff_id)?.staff_id || null
      : null);

  const bookingStatus = cleanText(data.status || "booked");

  const hasCoveredItems = rows.some(
    row => Number(row.package_covered) === 1
  );

  if (
    hasCoveredItems &&
    (
      CANCELLED_STATUSES.has(bookingStatus.toLowerCase()) ||
      bookingStatus.toLowerCase() === "completed"
    )
  ) {
    throw new AppError(
      409, "core_booking:package_initial_status_invalid"
    );
  }

  if (
    hasCoveredItems &&
    Number(data.packageSessionsUsed ?? data.package_sessions_used ?? 0) !== 0
  ) {
    throw new AppError(
      400, "core_booking:package_session_count_server_owned"
    );
  }
  const statements = [
    ...bookingAvailabilityGuardStatements(
      salonId,
      availabilityRevision
    ),
    ...bookingPromotionGuardStatements(
      db, salonId, promotionFacts
    ),
    ...referenceAllocation.statements,
    ...packageStatements,
    {
      sql: `INSERT INTO bookings
        (id, public_id, salon_id, client_id, party_id, party_lead_client_id, party_member_order, party_size,
         staff_id, booking_date, start_time, end_time, status, source, notes,
         subtotal_halalas, discount_halalas, total_halalas, payment_status, package_sessions_used,
         created_by_uid, created_at, updated_at, cancelled_at, completed_at, slot_step_min, buffer_min,
         discount_snapshot_json, creation_request_fingerprint)
       VALUES (?, ${db.__fakeD1 ? '?' : "(SELECT CASE WHEN last_number BETWEEN 10423 AND 9007199254740991 THEN 'MK-' || last_number ELSE NULL END FROM booking_counters WHERE salon_id = ?)"}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)`,
      params: [
        bookingId,
        db.__fakeD1 ? publicId : salonId,
        salonId,
        clientId,
        partyId,
        partyLeadClientId,
        partyMemberOrder,
        partySize,
        resolvedParentStaffId,
        firstRow.booking_date,
        firstRow.start_time,
        parentEnd,
        bookingStatus,
        optionalText(data.source) || "dashboard",
        optionalText(data.notes) || null,
        subtotal,
        discount,
        total,
        integer(
          data.packageSessionsUsed ?? data.package_sessions_used,
          "packageSessionsUsed",
          { min: 0, max: 100, fallback: 0 }
        ),
        actorUid || null,
        now,
        now,
        slotStepMin,
        bufferMin,
        discountApplication.discountSnapshotJson,
        creationFingerprint,
      ],
    },
    ...(!db.__fakeD1 ? [{
      sql: `UPDATE bookings
            SET public_id = CASE
              WHEN public_id IS NOT NULL THEN public_id
              ELSE (SELECT json_extract('invalid-reference', '$'))
            END
            WHERE salon_id = ? AND id = ?`,
      params: [salonId, bookingId]
    }] : []),
    ...(guestParticipant ? [{
      sql: `INSERT INTO booking_party_guests
        (id, salon_id, party_id, booking_id, name, email, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        guestParticipant.id,
        salonId,
        partyId,
        bookingId,
        guestParticipant.name,
        guestParticipant.email,
        now,
        now,
      ],
    }] : []),
    ...rows.map((row) => ({
      sql: `INSERT INTO booking_items
        (id, booking_id, salon_id, service_id, service_name_snapshot, staff_id, quantity,
         catalog_unit_price_halalas, unit_price_halalas, total_halalas,
         price_adjustment_reason, price_adjustment_note, price_adjusted_by_uid, price_adjusted_at,
         package_covered, client_package_id, duration_minutes, created_at,
         booking_date, start_time, end_time, cart_item_id, package_reservation_id, discount_halalas, final_total_halalas)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        row.id,
        bookingId,
        salonId,
        row.service_id,
        row.service_name_snapshot,
        row.staff_id,
        row.quantity,
        row.catalog_unit_price_halalas,
        row.unit_price_halalas,
        row.total_halalas,
        row.price_adjustment_reason,
        row.price_adjustment_note,
        row.price_adjusted_by_uid,
        row.price_adjusted_at,
        row.package_covered,
        row.client_package_id,
        row.duration_minutes,
        now,
        row.booking_date,
        row.start_time,
        row.end_time,
        row.cart_item_id,
        row.package_reservation_id,
        discountApplication.allocationsByCartItem.get(row.cart_item_id)?.discountAmountHalalas || 0,
        discountApplication.allocationsByCartItem.get(row.cart_item_id)?.finalAmountHalalas ?? row.total_halalas,
      ],
    })),
    ...lockRows.map((row) => ({
      sql: `INSERT INTO booking_slot_locks
        (salon_id, staff_id, booking_date, slot_time, booking_id, booking_item_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [
        row.salon_id,
        row.staff_id,
        row.booking_date,
        row.slot_time,
        bookingId,
        row.booking_item_id,
        now,
      ],
    })),
  ];

  if (invoiceId) {
    statements.push({
      sql: `INSERT INTO invoices
        (id, salon_id, booking_id, client_id, invoice_number, subtotal_halalas, discount_halalas,
         total_halalas, paid_halalas, status, issued_at, created_at, updated_at, discount_snapshot_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'unpaid', ?, ?, ?, ?)`,
      params: [
        invoiceId,
        salonId,
        bookingId,
        clientId,
        invoiceNumber,
        subtotal,
        discount,
        total,
        now,
        now,
        now,
        discountApplication.discountSnapshotJson,
      ],
    });
  }

  if (discountApplication.discountId) {
    statements.push(...discountUsageStatements(salonId, discountApplication.discountId, now, { id: bookingId, clientId }));
  }

  const creationAudit = auditInsertStatement(salonId, {
    action: "booking_created",
    entityType: "booking",
    entityId: bookingId,
    description: "Core booking created",
    source: "core-booking",
    after: {
      id: bookingId,
      publicId,
      clientId,
      partyId,
      partyLeadClientId,
      partyMemberOrder,
      partySize,
      invoiceId: invoiceId || null,
      status: bookingStatus,
      paymentStatus: "unpaid",
      bookingDate: firstRow.booking_date,
      startTime: firstRow.start_time,
      backdated: firstRow.booking_date < salonTodayISO(),
      subtotalHalalas: subtotal,
      discountHalalas: discount,
      totalHalalas: total,
      itemCount: rows.length,
    },
  }, actor).statement;

  if (!db.__fakeD1) {
    const auditSql = creationAudit.sql;

    // Use the existing audit INSERT's actual after_json
    // column position rather than guessing its bind index.
    const columnMatch = auditSql.match(
      /INSERT\s+INTO\s+audit_logs\s*\(([\s\S]*?)\)\s*VALUES\s*\(([\s\S]*?)\)/i
    );

    if (!columnMatch) {
      throw new AppError(
        500,
        "core_booking:reference_audit_contract_invalid"
      );
    }

    const columns = columnMatch[1]
      .split(",")
      .map(value => value.trim().toLowerCase());

    const values = columnMatch[2]
      .split(",")
      .map(value => value.trim());

    const afterIndex = columns.indexOf("after_json");

    if (
      afterIndex < 0 ||
      columns.length !== values.length ||
      values.some(value => value !== "?") ||
      creationAudit.params.length !== values.length
    ) {
      throw new AppError(
        500,
        "core_booking:reference_audit_contract_invalid"
      );
    }

    values[afterIndex] =
      "json_set(?, '$.publicId', " +
      "(SELECT public_id FROM bookings WHERE salon_id = ? AND id = ?))";

    creationAudit.params.splice(
      afterIndex + 1,
      0,
      salonId,
      bookingId
    );

    creationAudit.sql = auditSql.replace(
      columnMatch[0],
      "INSERT INTO audit_logs (" +
        columnMatch[1] +
        ") VALUES (" +
        values.join(", ") +
        ")"
    );
  }

  statements.push(creationAudit);


  for (const row of rows) {
    if (row.package_covered === 1 || row.unit_price_halalas === row.catalog_unit_price_halalas) continue;
    statements.push(auditInsertStatement(salonId, {
      action: "booking_price_adjusted",
      entityType: "booking_item",
      entityId: row.id,
      description: "Internal booking item price adjusted from catalog price",
      source: "core-booking",
      after: {
        bookingId,
        bookingItemId: row.id,
        serviceId: row.service_id,
        catalogUnitPriceHalalas: row.catalog_unit_price_halalas,
        bookingUnitPriceHalalas: row.unit_price_halalas,
        adjustmentDeltaHalalas:
          row.unit_price_halalas - row.catalog_unit_price_halalas,
        reason: row.price_adjustment_reason,
        note: row.price_adjustment_note,
        adjustedByUid: row.price_adjusted_by_uid,
        adjustedAt: row.price_adjusted_at,
      },
    }, actor).statement);
  }

  for (const action of discountApplication.auditActions || []) {
    statements.push(auditInsertStatement(salonId, {
      action,
      entityType: "booking",
      entityId: bookingId,
      description: "Booking discount verified and applied by Core D1",
      source: "core-booking",
      after: {
        bookingId,
        discountHalalas: discount,
        totalHalalas: total,
      },
      meta: {
        discountSnapshotJson: discountApplication.discountSnapshotJson,
      },
    }, actor).statement);
  }

  try {
    await dbBatch(db, statements);
    referenceAllocation.commitFakeReference();
  } catch (error) {
    if (isBookingAvailabilityConflict(error)) {
      throw bookingAvailabilityConflictError();
    }
    if (/booking_lifecycle_cas_guard\.id/i.test(cleanText(error?.message))) {
      throw new AppError(409, "core_discount:usage_limit_reached");
    }
    const uniqueMessage = cleanText(error?.message).toUpperCase();
    if (uniqueMessage.includes("UNIQUE")) {
      if (requestedBookingId) {
        const existing = await dbFirst(
          db,
          "SELECT * FROM bookings WHERE salon_id = ? AND id = ? LIMIT 1",
          [salonId, bookingId]
        );
        if (existing) {
          assertBookingCreationReplay(existing, creationFingerprint);
          return getBooking(db, salonId, bookingId);
        }
      }
      if (uniqueMessage.includes("BOOKING_SLOT_LOCKS")) {
        const existingLock = await existingSlotLockConflict(db, salonId, lockRows);
        const attemptedLock = existingLock
          ? lockRows.find(
              (row) =>
                row.staff_id === existingLock.staff_id &&
                row.booking_date === existingLock.booking_date &&
                row.slot_time === existingLock.slot_time
            )
          : null;
        const attemptedItem = attemptedLock
          ? rows.find((row) => row.id === attemptedLock.booking_item_id)
          : null;
        throw conflictError({
          conflictType: "staff_slot_conflict",
          source: "slot_lock_unique",
          clientId,
          clientName,
          staffId: cleanText(attemptedLock?.staff_id || existingLock?.staff_id),
          serviceId: cleanText(attemptedItem?.service_id),
          serviceName: cleanText(attemptedItem?.service_name_snapshot),
          bookingDate: cleanText(attemptedLock?.booking_date || existingLock?.booking_date),
          startTime: cleanText(attemptedItem?.start_time),
          endTime: cleanText(attemptedItem?.end_time),
          bufferMin,
          bookingItemId: cleanText(attemptedItem?.id),
          cartItemId: cleanText(attemptedItem?.cart_item_id),
          slotTime: cleanText(existingLock?.slot_time || attemptedLock?.slot_time),
          conflictingBookingId: cleanText(existingLock?.booking_id),
          conflictingBookingPublicId: cleanText(existingLock?.public_id),
          conflictingBookingItemId: cleanText(existingLock?.booking_item_id),
          conflictingServiceId: cleanText(existingLock?.service_id),
          conflictingServiceName: cleanText(existingLock?.service_name_snapshot),
          conflictingStaffId: cleanText(existingLock?.staff_id),
          conflictingBookingDate: cleanText(existingLock?.booking_date),
          conflictingStartTime: cleanText(existingLock?.start_time),
          conflictingEndTime: cleanText(existingLock?.end_time),
        });
      }
    }

if (
      /(?:^|:\s*)core_booking:package_reservation_missing(?=\s*:|\s*$)/.test(
        String(error?.message || "")
      )
    ) {
      throw new AppError(
        409,
        "core_booking:package_reservation_missing"
      );
    }

    throw error;
  }
  return getBooking(db, salonId, bookingId);
}



function bookingRevisionGuardStatements(salonId, booking, allowFinancialTimestampChange) {
  const revision = Number(booking.lifecycle_revision ?? 0);

  if (
    !Number.isSafeInteger(revision) ||
    revision < 0
  ) {
    throw new AppError(
      409,
      "core_booking:lifecycle_revision_invalid"
    );
  }

  return [{
    sql: `INSERT INTO booking_lifecycle_cas_guard (id)
      SELECT NULL
      WHERE NOT EXISTS (
        SELECT 1
        FROM bookings
        WHERE salon_id = ?
          AND id = ?
          AND status IS ?
          ${allowFinancialTimestampChange ? "" : "AND updated_at IS ?"}
          AND lifecycle_revision = ?
          AND deleted_at IS NULL
      )`,
    params: [
      salonId,
      booking.id,
      booking.status,
      ...(allowFinancialTimestampChange ? [] : [booking.updated_at]),
      revision
    ]
  }];
}

async function commitBookingLifecycle(db, salonId, booking, action, statements, execution, options = {}) {
  const changed = statements.length > 0;
  const revision = Number(booking.lifecycle_revision ?? 0) + Number(changed);
  const receipt = bookingExecutionStatements(
    execution, salonId, booking, options.routeAction ?? action, revision, changed ? "applied" : "no_op"
  );
  try {
    await dbBatch(db, [
      ...bookingRevisionGuardStatements(salonId, booking, options.allowFinancialTimestampChange),
      ...(options.preconditions ?? []),
      ...await bookingReconciliationStartStatements(db, execution, changed),
      ...statements,
      ...receipt,
    ]);
  } catch (error) {
    if (isBookingAvailabilityConflict(error)) {
      throw bookingAvailabilityConflictError();
    }

    if (/booking_lifecycle_cas_guard\.id/i.test(cleanText(error?.message))) {
      throw new AppError(409, options.conflictCode ?? "core_booking:concurrent_modification");
    }
    throw error;
  }
}

export async function rescheduleBooking(db, salonId, idValue, data, execution) {
  const bookingId = requiredId(idValue);
  const booking = await getBooking(db, salonId, bookingId);
  const currentStatus = cleanText(booking.status).toLowerCase();
  if (CANCELLED_STATUSES.has(currentStatus) || currentStatus === "completed") {
    throw new AppError(409, "core_booking:reschedule_status_blocked");
  }

  const slotStepMin = integer(
    data.slotStepMin ?? data.slot_step_min ?? booking.slot_step_min,
    "slotStepMin",
    { min: 5, max: 120, fallback: 10 }
  );
  const bufferMin = integer(
    data.bufferMin ?? data.buffer_min ?? booking.buffer_min,
    "bufferMin",
    { min: 0, max: 240, fallback: 0 }
  );
  const requestedItems = Array.isArray(data.items) ? data.items : [];
  const requestedById = new Map(
    requestedItems
      .filter((item) => item && (item.id || item.bookingItemId || item.booking_item_id))
      .map((item) => [cleanText(item.id || item.bookingItemId || item.booking_item_id), item])
  );
  const defaultDate = optionalText(data.bookingDate || data.booking_date || data.date);
  const defaultStart = optionalText(data.startTime || data.start_time || data.time);
  const defaultStaff = data.staffId === null || data.staff_id === null
    ? null
    : optionalText(data.staffId || data.staff_id);

  const availabilityRevision =
    await readBookingAvailabilityRevision(db, salonId);

  const nextItems = [];
  const lockRows = [];
  const localLocks = new Set();
  let cursorDate = defaultDate || booking.booking_date;
  let cursorTime = defaultStart || booking.start_time;

  for (let index = 0; index < booking.items.length; index += 1) {
    const current = booking.items[index];
    const patch = requestedById.get(current.id) || requestedItems[index] || {};
    const requestedServiceId =
      requiredId(patch.serviceId || patch.service_id || current.service_id);

    const quantity = integer(
      patch.quantity ?? current.quantity,
      "quantity",
      { min: 1, max: 20, fallback: 1 }
    );

    if (
      requestedServiceId !== current.service_id ||
      quantity !== Number(current.quantity)
    ) {
      throw new AppError(
        409,
        Number(current.package_covered) === 1
          ? "core_booking:package_reservation_review_required"
          : "core_booking:reschedule_price_change_not_allowed"
      );
    }

    const service = await getService(
      db, salonId, current.service_id
    );

    if (!serviceIsActive(service)) {
      throw new AppError(409, "core_booking:service_inactive");
    }
    const durationMinutes = integer(
      patch.durationMinutes ?? patch.duration_minutes ?? current.duration_minutes ?? Number(service.duration_minutes || 0) * quantity,
      "durationMinutes",
      { min: 1, max: 24 * 60 }
    );
    const bookingDate = validDate(
      patch.bookingDate || patch.booking_date || patch.date || (index === 0 ? defaultDate : "") || current.booking_date || cursorDate,
      `items[${index}].bookingDate`
    );
    const startTime = validTime(
      patch.startTime || patch.start_time || patch.time || (index === 0 ? defaultStart : "") ||
        (defaultStart && bookingDate === cursorDate ? cursorTime : "") || current.start_time,
      `items[${index}].startTime`
    );
    const endTime = validTime(
      patch.endTime || patch.end_time || addMinutes(startTime, durationMinutes),
      `items[${index}].endTime`
    );
    if (timeToMinutes(endTime) <= timeToMinutes(startTime)) {
      throw new AppError(400, "core_booking:invalid_time_range");
    }
    if (timeToMinutes(startTime) % slotStepMin !== 0) {
      throw new AppError(400, "core_booking:invalid_slot_alignment");
    }
    const staffId = patch.staffId === null || patch.staff_id === null
      ? null
      : optionalText(patch.staffId || patch.staff_id) || defaultStaff || current.staff_id || booking.staff_id || null;
    if (staffId && !(await staffCanPerformService(db, salonId, staffId, service.id))) {
      throw new AppError(409, "core_booking:staff_service_not_assigned");
    }
    await assertStaffRangeAvailable(
      db,
      salonId,
      staffId,
      bookingDate,
      startTime,
      addMinutes(endTime, bufferMin),
      bookingId
    );

    if (staffId) {
      for (const slotTime of occupiedSlotTimes(startTime, endTime, LOCK_GRANULARITY_MIN, bufferMin)) {
        const lockKey = `${staffId}\u0000${bookingDate}\u0000${slotTime}`;
        if (localLocks.has(lockKey)) throw conflictError();
        localLocks.add(lockKey);
        lockRows.push({
          salon_id: salonId,
          staff_id: staffId,
          booking_date: bookingDate,
          slot_time: slotTime,
          booking_id: bookingId,
          booking_item_id: current.id,
          created_at: nowIso(),
        });
      }
    }

    nextItems.push({
      id: current.id,
      service_id: service.id,
      service_name_snapshot: current.service_name_snapshot,
      staff_id: staffId,
      quantity,
      duration_minutes: durationMinutes,
      booking_date: bookingDate,
      start_time: startTime,
      end_time: endTime,
    });
    cursorDate = bookingDate;
    cursorTime = endTime;
  }

  const ordered = [...nextItems].sort((left, right) =>
    compareDateTime(left.booking_date, left.start_time, right.booking_date, right.start_time)
  );
  const first = ordered[0];
  const parentEnd = ordered
    .filter((item) => item.booking_date === first.booking_date)
    .reduce((latest, item) => item.end_time > latest ? item.end_time : latest, first.end_time);
  const parentStaffId = new Set(nextItems.map((item) => item.staff_id).filter(Boolean)).size === 1
    ? nextItems.find((item) => item.staff_id)?.staff_id || null
    : null;
  const now = nowIso();
  const statements = [
    { sql: "DELETE FROM booking_slot_locks WHERE salon_id = ? AND booking_id = ?", params: [salonId, bookingId] },
    ...nextItems.map((item) => ({
      sql: `UPDATE booking_items
               SET service_id = ?, service_name_snapshot = ?, staff_id = ?, quantity = ?, duration_minutes = ?,
                   booking_date = ?, start_time = ?, end_time = ?
             WHERE salon_id = ? AND booking_id = ? AND id = ?`,
      params: [item.service_id, item.service_name_snapshot, item.staff_id, item.quantity, item.duration_minutes,
        item.booking_date, item.start_time, item.end_time, salonId, bookingId, item.id],
    })),
    {
      sql: `UPDATE bookings
               SET staff_id = ?, booking_date = ?, start_time = ?, end_time = ?, slot_step_min = ?, buffer_min = ?,
                   notes = COALESCE(?, notes), updated_at = ?,
                   lifecycle_revision = lifecycle_revision + 1
             WHERE salon_id = ? AND id = ?`,
      params: [parentStaffId, first.booking_date, first.start_time, parentEnd, slotStepMin, bufferMin,
        optionalText(data.notes) || null, now, salonId, bookingId],
    },
    ...lockRows.map((row) => ({
      sql: `INSERT INTO booking_slot_locks
        (salon_id, staff_id, booking_date, slot_time, booking_id, booking_item_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [row.salon_id, row.staff_id, row.booking_date, row.slot_time, row.booking_id, row.booking_item_id, row.created_at],
    })),
  ];
  try {
    await commitBookingLifecycle(
      db, salonId, booking, "reschedule", statements, execution,
      {
        preconditions: bookingAvailabilityGuardStatements(
          salonId,
          availabilityRevision
        ),
      }
    );
  } catch (error) {
    if (cleanText(error?.message).toUpperCase().includes("UNIQUE")) throw conflictError();
    throw error;
  }
  return getBooking(db, salonId, bookingId);
}

function bookingPaymentStatus(totalHalalas, paidHalalas) {
  if (paidHalalas <= 0) return "unpaid";
  if (paidHalalas >= totalHalalas) return "paid";
  return "partial";
}

function normalizeEditPaymentRows(data, paidHalalas) {
  if (paidHalalas <= 0) return [];
  const supported = new Set(["cash", "card", "transfer", "other"]);
  const rawBreakdown =
    data.paymentBreakdown && typeof data.paymentBreakdown === "object"
      ? data.paymentBreakdown
      : data.payment_breakdown && typeof data.payment_breakdown === "object"
        ? data.payment_breakdown
        : null;

  if (rawBreakdown) {
    const rows = Object.entries(rawBreakdown)
      .map(([method, amount]) => ({
        method: cleanText(method).toLowerCase(),
        amountHalalas: Math.max(0, Math.round(Number(amount || 0) * 100)),
      }))
      .filter((row) => supported.has(row.method) && row.amountHalalas > 0);
    const total = rows.reduce((sum, row) => sum + row.amountHalalas, 0);
    if (rows.length && total !== paidHalalas) {
      throw new AppError(400, "core_booking:payment_breakdown_mismatch");
    }
    if (rows.length) return rows;
  }

  const requestedMethod = cleanText(data.paymentMethod || data.payment_method).toLowerCase();
  const method = supported.has(requestedMethod) ? requestedMethod : "cash";
  return [{ method, amountHalalas: paidHalalas }];
}

export async function patchBooking(
  db,
  salonId,
  id,
  data,
  actor = {},
  options = {}
) {
  const directPriceMutation = [
    data.subtotalHalalas,
    data.subtotal_halalas,
    data.discountHalalas,
    data.discount_halalas,
    data.totalHalalas,
    data.total_halalas,
  ].some((value) => value !== undefined);
  if (directPriceMutation) {
    throw new AppError(
      400,
      "core_booking:direct_price_mutation_forbidden",
      "Booking subtotal, discount and total are derived from item-level pricing and cannot be patched directly."
    );
  }

  if (cleanText(data.status).toLowerCase() === "cancelled") {
    return cancelBooking(db, salonId, id, data.reason || data.notes || "", actor, options.execution, "patch");
  }

  const bookingId = requiredId(id);
  const before = await getBooking(db, salonId, bookingId);

  const coveredLifecycle = (before.items || []).some(
    item => Number(item.package_covered) === 1
  );

  if (coveredLifecycle) {
    if (
      data.packageSessionsUsed !== undefined ||
      data.package_sessions_used !== undefined
    ) {
      throw new AppError(
        400, "core_booking:package_session_count_server_owned"
      );
    }

    const previousStatus = cleanText(before.status).toLowerCase();
    const requestedStatus = cleanText(data.status).toLowerCase();

    if (
      data.status !== undefined &&
      requestedStatus !== previousStatus
    ) {
      if (
        previousStatus === "completed" ||
        CANCELLED_STATUSES.has(previousStatus)
      ) {
        throw new AppError(
          409, "core_booking:package_transition_conflict"
        );
      }

      if (
        requestedStatus === "completed" ||
        CANCELLED_STATUSES.has(requestedStatus)
      ) {
        throw new AppError(
          409, "core_booking:package_lifecycle_endpoint_required"
        );
      }
    }
  }

  const hasOperationalEdit = [
    data.bookingDate,
    data.booking_date,
    data.date,
    data.startTime,
    data.start_time,
    data.time,
    data.endTime,
    data.end_time,
    data.staffId,
    data.staff_id,
    data.serviceId,
    data.service_id,
    data.durationMinutes,
    data.duration_minutes,
    data.clientName,
    data.client_name,
    data.clientPhone,
    data.client_phone,
    data.paidHalalas,
    data.paid_halalas,
    data.paymentMethod,
    data.payment_method,
    data.paymentBreakdown,
    data.payment_breakdown,
    data.reconcilePayment,
    data.bookingItemId,
    data.booking_item_id,
    data.bookingItemPriceHalalas,
    data.booking_item_price_halalas,
    data.bookingItemDiscountHalalas,
    data.booking_item_discount_halalas,
    data.priceAdjustmentReason,
    data.price_adjustment_reason,
    data.priceAdjustmentNote,
    data.price_adjustment_note,
  ].some((value) => value !== undefined);

  const hasRequestedPaymentStatus =
    data.paymentStatus !== undefined || data.payment_status !== undefined;
  const hasExplicitPaymentReconciliation =
    data.reconcilePayment === true ||
    data.paidHalalas !== undefined ||
    data.paid_halalas !== undefined ||
    data.paymentMethod !== undefined ||
    data.payment_method !== undefined ||
    data.paymentBreakdown !== undefined ||
    data.payment_breakdown !== undefined;

  if (hasRequestedPaymentStatus && !hasExplicitPaymentReconciliation) {
    // A booking's payment status is a projection of settled invoice money.
    // Including unrelated operational edits must not bypass this restriction.
    // Explicit legacy payment reconciliation remains unchanged until the
    // audited replacement flow is implemented.
    throw new AppError(400, "core_booking:direct_payment_status_mutation_forbidden");
  }

  if (!hasOperationalEdit) {
    const fields = {
      status: data.status === undefined ? undefined : cleanText(data.status),
      notes: data.notes === undefined ? undefined : optionalText(data.notes) || null,
      admin_notes: data.adminNotes === undefined && data.admin_notes === undefined
        ? undefined : optionalText(data.adminNotes ?? data.admin_notes) || null,
    };
    const entries = Object.entries(fields).filter(
      ([field, value]) => value !== undefined && value !== (before[field] ?? null)
    );
    const statements = entries.length ? [{
      sql: "UPDATE bookings SET " + entries.map(([field]) => field + " = ?").join(", ") +
        ", updated_at = ?, lifecycle_revision = lifecycle_revision + 1" +
        " WHERE salon_id = ? AND id = ? AND lifecycle_revision = ?",
      params: [...entries.map(([, value]) => value), nowIso(), salonId, bookingId, Number(before.lifecycle_revision ?? 0)],
    }] : [];
    await commitBookingLifecycle(db, salonId, before, "patch", statements, options.execution);
    return getBooking(db, salonId, bookingId);
  }

  const requestedBookingItemId = optionalText(
    data.bookingItemId || data.booking_item_id
  );
  const hasBookingItemPriceMutation =
    data.bookingItemPriceHalalas !== undefined ||
    data.booking_item_price_halalas !== undefined;

  const hasBookingItemDiscountMutation =
    data.bookingItemDiscountHalalas !== undefined ||
    data.booking_item_discount_halalas !== undefined;

  if (
    (
      hasBookingItemPriceMutation ||
      hasBookingItemDiscountMutation
    ) &&
    !requestedBookingItemId
  ) {
    throw new AppError(
      400,
      "core_booking:booking_item_id_required"
    );
  }

  const currentItem = requestedBookingItemId
    ? before.items?.find(
        (item) =>
          cleanText(item.id) ===
          requestedBookingItemId
      )
    : before.items?.[0];

  if (!currentItem) {
    throw new AppError(
      409,
      "core_booking:item_missing"
    );
  }

  const serviceId = requiredId(
    data.serviceId || data.service_id || currentItem.service_id,
    "serviceId"
  );
  const availabilityRevision =
    await readBookingAvailabilityRevision(db, salonId);

  const service = await getService(db, salonId, serviceId);
  if (!serviceIsActive(service)) {
    throw new AppError(409, "core_booking:service_inactive");
  }

  const bookingDate = validDate(
    data.bookingDate || data.booking_date || data.date || before.booking_date,
    "bookingDate"
  );
  const startTime = validTime(
    data.startTime || data.start_time || data.time || before.start_time,
    "startTime"
  );
  const durationMinutes = integer(
    data.durationMinutes ??
      data.duration_minutes ??
      currentItem.duration_minutes ??
      service.duration_minutes,
    "durationMinutes",
    { min: 1, max: 24 * 60 }
  );
  const endTime = validTime(
    data.endTime || data.end_time || addMinutes(startTime, durationMinutes),
    "endTime"
  );
  if (timeToMinutes(endTime) <= timeToMinutes(startTime)) {
    throw new AppError(400, "core_booking:invalid_time_range");
  }

  const staffId =
    data.staffId === null || data.staff_id === null
      ? null
      : optionalText(data.staffId || data.staff_id) ||
        currentItem.staff_id ||
        before.staff_id ||
        null;
  const currentStatus = cleanText(before.status).toLowerCase();
  const shouldHoldSlots =
    !CANCELLED_STATUSES.has(currentStatus) && currentStatus !== "completed";
  const slotStepMin = integer(
    data.slotStepMin ?? data.slot_step_min ?? before.slot_step_min,
    "slotStepMin",
    { min: 5, max: 120, fallback: 10 }
  );
  const bufferMin = integer(
    data.bufferMin ?? data.buffer_min ?? before.buffer_min,
    "bufferMin",
    { min: 0, max: 240, fallback: 0 }
  );

  if (shouldHoldSlots) {
    if (timeToMinutes(startTime) % slotStepMin !== 0) {
      throw new AppError(400, "core_booking:invalid_slot_alignment");
    }
    if (staffId && !(await staffCanPerformService(db, salonId, staffId, service.id))) {
      throw new AppError(409, "core_booking:staff_service_not_assigned");
    }
    await assertStaffRangeAvailable(
      db,
      salonId,
      staffId,
      bookingDate,
      startTime,
      addMinutes(endTime, bufferMin),
      bookingId
    );
  }

  const previousTotalHalalas = Number(
    before.total_halalas || 0
  );
  const discountHalalas = Number(
    before.discount_halalas || 0
  );
  const previousSubtotalHalalas = Number(
    before.subtotal_halalas ??
      previousTotalHalalas + discountHalalas
  );

  const quantity = Math.max(
    1,
    Number(currentItem.quantity || 1)
  );

  const currentItemUnitHalalas = Number(
    currentItem.unit_price_halalas || 0
  );

  const currentItemTotalHalalas = Number(
    currentItem.total_halalas ??
      currentItemUnitHalalas * quantity
  );

  const currentItemDiscountHalalas = Number(
    currentItem.discount_halalas || 0
  );

  const nextItemUnitHalalas =
    hasBookingItemPriceMutation
      ? integer(
          data.bookingItemPriceHalalas ??
            data.booking_item_price_halalas,
          "bookingItemPriceHalalas",
          { min: 0, max: 10_000_000 }
        )
      : currentItemUnitHalalas;

  const priceChanged =
    nextItemUnitHalalas !==
    currentItemUnitHalalas;

  const catalogUnitHalalas = Number(
    cleanText(currentItem.service_id) ===
      cleanText(service.id)
      ? currentItem.catalog_unit_price_halalas ??
          service.price_halalas ??
          nextItemUnitHalalas
      : service.price_halalas ??
          nextItemUnitHalalas
  );

  const backToCatalog =
    nextItemUnitHalalas ===
    catalogUnitHalalas;

  const requestedAdjustmentReason = cleanText(
    data.priceAdjustmentReason ??
      data.price_adjustment_reason
  ).toLowerCase();

  const requestedAdjustmentNote =
    optionalText(
      data.priceAdjustmentNote ??
        data.price_adjustment_note
    ) || null;

  if (
    priceChanged &&
    options?.allowPriceAdjustment !== true
  ) {
    throw new AppError(
      403,
      "core_booking:price_adjustment_forbidden",
      "Booking item price adjustment requires bookings.price.adjust"
    );
  }

  if (
    priceChanged &&
    !backToCatalog &&
    !PRICE_ADJUSTMENT_REASONS.has(
      requestedAdjustmentReason
    )
  ) {
    throw new AppError(
      400,
      "core_booking:price_adjustment_reason_required"
    );
  }

  const nextItemTotalHalalas =
    nextItemUnitHalalas * quantity;

  const nextItemDiscountHalalas =
    hasBookingItemDiscountMutation
      ? integer(
          data.bookingItemDiscountHalalas ??
            data.booking_item_discount_halalas,
          "bookingItemDiscountHalalas",
          { min: 0, max: 10_000_000 }
        )
      : currentItemDiscountHalalas;

  const discountChanged =
    nextItemDiscountHalalas !==
    currentItemDiscountHalalas;

  if (
    discountChanged &&
    options?.allowDiscountAdjustment !== true
  ) {
    throw new AppError(
      403,
      "core_booking:discount_adjustment_forbidden",
      "Booking item discount adjustment requires bookings.discount.apply"
    );
  }

  if (
    nextItemDiscountHalalas >
    nextItemTotalHalalas
  ) {
    throw new AppError(
      409,
      "core_booking:discount_exceeds_item_total"
    );
  }

  const nextItemFinalHalalas = Math.max(
    0,
    nextItemTotalHalalas -
      nextItemDiscountHalalas
  );

  const subtotalHalalas = Math.max(
    0,
    previousSubtotalHalalas +
      nextItemTotalHalalas -
      currentItemTotalHalalas
  );

  const nextDiscountHalalas = Math.max(
    0,
    discountHalalas +
      nextItemDiscountHalalas -
      currentItemDiscountHalalas
  );

  const requestedTotal = Math.max(
    0,
    subtotalHalalas - nextDiscountHalalas
  );

  const financialTotalChanged =
    priceChanged || discountChanged;

  const actorUid = cleanText(
    typeof actor === "string"
      ? actor
      : actor?.uid
  );

  const storedAdjustmentReason = priceChanged
    ? backToCatalog
      ? null
      : requestedAdjustmentReason
    : currentItem.price_adjustment_reason || null;

  const storedAdjustmentNote = priceChanged
    ? backToCatalog
      ? null
      : requestedAdjustmentNote
    : currentItem.price_adjustment_note || null;

  const storedAdjustedByUid = priceChanged
    ? backToCatalog
      ? null
      : actorUid || null
    : currentItem.price_adjusted_by_uid || null;

  const storedAdjustedAt = priceChanged
    ? backToCatalog
      ? null
      : nowIso()
    : currentItem.price_adjusted_at || null;
  const invoice = await dbFirst(
    db,
    "SELECT * FROM invoices WHERE salon_id = ? AND booking_id = ? ORDER BY issued_at DESC LIMIT 1",
    [salonId, bookingId]
  );

  const existingPaidHalalas = Number(
    invoice?.paid_halalas ||
      before.paid_halalas ||
      0
  );

  if (
    financialTotalChanged &&
    existingPaidHalalas > requestedTotal
  ) {
    throw new AppError(
      409,
      "core_booking:price_below_paid_amount"
    );
  }

  const shouldReconcilePayment =
    data.reconcilePayment === true ||
    data.paidHalalas !== undefined ||
    data.paid_halalas !== undefined ||
    data.paymentMethod !== undefined ||
    data.payment_method !== undefined ||
    data.paymentBreakdown !== undefined ||
    data.payment_breakdown !== undefined;
  if (shouldReconcilePayment && !invoice) {
    throw new AppError(409, "core_booking:payment_invoice_required");
  }
  const paidHalalas = shouldReconcilePayment
    ? integer(data.paidHalalas ?? data.paid_halalas ?? 0, "paidHalalas", {
        min: 0,
        max: requestedTotal,
      })
    : existingPaidHalalas;
  if (
    !shouldReconcilePayment &&
    paidHalalas > requestedTotal
  ) {
    throw new AppError(
      409,
      "core_booking:price_below_paid_amount"
    );
  }

  const paymentStatus = bookingPaymentStatus(
    requestedTotal,
    paidHalalas
  );
  const clientName =
    data.clientName === undefined && data.client_name === undefined
      ? undefined
      : cleanText(data.clientName || data.client_name);
  const rawClientPhone =
    data.clientPhone === undefined && data.client_phone === undefined
      ? undefined
      : cleanText(data.clientPhone || data.client_phone);
  const clientPhone =
    rawClientPhone === undefined
      ? undefined
      : rawClientPhone
        ? normalizePhone(rawClientPhone)
        : null;
  if (rawClientPhone && !clientPhone) {
    throw new AppError(400, "core_booking:invalid_client_phone");
  }

  const now = nowIso();
  const statements = [
    {
      sql: "DELETE FROM booking_slot_locks WHERE salon_id = ? AND booking_id = ?",
      params: [salonId, bookingId],
    },
    {
      sql: `UPDATE booking_items
               SET service_id = ?, service_name_snapshot = ?, staff_id = ?, duration_minutes = ?,
                   booking_date = ?, start_time = ?, end_time = ?, unit_price_halalas = ?,
                   total_halalas = ?, discount_halalas = ?, final_total_halalas = ?,
                   price_adjustment_reason = ?, price_adjustment_note = ?,
                   price_adjusted_by_uid = ?, price_adjusted_at = ?
             WHERE salon_id = ? AND booking_id = ? AND id = ?`,
      params: [
        service.id,
        service.name,
        staffId,
        durationMinutes,
        bookingDate,
        startTime,
        endTime,
        nextItemUnitHalalas,
        nextItemTotalHalalas,
        nextItemDiscountHalalas,
        nextItemFinalHalalas,
        storedAdjustmentReason,
        storedAdjustmentNote,
        storedAdjustedByUid,
        storedAdjustedAt,
        salonId,
        bookingId,
        currentItem.id,
      ],
    },
    {
      sql: `UPDATE bookings
               SET staff_id = ?, booking_date = ?, start_time = ?, end_time = ?,
                   notes = ?, admin_notes = ?, subtotal_halalas = ?, discount_halalas = ?, total_halalas = ?, payment_status = ?,
                   slot_step_min = ?, buffer_min = ?, updated_at = ?,
                   lifecycle_revision = lifecycle_revision + 1
             WHERE salon_id = ? AND id = ? AND lifecycle_revision = ?`,
      params: [
        staffId,
        bookingDate,
        startTime,
        endTime,
        data.notes === undefined ? before.notes || null : optionalText(data.notes) || null,
        data.adminNotes === undefined && data.admin_notes === undefined
          ? before.admin_notes || null
          : optionalText(data.adminNotes ?? data.admin_notes) || null,
        subtotalHalalas,
        nextDiscountHalalas,
        requestedTotal,
        paymentStatus,
        slotStepMin,
        bufferMin,
        now,
        salonId,
        bookingId,
        Number(before.lifecycle_revision || 0),
      ],
    },
    {
      sql: `INSERT INTO booking_lifecycle_cas_guard (id)
            SELECT NULL WHERE changes() <> 1`,
      params: [],
    },
  ];

  if (shouldReconcilePayment) {
    // Temporary fail-closed boundary until corrections use a dedicated,
    // immutable financial ledger. Initial settlement is still allowed when
    // NO settled money or finance history exists. Guard inside the same D1
    // batch as the payment writes: a payment/refund committed after preflight
    // must never be deleted by the legacy replacement statements below.
    // The NOT NULL invoice constraint aborts the ENTIRE D1 batch atomically.
    statements.unshift({
      sql: `UPDATE invoices
                SET paid_halalas = CASE WHEN
                  paid_halalas <> 0
                  OR EXISTS (
                    SELECT 1 FROM payments
                    WHERE salon_id = ? AND (booking_id = ? OR invoice_id = ?)
                  )
                  OR EXISTS (
                    SELECT 1 FROM income_entries
                    WHERE salon_id = ?
                      AND (booking_id = ? OR invoice_id = ?)
                  )
                  OR EXISTS (
                    SELECT 1 FROM refunds
                    WHERE salon_id = ? AND (booking_id = ? OR invoice_id = ?)
                  )
                  THEN NULL ELSE paid_halalas END
              WHERE salon_id = ? AND id = ?`,
      params: [
        salonId, bookingId, invoice.id,
        salonId, bookingId, invoice.id,
        salonId, bookingId, invoice.id,
        salonId, invoice.id,
      ],
    });
  }

  if (clientName !== undefined || clientPhone !== undefined) {
    statements.push({
      sql: `UPDATE clients
               SET name = ?, phone_normalized = ?, updated_at = ?
             WHERE salon_id = ? AND id = ?`,
      params: [
        clientName || before.client_name || "عميلة",
        clientPhone === undefined ? before.client_phone || null : clientPhone,
        now,
        salonId,
        before.client_id,
      ],
    });
  }

  if (invoice) {
    if (shouldReconcilePayment) {
      // Legacy financial correction remains a separate, explicitly guarded path.
      // It must be migrated to an immutable payment-correction ledger.
      statements.push({
        sql: `UPDATE invoices
                 SET subtotal_halalas = ?, discount_halalas = ?, total_halalas = ?,
                     paid_halalas = ?, status = ?, updated_at = ?
               WHERE salon_id = ? AND id = ?`,
        params: [
          subtotalHalalas,
          nextDiscountHalalas,
          requestedTotal,
          paidHalalas,
          paymentStatus,
          now,
          salonId,
          invoice.id,
        ],
      });
    } else {
      // Never overwrite a concurrently committed payment when editing a
      // booking's staff, client, schedule, item, price or discount.
      // Derive invoice status from the live paid balance inside the D1 batch.
      statements.push({
        // A booking-price/discount edit must check the collected amount at
        // COMMIT time. The NOT NULL invoice constraint makes an unsafe price
        // reduction fail the entire D1 batch rather than silently overpaying
        // a newly reduced total after a concurrent payment was posted.
        // Do not apply the floor to ordinary operational edits: historical
        // legitimate overpayments must be preserved.
        sql: `UPDATE invoices
                 SET subtotal_halalas = ?, discount_halalas = ?,
                     total_halalas = ${financialTotalChanged
                       ? 'CASE WHEN paid_halalas > ? THEN NULL ELSE ? END'
                       : '?'},
                     status = CASE
                       WHEN paid_halalas <= 0 THEN 'unpaid'
                       WHEN paid_halalas >= ? THEN 'paid'
                       ELSE 'partial' END,
                     updated_at = ?
               WHERE salon_id = ? AND id = ?`,
        params: [
          subtotalHalalas,
          nextDiscountHalalas,
          ...(financialTotalChanged ? [requestedTotal] : []),
          requestedTotal,
          requestedTotal,
          now,
          salonId,
          invoice.id,
        ],
      });
    }

    // The earlier booking UPDATE is for operational details. Its payment
    // snapshot can become stale during concurrent payments; re-read the
    // invoice's committed status within the same D1 transaction.
    statements.push({
      sql: `UPDATE bookings SET payment_status = (
        SELECT status FROM invoices WHERE salon_id = ? AND id = ?
      ), updated_at = ? WHERE salon_id = ? AND id = ?`,
      params: [salonId, invoice.id, now, salonId, bookingId],
    });
  }

  if (shouldReconcilePayment) {
    statements.push(
      {
        sql: "DELETE FROM income_entries WHERE salon_id = ? AND booking_id = ? AND payment_id IS NOT NULL",
        params: [salonId, bookingId],
      },
      {
        sql: "DELETE FROM payments WHERE salon_id = ? AND booking_id = ?",
        params: [salonId, bookingId],
      }
    );

    const paymentRows = normalizeEditPaymentRows(data, paidHalalas);
    for (const row of paymentRows) {
      const paymentId = generatedId("payment");
      const incomeId = generatedId("income");
      statements.push(
        {
          sql: `INSERT INTO payments
            (id, salon_id, invoice_id, booking_id, client_id, method, amount_halalas, status,
             provider, provider_reference, idempotency_key, paid_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          params: [
            paymentId,
            salonId,
            invoice?.id || null,
            bookingId,
            before.client_id,
            row.method,
            row.amountHalalas,
            "paid",
            "dashboard_edit",
            null,
            null,
            now,
            now,
          ],
        },
        {
          sql: `INSERT INTO income_entries
            (id, salon_id, booking_id, invoice_id, payment_id, amount_halalas, category, description,
             method, payment_breakdown_json, source, note, occurred_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'payment', ?, ?, ?, 'booking', ?, ?, ?)`,
          params: [
            incomeId,
            salonId,
            bookingId,
            invoice?.id || null,
            paymentId,
            row.amountHalalas,
            `Payment ${row.method}`,
            row.method,
            JSON.stringify({ [row.method]: row.amountHalalas / 100 }),
            `booking_edit_payment:${row.method}`,
            now,
            now,
          ],
        }
      );
    }
  }

  if (shouldHoldSlots && staffId) {
    for (const slotTime of occupiedSlotTimes(
      startTime,
      endTime,
      LOCK_GRANULARITY_MIN,
      bufferMin
    )) {
      statements.push({
        sql: `INSERT INTO booking_slot_locks
          (salon_id, staff_id, booking_date, slot_time, booking_id, booking_item_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        params: [
          salonId,
          staffId,
          bookingDate,
          slotTime,
          bookingId,
          currentItem.id,
          now,
        ],
      });
    }
  }

  if (priceChanged) {
    statements.push(
      auditInsertStatement(
        salonId,
        {
          action: "booking_price_adjusted",
          entityType: "booking_item",
          entityId: currentItem.id,
          description:
            "Booking item price adjusted from dashboard",
          source: "dashboard",
          before: {
            bookingId,
            bookingItemId: currentItem.id,
            catalogUnitPriceHalalas:
              catalogUnitHalalas,
            bookingUnitPriceHalalas:
              currentItemUnitHalalas,
            totalHalalas:
              currentItemTotalHalalas,
          },
          after: {
            bookingId,
            bookingItemId: currentItem.id,
            catalogUnitPriceHalalas:
              catalogUnitHalalas,
            bookingUnitPriceHalalas:
              nextItemUnitHalalas,
            totalHalalas:
              nextItemTotalHalalas,
            adjustmentDeltaHalalas:
              nextItemUnitHalalas -
              currentItemUnitHalalas,
            reason: backToCatalog
              ? "catalog_restored"
              : requestedAdjustmentReason,
            note: requestedAdjustmentNote,
          },
        },
        actor
      ).statement
    );
  }

  if (discountChanged) {
    statements.push(
      auditInsertStatement(
        salonId,
        {
          action: "booking_discount_adjusted",
          entityType: "booking_item",
          entityId: currentItem.id,
          description:
            "Booking item discount adjusted from dashboard",
          source: "dashboard",
          before: {
            bookingId,
            bookingItemId: currentItem.id,
            discountHalalas:
              currentItemDiscountHalalas,
            finalTotalHalalas:
              Math.max(
                0,
                currentItemTotalHalalas -
                  currentItemDiscountHalalas
              ),
          },
          after: {
            bookingId,
            bookingItemId: currentItem.id,
            discountHalalas:
              nextItemDiscountHalalas,
            finalTotalHalalas:
              nextItemFinalHalalas,
            adjustmentDeltaHalalas:
              nextItemDiscountHalalas -
              currentItemDiscountHalalas,
          },
        },
        actor
      ).statement
    );
  }

  statements.push(
    auditInsertStatement(
      salonId,
      {
        action: "details_updated",
        entityType: "booking",
        entityId: bookingId,
        description: "Booking details updated from dashboard",
        source: "dashboard",
        before,
        after: {
          clientName: clientName ?? before.client_name,
          clientPhone: clientPhone === undefined ? before.client_phone : clientPhone,
          staffId,
          bookingDate,
          startTime,
          endTime,
          serviceId: service.id,
          serviceName: service.name,
          durationMinutes,
          subtotalHalalas,
          discountHalalas:
            nextDiscountHalalas,
          totalHalalas: requestedTotal,
          paidHalalas,
          paymentStatus,
        },
      },
      actor
    ).statement
  );

  try {
    await commitBookingLifecycle(db, salonId, before, "patch", statements, options.execution, {
      // The financial branches below use the live invoice and settlement guards in the same batch.
      preconditions: bookingAvailabilityGuardStatements(
        salonId,
        availabilityRevision
      ),
      allowFinancialTimestampChange: !coveredLifecycle,
    });
  } catch (error) {
    if (
      shouldReconcilePayment &&
      /NOT NULL constraint failed:\s*invoices\.paid_halalas/i.test(cleanText(error?.message))
    ) {
      throw new AppError(
        409,
        "core_booking:payment_history_immutable",
        "Existing settled payment history cannot be replaced by booking PATCH."
      );
    }
    // D1's NOT NULL constraint is the transaction-wide guard above. Turn
    // the rejected concurrent price reduction into the existing stable Core
    // conflict contract; the complete batch has already rolled back.
    if (
      financialTotalChanged &&
      /NOT NULL constraint failed:\s*invoices\.total_halalas/i.test(cleanText(error?.message))
    ) {
      throw new AppError(409, "core_booking:price_below_paid_amount");
    }
    if (/booking_lifecycle_cas_guard\.id/i.test(cleanText(error?.message))) {
      throw new AppError(409, "core_booking:concurrent_modification");
    }
    if (cleanText(error?.message).toUpperCase().includes("UNIQUE")) {
      throw conflictError();
    }
    throw error;
  }

  const pending = await reconcileBookingDerivedEffects(
    db, salonId, bookingId, actor?.uid || "", { cashback: true }
  );
  const current = await getBooking(db, salonId, bookingId);
  return pending.length
    ? { ...current, reconciliation_pending: pending }
    : current;
}



async function buildBookingLifecyclePackageStatements(
  db, salonId, booking, target, actorUid, now
) {
  const covered = (booking.items || []).filter(
    item => Number(item.package_covered) === 1
  );

  if (!covered.length) return [];

  if (target !== "consume" && target !== "release") {
    throw new AppError(409, "core_booking:package_transition_invalid");
  }

  const statements = [];
  const packages = new Map();
  const seen = new Set();

  for (const item of covered) {
    const packageId = cleanText(item.client_package_id);
    const cartItemId = cleanText(item.cart_item_id);
    const reservationId = cleanText(item.package_reservation_id);

    if (
      !packageId ||
      !cartItemId ||
      !reservationId ||
      Number(item.quantity) !== 1 ||
      seen.has(reservationId)
    ) {
      throw new AppError(
        409, "core_booking:package_reservation_review_required"
      );
    }

    seen.add(reservationId);

    const movements = await dbAll(
      db,
      `SELECT * FROM package_transactions
        WHERE salon_id = ?
          AND client_package_id = ?
          AND booking_id = ?
          AND (cart_item_id = ? OR cart_item_id IS NULL OR cart_item_id = '')
        ORDER BY created_at, id`,
      [salonId, packageId, booking.id, cartItemId]
    );

    const original = movements.find(
      movement => movement.id === reservationId
    );

    if (
      !original ||
      original.type !== "reserve" ||
      original.canonical_client_id !== booking.client_id ||
      original.service_id !== item.service_id ||
      original.cart_item_id !== cartItemId
    ) {
      throw new AppError(
        409, "core_booking:package_reservation_review_required"
      );
    }

    const transitions = {
      reserve: ["remaining", "reserved", -1, 1, 0],
      release: ["reserved", "remaining", 1, -1, 0],
      consume: ["reserved", "used", 0, -1, 1],
      restore: ["used", "remaining", 1, 0, -1],
      reapply_reserved: ["remaining", "reserved", -1, 1, 0],
      reapply_used: ["remaining", "used", -1, 0, 1]
    };

    let current = "remaining";
    let previousTime = -Infinity;
    let reserveCount = 0;

    for (const movement of movements) {
      const rule = transitions[movement.type];
      const time = Date.parse(movement.created_at);

      if (movement.type === "reserve") reserveCount++;

      if (
        !rule ||
        !Number.isFinite(time) ||
        time <= previousTime ||
        current !== rule[0] ||
        movement.cart_item_id !== cartItemId ||
        movement.canonical_client_id !== booking.client_id ||
        movement.service_id !== item.service_id ||
        Number(movement.remaining_after) -
          Number(movement.remaining_before) !== rule[2] ||
        Number(movement.reserved_after) -
          Number(movement.reserved_before) !== rule[3] ||
        Number(movement.used_after) -
          Number(movement.used_before) !== rule[4]
      ) {
        throw new AppError(
          409, "core_booking:package_reservation_review_required"
        );
      }

      current = rule[1];
      previousTime = time;
    }

    if (reserveCount !== 1) {
      throw new AppError(
        409, "core_booking:package_reservation_review_required"
      );
    }

    const desired = target === "consume" ? "used" : "remaining";

    if (current === desired) {
      // A verified existing movement already reached this state.
      // Do not post another ledger row.
      continue;
    }

    if (current !== "reserved") {
      throw new AppError(
        409, "core_booking:package_transition_conflict"
      );
    }

    let state = packages.get(packageId);

    if (!state) {
      const row = await dbFirst(
        db,
        `SELECT * FROM client_packages
          WHERE salon_id = ? AND id = ?
            AND canonical_client_id = ? LIMIT 1`,
        [salonId, packageId, booking.client_id]
      );

      if (!row) {
        throw new AppError(
          409, "core_booking:package_reservation_review_required"
        );
      }

      state = {
        remaining: Number(row.remaining_sessions),
        reserved: Number(row.reserved_sessions),
        used: Number(row.used_sessions),
        total: Number(row.total_sessions),
        status: row.status,
        updatedAt: row.updated_at
      };

      packages.set(packageId, state);
    }

    if (
      ![state.remaining, state.reserved, state.used, state.total]
        .every(Number.isSafeInteger) ||
      state.remaining < 0 ||
      state.reserved < 1 ||
      state.used < 0 ||
      state.remaining + state.reserved + state.used !== state.total
    ) {
      throw new AppError(
        409, "core_booking:package_balance_conflict"
      );
    }

    if (!["active", "expired"].includes(state.status)) {
      throw new AppError(
        409, "core_booking:package_transition_review_required"
      );
    }

    const before = {...state};

    state.reserved--;

    if (target === "consume") {
      state.used++;
    } else {
      state.remaining++;
    }

    if (state.status === "active") {
      state.status =
        state.remaining === 0 && state.reserved === 0
          ? "exhausted"
          : "active";
    }

    const movementAt = new Date(
      Math.max(Date.parse(now), previousTime + 1)
    ).toISOString();

    state.updatedAt = movementAt;

    const movementId = generatedId("booking_package_transition");

    statements.push({
      sql: `UPDATE client_packages
          SET remaining_sessions = ?,
              reserved_sessions = ?,
              used_sessions = ?,
              status = ?,
              updated_at = ?
        WHERE salon_id = ?
          AND id = ?
          AND canonical_client_id = ?
          AND remaining_sessions = ?
          AND reserved_sessions = ?
          AND used_sessions = ?
          AND status = ?
          AND updated_at = ?
          AND EXISTS (
            SELECT 1 FROM package_transactions pt
            WHERE pt.salon_id = ?
              AND pt.client_package_id = ?
              AND pt.booking_id = ?
              AND pt.cart_item_id = ?
              AND pt.id = ?
          )
          AND NOT EXISTS (
            SELECT 1 FROM package_transactions pt
            WHERE pt.salon_id = ?
              AND pt.client_package_id = ?
              AND pt.booking_id = ?
              AND (
                pt.cart_item_id = ?
                OR pt.cart_item_id IS NULL
                OR pt.cart_item_id = ''
              )
              AND pt.created_at >= ?
              AND pt.id <> ?
          )`,
      params: [
        state.remaining, state.reserved, state.used,
        state.status, state.updatedAt,
        salonId, packageId, booking.client_id,
        before.remaining, before.reserved, before.used,
        before.status, before.updatedAt,
        salonId, packageId, booking.id, cartItemId,
        movements[movements.length - 1].id,
        salonId, packageId, booking.id, cartItemId,
        movements[movements.length - 1].created_at,
        movements[movements.length - 1].id
      ]
    });

    // Abort the complete D1 batch if the balance CAS loses.
    statements.push({
      sql: `SELECT CASE WHEN changes() = 1
        THEN 1
        ELSE json_extract('package_lifecycle_conflict', '$')
        END`,
      params: []
    });

    statements.push({
      sql: `INSERT INTO package_transactions (
        id, salon_id, client_package_id, canonical_client_id,
        type, sessions_delta,
        remaining_before, remaining_after,
        reserved_before, reserved_after,
        used_before, used_after,
        service_id, booking_id, cart_item_id, invoice_id,
        reason, created_by_uid, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        movementId, salonId, packageId, booking.client_id,
        target, target === "release" ? 1 : 0,
        before.remaining, state.remaining,
        before.reserved, state.reserved,
        before.used, state.used,
        item.service_id, booking.id, cartItemId,
        original.invoice_id || null,
        "core_booking_atomic_lifecycle",
        actorUid || null,
        movementAt
      ]
    });
  }

  return statements;
}

function noBookingSlotLocksGuard(salonId, bookingId) {
  return {
    sql: `INSERT INTO booking_lifecycle_cas_guard (id)
      SELECT NULL WHERE EXISTS (SELECT 1 FROM booking_slot_locks WHERE salon_id = ? AND booking_id = ?)`,
    params: [salonId, bookingId],
  };
}

async function atomicBookingLifecycle(
  db, salonId, booking, action, actor = {}, reason = "", execution, routeAction
) {
  const bookingId = booking.id;
  const oldStatus = cleanText(booking.status).toLowerCase();

  const targetStatus =
    action === "complete" ? "completed" : "cancelled";

  const targetMovement =
    action === "complete" ? "consume" : "release";

  const actorUid =
    typeof actor === "string" ? actor : cleanText(actor?.uid);

  const now = nowIso();
  const coveredCount = (booking.items || []).filter(item => Number(item.package_covered) === 1).length;

  // A completed package booking requires an explicit reversal workflow,
  // not an implicit cancellation or deletion credit.
  if (
    coveredCount && (
      (oldStatus === "completed" && action !== "complete") ||
      (CANCELLED_STATUSES.has(oldStatus) && action === "complete")
    )
  ) {
    throw new AppError(
      409, "core_booking:package_transition_conflict"
    );
  }

  const statements = await buildBookingLifecyclePackageStatements(
    db, salonId, booking, targetMovement, actorUid, now
  );

  if (
    action !== "delete" &&
    (oldStatus === targetStatus || (action === "cancel" && CANCELLED_STATUSES.has(oldStatus)))
  ) {
    if (statements.length) {
      throw new AppError(409, "core_booking:package_reservation_review_required");
    }
    const preconditions = action === "cancel" ? [noBookingSlotLocksGuard(salonId, bookingId)] : [];
    await commitBookingLifecycle(db, salonId, booking, action, [], execution, { routeAction, preconditions });
    const pending = await reconcileBookingDerivedEffects(
      db, salonId, bookingId, actorUid,
      { cashback: action === "complete" }
    );
    const current = await getBooking(db, salonId, bookingId);
    return pending.length
      ? { ...current, reconciliation_pending: pending }
      : current;
  }

  const updateFields = [
    "status = ?",
    "updated_at = ?",
    "package_sessions_used = ?"
  ];

  const params = [
    targetStatus,
    now,
    action === "complete" ? coveredCount : 0
  ];

  if (action === "complete") {
    updateFields.push("completed_at = ?");
    params.push(now);
  } else {
    updateFields.push(
      "cancelled_at = ?",
      "notes = ?"
    );

    params.push(booking.cancelled_at ?? now, optionalText(reason) || booking.notes || null);
  }

  if (action === "delete") {
    updateFields.push(
      "deleted_at = ?",
      "deleted_by_uid = ?",
      "delete_reason = ?"
    );

    params.push(now, actorUid || null, "dashboard_delete");
  }

  statements.push({
    sql:
      "UPDATE bookings SET " + updateFields.join(", ") +
      ", lifecycle_revision = lifecycle_revision + 1" +
      " WHERE salon_id = ? AND id = ? AND lifecycle_revision = ?",
    params: [
      ...params,
      salonId,
      bookingId,
      Number(booking.lifecycle_revision ?? 0)
    ]
  });

  statements.push({
    sql: `INSERT INTO booking_lifecycle_cas_guard (id)
          SELECT NULL WHERE changes() <> 1`,
    params: []
  });

  if (action !== "complete") {
    statements.push({
      sql: "DELETE FROM booking_slot_locks WHERE salon_id = ? AND booking_id = ?",
      params: [salonId, bookingId]
    });
  }

  statements.push(
    auditInsertStatement(
      salonId,
      {
        action:
          action === "delete" ? "booking_deleted" :
          action === "complete" ? "booking_completed" :
          "booking_cancelled",
        entityType: "booking",
        entityId: bookingId,
        description: "Booking lifecycle updated",
        before: {
          status: booking.status
        },
        after: {
          status: targetStatus,
          packageSessionsUsed:
            action === "complete" ? coveredCount : 0,
          financialRecordsPreserved: true
        },
        source: "dashboard"
      },
      actor
    ).statement
  );

  await commitBookingLifecycle(db, salonId, booking, action, statements, execution, { routeAction });

  if (action === "delete") {
    return {
      id: bookingId,
      deleted: true,
      mode: "soft",
      financialRecordsPreserved: true
    };
  }

  const pending = await reconcileBookingDerivedEffects(
    db, salonId, bookingId, actorUid,
    { cashback: action === "complete" }
  );
  const current = await getBooking(db, salonId, bookingId);
  return pending.length
    ? { ...current, reconciliation_pending: pending }
    : current;
}

export async function completeBooking(db, salonId, id, actor = {}, execution) {
  const booking = await getBooking(db, salonId, requiredId(id));
  return atomicBookingLifecycle(db, salonId, booking, "complete", actor, "", execution);
}

export async function cancelBooking(db, salonId, id, reason = "", actor = {}, execution, routeAction) {
  const booking = await getBooking(db, salonId, requiredId(id));
  return atomicBookingLifecycle(db, salonId, booking, "cancel", actor, reason, execution, routeAction);
}

export async function rollbackInternalBookingCreation(db, salonId, id, actor = {}, execution) {
  const bookingId = requiredId(id);
  const booking = await getBooking(db, salonId, bookingId);

  const actorUid = typeof actor === "string" ? cleanText(actor) : cleanText(actor?.uid);
  const createdByUid = cleanText(booking.created_by_uid);
  const createdAtMs = Date.parse(cleanText(booking.created_at));
  const ageMs = Number.isFinite(createdAtMs) ? Date.now() - createdAtMs : Number.POSITIVE_INFINITY;
  const status = cleanText(booking.status).toLowerCase();

  if (
    cleanText(booking.source).toLowerCase() !== "internal" ||
    !cleanText(booking.party_id) ||
    !actorUid ||
    createdByUid !== actorUid
  ) {
    throw new AppError(403, "core_booking:internal_rollback_forbidden");
  }
  if (ageMs < -60_000 || ageMs > 30 * 60_000) {
    throw new AppError(409, "core_booking:internal_rollback_window_expired");
  }
  const priorRollback = await dbFirst(
    db,
    `SELECT id FROM audit_logs
      WHERE salon_id = ? AND entity_type = 'booking' AND entity_id = ?
        AND action = 'internal_booking_creation_rolled_back'
        AND actor_uid = ? LIMIT 1`,
    [salonId, bookingId, actorUid]
  );
  if (status === "completed" || (CANCELLED_STATUSES.has(status) && !priorRollback)) {
    throw new AppError(409, "core_booking:internal_rollback_status_blocked");
  }

  const financial = await dbFirst(
    db,
    `SELECT
       EXISTS(SELECT 1 FROM payments WHERE salon_id = ? AND booking_id = ?) AS has_payment,
       EXISTS(SELECT 1 FROM income_entries WHERE salon_id = ? AND booking_id = ?) AS has_income,
       EXISTS(SELECT 1 FROM refunds WHERE salon_id = ? AND booking_id = ?) AS has_refund,
       EXISTS(SELECT 1 FROM invoices WHERE salon_id = ? AND booking_id = ?
         AND (paid_halalas > 0 OR LOWER(status) IN ('paid', 'partial'))) AS has_settled_invoice`,
    [salonId, bookingId, salonId, bookingId, salonId, bookingId, salonId, bookingId]
  );
  if (
    Number(financial?.has_payment) ||
    Number(financial?.has_income) ||
    Number(financial?.has_refund) ||
    Number(financial?.has_settled_invoice)
  ) {
    throw new AppError(409, "core_booking:internal_rollback_financial_records_exist");
  }

  const financialGuard = {
    sql: `INSERT INTO booking_lifecycle_cas_guard (id)
      SELECT NULL WHERE
        EXISTS(SELECT 1 FROM payments WHERE salon_id = ? AND booking_id = ?)
        OR EXISTS(SELECT 1 FROM income_entries WHERE salon_id = ? AND booking_id = ?)
        OR EXISTS(SELECT 1 FROM refunds WHERE salon_id = ? AND booking_id = ?)
        OR EXISTS(SELECT 1 FROM invoices WHERE salon_id = ? AND booking_id = ?
           AND (paid_halalas > 0 OR LOWER(status) IN ('paid', 'partial')))`,
    params: [salonId, bookingId, salonId, bookingId, salonId, bookingId, salonId, bookingId],
  };
  if (CANCELLED_STATUSES.has(status)) {
    const movement = await buildBookingLifecyclePackageStatements(db, salonId, booking, "release", actorUid, nowIso());
    if (movement.length) throw new AppError(409, "core_booking:package_reservation_review_required");
    await commitBookingLifecycle(db, salonId, booking, "rollback", [], execution, {
      preconditions: [financialGuard, noBookingSlotLocksGuard(salonId, bookingId)],
    });
    return booking;
  }

  let discountSourceId = "";
  try {
    const snapshot = JSON.parse(cleanText(booking.discount_snapshot_json) || "null");
    const source = cleanText(snapshot?.source).toLowerCase();
    if (["discount", "offer", "coupon"].includes(source)) {
      discountSourceId = requiredId(snapshot.sourceId ?? snapshot.source_id, "discountSourceId");
    } else if (snapshot && !["manual", "none"].includes(source)) {
      throw new Error("unrecognized discount snapshot");
    }
  } catch {
    throw new AppError(409, "core_booking:internal_rollback_discount_review_required");
  }

  const now = nowIso();
  const statements = await buildBookingLifecyclePackageStatements(
    db, salonId, booking, "release", actorUid, now
  );

  statements.push(
    {
      sql: `UPDATE bookings
              SET status = 'cancelled', cancelled_at = COALESCE(cancelled_at, ?),
                  notes = COALESCE(notes, 'internal_party_creation_rollback'),
                  package_sessions_used = 0, updated_at = ?,
                  lifecycle_revision = lifecycle_revision + 1
            WHERE salon_id = ? AND id = ? AND status = ? AND updated_at = ?
              AND lifecycle_revision = ? AND deleted_at IS NULL`,
      params: [
        now, now, salonId, bookingId, booking.status, booking.updated_at,
        Number(booking.lifecycle_revision || 0)
      ]
    },
    {
      sql: `INSERT INTO booking_lifecycle_cas_guard (id)
            SELECT NULL WHERE changes() <> 1`,
      params: []
    },
    {
      sql: "DELETE FROM booking_slot_locks WHERE salon_id = ? AND booking_id = ?",
      params: [salonId, bookingId]
    }
  );

  if (discountSourceId) {
    statements.push(
      {
        sql: `UPDATE discounts
                SET used_count = used_count - 1, updated_at = ?
              WHERE salon_id = ? AND id = ? AND used_count > 0`,
        params: [now, salonId, discountSourceId]
      },
      {
        sql: `INSERT INTO booking_lifecycle_cas_guard (id)
              SELECT NULL WHERE changes() <> 1`,
        params: []
      }
    );
  }

  statements.push(
    auditInsertStatement(
      salonId,
      {
        action: "internal_booking_creation_rolled_back",
        entityType: "booking",
        entityId: bookingId,
        description: "Atomic rollback of confirmed internal booking creation",
        source: "internal-booking",
        before: { status: booking.status, discountSourceId: discountSourceId || null },
        after: {
          status: "cancelled",
          packageReservationsReleased: true,
          slotLocksRemoved: true,
          discountUsageReversed: Boolean(discountSourceId),
          financialRecordsPreserved: true
        }
      },
      actor
    ).statement
  );

  await commitBookingLifecycle(db, salonId, booking, "rollback", statements, execution, {
    preconditions: [financialGuard],
    conflictCode: "core_booking:internal_rollback_concurrent_modification",
  });
  return getBooking(db, salonId, bookingId);
}

export async function deleteBooking(db, salonId, id, actor = {}, execution) {
  const booking = await getBooking(db, salonId, requiredId(id));
  return atomicBookingLifecycle(db, salonId, booking, "delete", actor, "", execution);
}

/** Public slim readout: start times only (no client PII) for ChatBot day slots. */
export async function listTakenBookingTimes(db, salonId, query = {}) {
  const date = requiredText(query.date || query.bookingDate || query.booking_date, 'date', 32);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new AppError(400, 'core_validation:invalid_text', 'date must be YYYY-MM-DD');
  }
  const rows = await dbAll(
    db,
    `SELECT DISTINCT b.start_time AS start_time
       FROM bookings b
      WHERE b.salon_id = ?
        AND b.booking_date = ?
        AND b.deleted_at IS NULL
        AND LOWER(COALESCE(b.status, '')) NOT IN ('cancelled', 'canceled', 'refunded')
        AND TRIM(COALESCE(b.start_time, '')) <> ''
      ORDER BY b.start_time`,
    [salonId, date]
  );
  return {
    date,
    times: rows.map((row) => cleanText(row.start_time)).filter(Boolean),
  };
}
