import { addDaysISO, todayISO } from "./bookingDateUtils";
import { normalizeArabic } from "./bookingAssistant";
import type { AssistantChoice, AssistantDay, AssistantService } from "../services/bookingAssistant";

export type SearchPreferences = {
  staffId?: string;
  staffName?: string;
  time?: string;
  afternoon?: boolean;
  period?: "morning" | "afternoon" | "evening";
};

export type AlternativeSearch = {
  after: string;
  preferences: SearchPreferences;
  explanation: string;
  remaining: number;
};

// Booking.runFutureAvailabilitySearch looks at 60 calendar days, including the
// requested date. Read at most one week per user request. Never write a booking.
export const remainingSearchDays = 59;
const pageDays = 7;

export function matchingChoices(choices: AssistantChoice[], preferences: SearchPreferences) {
  return choices.flatMap(row => {
    if (preferences.staffId && row.staffId !== preferences.staffId) return [];
    if (preferences.staffName && normalizeArabic(row.staffName) !== preferences.staffName) return [];
    const times = row.times.filter(time =>
      (!preferences.time || time === preferences.time) &&
      (!preferences.afternoon || (time >= "15:00" && time < "18:00")) &&
      (!preferences.period || (preferences.period === "morning" ? time < "12:00" :
        preferences.period === "afternoon" ? time >= "15:00" && time < "18:00" : time >= "18:00"))
    );
    return times.length ? [{ ...row, times }] : [];
  });
}

export async function findNextOpenings(
  load: (service: AssistantService, date: string) => Promise<AssistantDay>,
  service: AssistantService, search: AlternativeSearch, active: () => boolean,
) {
  const start = addDaysISO(search.after, 1);
  const today = todayISO();
  const limit = Math.min(pageDays, search.remaining);
  for (let i = 0; i < limit; i++) {
    const date = addDaysISO(start, i);
    if (date < today) continue;
    if (!active()) return;
    const day = await load(service, date);
    if (!active()) return;
    // An incomplete day could contain an earlier opening. Never skip it
    // and label a later suggestion as the first available.
    if (day.incomplete) throw new Error("assistant_availability_incomplete");
    if (day.reason === "unassigned" || day.reason === "paused") {
      return { reason: day.reason, date };
    }
    const choices = matchingChoices(day.choices, search.preferences);
    const slots = choices.flatMap(({ staffId, staffName, times }) =>
      times.map(time => ({ date, staffId, staffName, time }))
    ).sort((a, b) => a.time.localeCompare(b.time));
    if (slots.length) return { date, slots: slots.slice(0, 2) };
  }
  return { start, date: addDaysISO(start, limit - 1), remaining: search.remaining - limit };
}
