export function classifyAttendanceDuration(checkInAt, checkOutAt) {
  if (!checkInAt || !checkOutAt) return { status: "incomplete", minutes: null };
  const start = Date.parse(checkInAt);
  const end = Date.parse(checkOutAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return { status: "invalid_timestamp", minutes: null };
  if (end <= start) return { status: "invalid_sequence", minutes: null };
  const minutes = Math.round((end - start) / 60000);
  return { status: end - start >= 86400000 ? "duration_review_required" : "valid", minutes };
}
