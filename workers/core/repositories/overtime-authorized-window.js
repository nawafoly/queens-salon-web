// CORE D1 ONLY — shared overtime authorization interval.

function clockMinutes(value) {
  if (
    typeof value !== 'string' ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)
  ) {
    return null;
  }

  const [hour, minute] = value.split(':').map(Number);
  return hour * 60 + minute;
}

export function resolveOvertimeAuthorizedWindow(record) {
  if (!record) return null;

  const requestedStart = clockMinutes(record.start_time);
  const requestedEnd = clockMinutes(record.end_time);

  if (
    requestedStart === null ||
    requestedEnd === null ||
    requestedStart === requestedEnd
  ) {
    return null;
  }

  const overnight = requestedEnd < requestedStart;

  const requestedDuration =
    requestedEnd - requestedStart + (overnight ? 1440 : 0);

  const requestedMinutes = Number(record.requested_minutes);
  const approvedMinutes = Number(record.approved_minutes);

  if (
    !Number.isSafeInteger(requestedMinutes) ||
    !Number.isSafeInteger(approvedMinutes) ||
    requestedMinutes !== requestedDuration ||
    approvedMinutes <= 0 ||
    approvedMinutes > requestedMinutes
  ) {
    return null;
  }

  const hasStart = record.approved_start_time != null;
  const hasEnd = record.approved_end_time != null;

  if (hasStart !== hasEnd) return null;

  // Historical full approvals remain unambiguous.
  if (!hasStart && !hasEnd) {
    if (approvedMinutes !== requestedMinutes) return null;

    return {
      startTime: record.start_time,
      endTime: record.end_time,
      minutes: approvedMinutes,
      overnight,
    };
  }

  const approvedStart = clockMinutes(record.approved_start_time);
  const approvedEnd = clockMinutes(record.approved_end_time);

  if (approvedStart === null || approvedEnd === null) {
    return null;
  }

  // Preserve full overnight financial authorization.
  // Partial overnight authorization requires explicit date support.
  if (overnight) {
    if (
      approvedMinutes !== requestedMinutes ||
      approvedStart !== requestedStart ||
      approvedEnd !== requestedEnd
    ) {
      return null;
    }
  } else if (
    approvedStart < requestedStart ||
    approvedEnd > requestedEnd ||
    approvedEnd <= approvedStart ||
    approvedEnd - approvedStart !== approvedMinutes
  ) {
    return null;
  }

  return {
    startTime: record.approved_start_time,
    endTime: record.approved_end_time,
    minutes: approvedMinutes,
    overnight,
  };
}
