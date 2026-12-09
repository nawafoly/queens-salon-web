export type AttendanceDurationStatus = "valid" | "incomplete" | "invalid_timestamp" | "invalid_sequence" | "duration_review_required";
export function classifyAttendanceDuration(checkInAt?: string | null, checkOutAt?: string | null): { status: AttendanceDurationStatus; minutes: number | null };
