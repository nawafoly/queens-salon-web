import {
  addDaysISO,
  getSalonDateTimeParts,
  isPastSalonAppointmentTime,
  todayISO,
  WEEKDAY_LABEL_AR,
  resolveWeekdayFromISO,
} from "./bookingDateUtils";
import type { CoreDiscount } from "../types/coreApi";

export function normalizeArabic(value: string) {
  return value.toLowerCase()
    .replace(/[\u200c-\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[إأآا]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[ًٌٍَُِّْـ]/g, "")
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/\s+/g, " ")
    .trim();
}

function isCalendarDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const value = new Date(date + "T00:00:00Z");
  return Number.isFinite(value.getTime()) && value.toISOString().slice(0, 10) === date;
}

const weekdays = ["الاحد", "الاثنين", "الثلاثاء", "الاربعاء", "الخميس", "الجمعه", "السبت"];
const englishDays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

export function parseAssistantDate(value: string, today = todayISO()): string | null {
  const text = normalizeArabic(value).replace(/[؟?،,.!]/g, " ").trim()
    .replace(/(?:^|\s)(?:يوم\s+)?(\d{1,2})\s+(?:من\s+)?شهر\s+(\d{1,2})(?=\s|$)/, " $1/$2");
  const token = text.split(/\s+/).find((word) => /^\d+[/-]\d/.test(word));
  if (token) {
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(token);
    const dm = /^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}))?$/.exec(token);
    if (!iso && !dm) return null;
    const year = iso?.[1] || dm?.[3];
    // Only reverse the order when the second field cannot be a month.
    const reversed = dm && Number(dm[2]) > 12 && Number(dm[1]) <= 12;
    const month = String(iso?.[2] || (reversed ? dm?.[1] : dm?.[2])).padStart(2, "0");
    const day = String(iso?.[3] || (reversed ? dm?.[2] : dm?.[1])).padStart(2, "0");
    let date = [year ?? today.slice(0, 4), month, day].join("-");
    if (!year && date < today) date = [Number(today.slice(0, 4)) + 1, month, day].join("-");
    return isCalendarDate(date) && date >= today ? date : null;
  }
  if (/(^|\s)(بعد\s*بكر[اه]|بعد غدا?|day after tomorrow)(\s|$)/.test(text)) return addDaysISO(today, 2);
  if (/(^|\s)(بكر[اه]|غدا?|tomorrow)(\s|$)/.test(text)) return addDaysISO(today, 1);
  if (/(^|\s)(اليوم|today|now)(\s|$)/.test(text)) return today;
  const words = text.split(/\s+/);
  const weekday = weekdays.findIndex((name, i) =>
    words.includes(name) || words.includes(name.slice(2)) || words.includes(englishDays[i])
  );
  if (weekday < 0) return null;
  const diff = (weekday - new Date(today + "T12:00:00Z").getUTCDay() + 7) % 7;
  return addDaysISO(today, !diff && /الجاي|القادم|next/.test(text) ? 7 : diff);
}

// Resolve a short reply to a date question, never a number inside a service,
// price, duration, clock time, or a request to change something else.
export function readDateReply(value: string, knownDate: string | null, today = todayISO()) {
  const text = normalizeArabic(value).replace(/[؟?،,.!]/g, " ").trim()
    .replace(/^(?:(?:ممكن|اللي هو|طيب|ابي|خليه|خليها|تاريخ|بتاريخ|يوم)\s+)+/, "");
  const day = /^(\d{1,2})$/.exec(text);
  if (day) {
    if (!knownDate) return { question: "يوم " + day[1] + " من أي شهر؟" };
    const date = knownDate.slice(0, 8) + day[1].padStart(2, "0");
    return isCalendarDate(date) && date >= today
      ? { date } : { question: "أي شهر تقصدين ليوم " + day[1] + "؟" };
  }
  const numeric = /^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}))?$/.exec(text);
  if (numeric && Number(numeric[1]) !== Number(numeric[2]) &&
      [numeric[1], numeric[2]].every(n => Number(n) >= 1 && Number(n) <= 12)) {
    const date = parseAssistantDate(text, today);
    const reversed = parseAssistantDate([numeric[2], numeric[1], numeric[3]].filter(Boolean).join("/"), today);
    if (date && reversed && knownDate !== date && knownDate !== reversed) {
      return { options: [date, reversed] };
    }
    if (knownDate === reversed && reversed) return { date: reversed };
  }
  if (!/^(?:\d+[/-][\d/-]+|\d{1,2}\s+(?:من\s+)?شهر\s+\d{1,2}|(?:بعد\s*)?(?:بكر[اه]|غدا?)|اليوم|today|tomorrow|day after tomorrow)$/.test(text)) return;
  const date = parseAssistantDate(text, today);
  return date ? { date } : { question: "اكتبي تاريخ ميلادي صحيح من اليوم وطالع، مثل ٢٥/١٢." };
}

export function assistantDateLabel(date: string) {
  return WEEKDAY_LABEL_AR[resolveWeekdayFromISO(date)] + " " + date.split("-").reverse().join("/");
}

export type AssistantBooking = { serviceId: string; staffId: string; date: string; time: string };

export function isRegularServiceId(id: string) {
  return validId(id) && !Object.hasOwn(Object.prototype, id) && !/^(?:pkg|spkg|offer):/.test(id);
}

function validId(id: unknown): id is string {
  return typeof id === "string" && id === id.trim() && id.length > 0 && id.length <= 128 &&
    !/[/\\?#]/.test(id) && id !== "." && id !== "..";
}

// Route state is an untrusted suggestion. Never carry names, authentication
// identifiers, prices, durations, coupons or a confirmation flag into the cart.
export function readAssistantBooking(state: unknown, now = getSalonDateTimeParts()): AssistantBooking | null {
  if (!state || typeof state !== "object" || !("assistantBooking" in state)) return null;
  const raw = state.assistantBooking;
  if (!raw || typeof raw !== "object") return null;
  const { serviceId, staffId, date, time } = raw as Record<string, unknown>;
  if (!validId(serviceId) || !isRegularServiceId(serviceId) || !validId(staffId) ||
      typeof date !== "string" || !isCalendarDate(date) || date < now.dateISO ||
      typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
      isPastSalonAppointmentTime(date, time, now)) return null;
  return { serviceId, staffId, date, time };
}

export function isPublicAssistantOffer(offer: CoreDiscount, now = new Date()) {
  if (!offer.active || !offer.published || offer.deletedAt || !offer.name?.trim() ||
      !["active", "scheduled"].includes(offer.status?.toLowerCase() ?? "") ||
      offer.targetScope !== "all" || !Array.isArray(offer.targetClientIds) || offer.targetClientIds.length ||
      (offer.usageLimit != null && offer.usageLimit > 0 && offer.usedCount >= offer.usageLimit)) return false;
  const today = getSalonDateTimeParts(now).dateISO;
  const within = (value: string | null | undefined, isStart: boolean) => {
    if (!value) return true;
    if (isCalendarDate(value)) return isStart ? today >= value : today <= value;
    if (!/^\d{4}-\d{2}-\d{2}[T ]/.test(value) || !isCalendarDate(value.slice(0, 10))) return false;
    const instant = Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/i.test(value) ? value : value + "+03:00");
    return isStart ? now.getTime() >= instant : now.getTime() <= instant;
  };
  return within(offer.startsAt, true) && within(offer.endsAt, false);
}
