import type { AppSettings } from "../services/AppSettingsService";
import {
  readBookingHourOverrides,
  resolveWeekdayFromISO,
  safeInt,
  safeTimeHHMM,
  WEEKDAY_LABEL_AR,
} from "./bookingDateUtils";

type Settings = Partial<NonNullable<AppSettings["booking"]>>;

// Public booking and the assistant must query Core on the same grid.
export function publicBookingTiming(booking: Settings) {
  const step = safeInt(booking.slotStepMin, 10);
  return {
    slotStepMin: [5, 10, 15, 30].includes(step) ? step : 10,
    bufferMin: Math.max(0, safeInt(booking.bufferMin, 5)),
  };
}

// The last applicable exception overrides the weekly day. Opening the salon
// never grants an employee a shift. Only Core supplies staff windows.
export function publicBookingDay(booking: Settings, date: string) {
  const dayKey = resolveWeekdayFromISO(date);
  const weekly = booking.businessHours?.[dayKey];
  const overrides = readBookingHourOverrides(booking.bookingHourOverrides);
  const override = overrides.reverse().find((entry) =>
    entry.fromDate <= date && date <= entry.toDate &&
    (!entry.includeWeekdays?.length || entry.includeWeekdays.includes(dayKey))
  );
  const enabled = override
    ? override.mode !== "closed" && !override.blockedWeekdays?.includes(dayKey)
    : weekly?.enabled !== false;
  const hours = enabled && override ? override : weekly;
  return {
    dayKey,
    dayLabel: WEEKDAY_LABEL_AR[dayKey],
    enabled,
    openTime: safeTimeHHMM(hours?.start, "10:00"),
    closeTime: safeTimeHHMM(hours?.end, "22:00"),
  };
}
