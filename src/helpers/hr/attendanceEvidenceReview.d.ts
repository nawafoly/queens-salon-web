export type AttendanceEvidenceIssue = "duplicate" | "invalid_duration" | "late_checkout";
export function attendanceEvidenceReview(records: readonly {type: string; serverTime?: string | null}[], date: string, start?: string | null, end?: string | null): AttendanceEvidenceIssue | null;
