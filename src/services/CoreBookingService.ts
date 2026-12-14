import { coreApiRequest } from "./coreApiClient";
import { mapCoreBooking } from "./coreBookingMappers";
import type { CoreBooking, CoreCreateBookingInput } from "../types/coreApi";

export type CoreBookingAvailabilityConflict = {
  bookingId: string;
  publicId: string | null;
  bookingItemId: string;
  serviceId: string;
  serviceName: string;
  staffId: string | null;
  bookingDate: string;
  startTime: string | null;
  endTime: string | null;
  bufferMin: number;
  bookingStatus: string;
  reason: string;
  source: string;
  requiresReview: boolean;
};

export type CoreBookingConflictQuery = {
  date: string;
  limit?: number;
  cursor?: string;
  availabilityRevision?: number;
};

export type CoreBookingConflictReport = {
  date: string;
  availabilityRevision: number;
  scannedCount: number;
  conflictCount: number;
  conflicts: CoreBookingAvailabilityConflict[];
  hasMore: boolean;
  nextCursor: string | null;
};

export type CoreBookingSearch = {
  date?: string;
  search?: string;
  clientId?: string;
  partyId?: string;
  staffId?: string;
  status?: string;
};

export type CoreStaffPortalBooking = CoreBooking & {
  staffAck?: boolean;
  staffAckAt?: string | null;
  staffAckByUid?: string | null;
};

export type CoreBookingItemStaffCandidates = {
  serviceDate: string;
  candidates: { id: string; name: string }[];
  excludedLegacyIdentityCount: number;
};

function mapBookingRow(row: Record<string, unknown>): CoreStaffPortalBooking {
  return {
    ...mapCoreBooking(row),
    staffAck: Number(row.staff_ack) === 1 || row.staff_ack === true,
    staffAckAt: String(row.staff_ack_at || "").trim() || null,
    staffAckByUid: String(row.staff_ack_by_uid || "").trim() || null,
  };
}

function requireStableBookingIdentity(input: CoreCreateBookingInput): string {
  const id = String(input.id || "").trim();

  if (!id || id.length > 128 || !/^[A-Za-z0-9_-]+$/.test(id)) {
    throw new Error("core_booking:stable_creation_identity_required");
  }

  return id;
}

export const CoreBookingService = {
  async listAvailabilityConflicts(
    input: CoreBookingConflictQuery
  ): Promise<CoreBookingConflictReport> {
    const query: Record<string, string> = {
      date: input.date,
      limit: String(input.limit ?? 20),
    };

    if (input.cursor) {
      query.cursor = input.cursor;
    }

    if (input.availabilityRevision !== undefined) {
      query.availabilityRevision =
        String(input.availabilityRevision);
    }

    return coreApiRequest<CoreBookingConflictReport>(
      "/api/core/booking-conflicts",
      { query }
    );
  },
  async list(query: CoreBookingSearch = {}): Promise<CoreBooking[]> {
    const rows = await coreApiRequest<Record<string, unknown>[]>(
      "/api/core/bookings",
      { query }
    );
    return rows.map(mapBookingRow);
  },

  async mine(
    query: Omit<CoreBookingSearch, "staffId"> = {}
  ): Promise<CoreStaffPortalBooking[]> {
    const rows = await coreApiRequest<Record<string, unknown>[]>(
      "/api/core/bookings/mine",
      { query }
    );
    return rows.map(mapBookingRow);
  },

  async acknowledgeMine(id: string): Promise<CoreStaffPortalBooking> {
    const row = await coreApiRequest<Record<string, unknown>>(
      `/api/core/bookings/${encodeURIComponent(id)}/acknowledge`,
      { method: "POST", body: {} }
    );
    return mapBookingRow(row);
  },

  async updateMineStatus(
    id: string,
    status: "confirmed" | "completed" | "cancelled"
  ): Promise<CoreStaffPortalBooking> {
    const row = await coreApiRequest<Record<string, unknown>>(
      `/api/core/bookings/${encodeURIComponent(id)}/staff-status`,
      { method: "POST", body: { status } }
    );
    return mapBookingRow(row);
  },

  async get(id: string): Promise<CoreBooking> {
    const row = await coreApiRequest<Record<string, unknown>>(
      `/api/core/bookings/${encodeURIComponent(id)}`
    );
    return mapBookingRow(row);
  },

  async trackPublic(publicId: string): Promise<CoreBooking> {
    const row = await coreApiRequest<Record<string, unknown>>(
      "/api/core/public/booking-track",
      { query: { publicId } }
    );
    return mapBookingRow(row);
  },

  async create(input: CoreCreateBookingInput): Promise<CoreBooking> {
    requireStableBookingIdentity(input);
    const row = await coreApiRequest<Record<string, unknown>>(
      "/api/core/bookings",
      {
        method: "POST",
        operationId: String(input.id || "").trim() || undefined,
        body: input as unknown as Record<string, unknown>,
      }
    );
    return mapBookingRow(row);
  },

  async createInternal(input: CoreCreateBookingInput): Promise<CoreBooking> {
    requireStableBookingIdentity(input);
    const row = await coreApiRequest<Record<string, unknown>>(
      "/api/core/internal/bookings",
      {
        method: "POST",
        operationId: String(input.id || "").trim() || undefined,
        body: input as unknown as Record<string, unknown>,
      }
    );
    return mapBookingRow(row);
  },

  async rollbackInternalCreation(id: string): Promise<CoreBooking> {
    const row = await coreApiRequest<Record<string, unknown>>(
      `/api/core/internal/bookings/${encodeURIComponent(id)}/rollback`,
      { method: "POST", body: {} }
    );
    return mapBookingRow(row);
  },

  async patch(
    id: string,
    input: Partial<{
      status: string;
      notes: string | null;
      adminNotes: string | null;
      paymentStatus: string;
      bookingDate: string;
      startTime: string;
      endTime: string;
      staffId: string | null;
      clientName: string;
      clientPhone: string | null;
      serviceId: string;
      durationMinutes: number;
      bookingItemId: string;
      bookingItemPriceHalalas: number;
      bookingItemDiscountHalalas: number;
      priceAdjustmentReason:
        | "catalog_pending_update"
        | "management_approved"
        | "special_price"
        | "other"
        | null;
      priceAdjustmentNote: string | null;
      paidHalalas: number;
      paymentMethod: string | null;
      paymentBreakdown: Record<string, number> | null;
      reconcilePayment: boolean;
    }>
  ): Promise<CoreBooking> {
    const row = await coreApiRequest<Record<string, unknown>>(
      `/api/core/bookings/${encodeURIComponent(id)}`,
      { method: "PATCH", body: input }
    );
    return mapBookingRow(row);
  },

  async correctCompletedItemStaff(
    bookingId: string,
    itemId: string,
    input: { expectedStaffId: string; staffId: string; reason: string }
  ): Promise<{ bookingId: string; bookingItemId: string; staffId: string; staffName?: string; unchanged: boolean }> {
    return coreApiRequest(
      `/api/core/bookings/${encodeURIComponent(bookingId)}/items/${encodeURIComponent(itemId)}/staff-correction`,
      { method: "POST", body: input }
    );
  },

  async listItemStaffCorrectionCandidates(
    bookingId: string,
    itemId: string
  ): Promise<CoreBookingItemStaffCandidates> {
    return coreApiRequest(
      `/api/core/bookings/${encodeURIComponent(bookingId)}/items/${encodeURIComponent(itemId)}/staff-correction/candidates`
    );
  },

  async changeConfirmedItemStaff(
    bookingId: string,
    itemId: string,
    input: { expectedStaffId: string; staffId: string; reason: string }
  ): Promise<{ bookingId: string; bookingItemId: string; staffId: string; staffName?: string; unchanged: boolean }> {
    return coreApiRequest(
      `/api/core/bookings/${encodeURIComponent(bookingId)}/items/${encodeURIComponent(itemId)}/staff-change`,
      { method: "POST", body: input }
    );
  },

  async listItemStaffChangeCandidates(
    bookingId: string,
    itemId: string
  ): Promise<CoreBookingItemStaffCandidates> {
    return coreApiRequest(
      `/api/core/bookings/${encodeURIComponent(bookingId)}/items/${encodeURIComponent(itemId)}/staff-change/candidates`
    );
  },

  async reschedule(
    id: string,
    input: Record<string, unknown>
  ): Promise<CoreBooking> {
    const row = await coreApiRequest<Record<string, unknown>>(
      `/api/core/bookings/${encodeURIComponent(id)}/reschedule`,
      { method: "POST", body: input }
    );
    return mapBookingRow(row);
  },

  async complete(id: string): Promise<CoreBooking> {
    const row = await coreApiRequest<Record<string, unknown>>(
      `/api/core/bookings/${encodeURIComponent(id)}/complete`,
      { method: "POST", body: {} }
    );
    return mapBookingRow(row);
  },

  async remove(id: string): Promise<void> {
    await coreApiRequest(`/api/core/bookings/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  async cancel(id: string, reason = ""): Promise<CoreBooking> {
    const row = await coreApiRequest<Record<string, unknown>>(
      `/api/core/bookings/${encodeURIComponent(id)}/cancel`,
      { method: "POST", body: { reason } }
    );
    return mapBookingRow(row);
  },
};
