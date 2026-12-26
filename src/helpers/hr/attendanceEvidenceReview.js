import { classifyAttendanceDuration } from "./attendanceDuration.js";

export function attendanceEvidenceReview(records, date, start, end) {
  const punches = records.filter(r => ["check_in", "check_out"].includes(r.type));
  const ins = punches.filter(r => r.type === "check_in");
  const outs = punches.filter(r => r.type === "check_out");
  if (ins.length > 1 || outs.length > 1) return "duplicate";
  if (ins.length !== 1 || outs.length !== 1) return null;
  if (classifyAttendanceDuration(ins[0].serverTime, outs[0].serverTime).status !== "valid") return "invalid_duration";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(start || "") || !/^\d{2}:\d{2}$/.test(end || "")) return null;
  const from = Date.parse(`${date}T${start}:00+03:00`);
  let to = Date.parse(`${date}T${end}:00+03:00`);
  if (to <= from) to += 86400000;
  return Date.parse(outs[0].serverTime) > to + 180 * 60000 ? "late_checkout" : null;
}
