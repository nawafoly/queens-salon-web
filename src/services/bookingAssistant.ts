import { getSalonDateTimeParts, isPastSalonAppointmentTime, todayISO } from "../helpers/bookingDateUtils";
import { getCoreStaffBookableStartSlots } from "../helpers/coreBookingAvailability";
import { publicBookingDay, publicBookingTiming } from "../helpers/publicBookingSchedule";
import {
  isPublicAssistantOffer, isRegularServiceId, normalizeArabic, readAssistantBooking, type AssistantBooking,
} from "../helpers/bookingAssistant";
import type { AppSettings, Closure } from "./AppSettingsService";
import { CoreCatalogService } from "./CoreCatalogService";
import { CoreOfferService } from "./CoreOfferService";
import { CoreSettingsService } from "./CoreSettingsService";
import { coreServiceToLegacy } from "./coreBookingMappers";
import { listCoreBookableStaffForDate } from "./coreBookableStaffService";

export type AssistantService = {
  id: string;
  name: string;
  sectionId: string;
  sectionTitle: string;
  categoryId?: string;
  category: string;
  basePrice: number;
  durationMin: number;
};

export async function loadAssistantCatalog(): Promise<AssistantService[]> {
  const [sections, categories, services] = await Promise.all([
    CoreCatalogService.listSections(true),
    CoreCatalogService.listCategories(true),
    CoreCatalogService.listServices({ activeOnly: true }),
  ]);
  const visibleSections = new Map(sections.filter((row) => row.active).map((row) => [row.id, row]));
  const visibleCategories = new Map(categories.filter((row) => row.active).map((row) => [row.id, row]));
  const result: AssistantService[] = [];
  for (const row of services) {
    if (!row.active || !row.name?.trim() || !isRegularServiceId(row.id) ||
        !Number.isSafeInteger(row.durationMinutes) || row.durationMinutes <= 0 ||
        !Number.isSafeInteger(row.priceHalalas) || row.priceHalalas < 0) continue;
    // Hide explicitly marked test fixtures from assistant discovery and re-verification.
    if (/(?:^|[^\p{L}\d])(?:ل?اختبار فقط|للاختبار فقط|test[ -]only)(?![\p{L}\d])/u.test(normalizeArabic(row.name))) continue;
    const category = row.categoryId ? visibleCategories.get(row.categoryId) : undefined;
    if (row.categoryId && (!category || (row.sectionId && category.sectionId && category.sectionId !== row.sectionId))) continue;
    const section = visibleSections.get(row.sectionId || category?.sectionId || "");
    if (!section?.name.trim()) continue;
    // Reuse the public cart conversion. Core has already resolved active promotions.
    const service = coreServiceToLegacy(row);
    result.push({
      id: row.id,
      name: service.الاسم,
      durationMin: service.المدة,
      basePrice: service.السعر,
      sectionId: section.id,
      sectionTitle: section.name,
      categoryId: category?.id,
      category: category?.name || "عام",
    });
  }
  return result;
}

export async function loadAssistantOffers(service?: AssistantService) {
  const rows = await CoreOfferService.list({ active: true });
  const now = new Date();
  return rows.filter((row) => isPublicAssistantOffer(row, now))
    // A public audience alone says nothing about eligibility for a service.
    .filter((row) => !service || (row.appliesTo === "services" && row.serviceIds.includes(service.id)))
    .map(({ name, code }) => ({ name, code }));
}

export async function loadAssistantContact() {
  const settings = await CoreSettingsService.get<Record<string, unknown>>("public");
  return settings?.value;
}

function closureInstant(value: string) {
  const date = /^\d{4}-\d\d-\d\d$/.test(value) ? value + "T00:00" : value;
  return Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/i.test(date) ? date : date + "+03:00");
}

function closuresForDay(closures: Closure[] = []) {
  return closures.map(({ from, to }) => {
    const start = closureInstant(from);
    const end = closureInstant(to);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      throw new Error("invalid_booking_closure");
    }
    return { start, end };
  });
}

export type AssistantChoice = { staffId: string; staffName: string; times: string[] };
type UnavailableReason = "closed" | "unassigned" | "paused";
export type AssistantDay = { choices: AssistantChoice[]; incomplete: boolean; reason?: UnavailableReason };

async function resolveAssistantDay(service: AssistantService, date: string) {
  if (date < todayISO()) return { rows: [], incomplete: false };
  const settings = await CoreSettingsService.get<AppSettings>("app");
  const booking = settings?.value?.booking;
  if (!booking) throw new Error("booking_settings_unavailable");
  if (booking.maintenanceMode) return { rows: [], incomplete: false, reason: "paused" as const };
  if (booking.holidays?.some((item) => item.date === date) ||
      !publicBookingDay(booking, date).enabled) return { rows: [], incomplete: false, reason: "closed" as const };

  const { slotStepMin, bufferMin } = publicBookingTiming(booking);
  const closures = closuresForDay(booking.closures);
  let incomplete = false;
  let noAssignments = false;
  const staffRows = await listCoreBookableStaffForDate({
    serviceId: service.id, date, slotStepMin, bufferMin,
    requireShowOnBooking: true, forceFresh: true,
    onAssignmentCount: count => { noAssignments = count === 0; },
    onAvailabilityError: () => { incomplete = true; },
  });

  const now = getSalonDateTimeParts();
  const rows = staffRows.flatMap(({ staff, availability }) => {
    if (availability.staffId !== staff.id || availability.date !== date ||
        !Array.isArray(availability.blockedRanges) || !Array.isArray(availability.takenTimes) ||
        !Array.isArray(availability.lockedTimes)) {
      incomplete = true;
      return [];
    }
    if (date < now.dateISO || availability.onLeave || !availability.showOnBooking ||
        staff.active === false || staff.showOnBooking === false) return [];
    const times = getCoreStaffBookableStartSlots(availability, {
      durationMin: service.durationMin, slotStepMin, bufferMin,
    }).map((slot) => slot.value24).filter((time) => {
      if (isPastSalonAppointmentTime(date, time, now)) return false;
      if (!closures.length) return true;
      const start = Date.parse(date + "T" + time + ":00+03:00");
      const end = start + (service.durationMin + bufferMin) * 60000;
      return !closures.some((range) => start < range.end && end > range.start);
    });
    return times.length ? [{ staff, times }] : [];
  });
  return { rows, incomplete, reason: noAssignments ? "unassigned" as const : undefined };
}

export async function loadAssistantDay(service: AssistantService, date: string): Promise<AssistantDay> {
  const { rows, incomplete, reason } = await resolveAssistantDay(service, date);
  return {
    incomplete,
    ...(reason && { reason }),
    choices: rows.map(({ staff, times }) => ({ staffId: staff.id, staffName: staff.name, times })),
  };
}

// Reading the catalog and staff again prevents an old chat message from
// reserving a removed service, changed shift, or slot taken by another client.
export async function verifyAssistantBooking(suggestion: AssistantBooking) {
  const input = readAssistantBooking({ assistantBooking: suggestion });
  if (!input) return null;
  const service = (await loadAssistantCatalog()).find((row) => row.id === input.serviceId);
  if (!service) return null;
  // The salon can close a day while its settings are still cached in the chat.
  CoreSettingsService.invalidate("app");
  const { rows, incomplete } = await resolveAssistantDay(service, input.date);
  const match = rows.find(({ staff, times }) =>
    staff.id === input.staffId && times.includes(input.time)
  );
  if (!match && incomplete) throw new Error("assistant_availability_incomplete");
  if (!match) return null;
  return {
    service, date: input.date, time: input.time,
    employeeId: match.staff.id, employeeUid: match.staff.linkedUid ?? "", employeeName: match.staff.name,
  };
}

export type VerifiedAssistantBooking = NonNullable<Awaited<ReturnType<typeof verifyAssistantBooking>>>;
