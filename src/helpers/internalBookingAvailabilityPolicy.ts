import type { CoreStaffAvailability } from "../types/coreApi";

export function isInternalBookingAvailabilityAllowed(
  availability: Pick<CoreStaffAvailability,
    "active" | "availableForDate" | "availabilitySource"
  > | null | undefined,
  salonDayEnabled: boolean
): boolean {
  return Boolean(
    availability?.active &&
    availability?.availableForDate &&
    (
      salonDayEnabled ||
      availability.availabilitySource === "weekly_rest_work_assignment"
    )
  );
}
