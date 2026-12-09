export function mergeAttendanceIntervals(intervals = []) {
  const sorted = intervals.filter(([start,end]) => Number.isFinite(start) && Number.isFinite(end) && end > start).map(([start,end]) => [start,end]).sort((a,b) => a[0]-b[0] || a[1]-b[1]);
  const merged = [];
  for (const [start,end] of sorted) {
    const last = merged[merged.length-1];
    if (last && start <= last[1]) last[1] = Math.max(last[1],end);
    else merged.push([start,end]);
  }
  return merged;
}

export function attendanceIntervalMinutes(intervals = []) {
  return mergeAttendanceIntervals(intervals).reduce((sum,[start,end]) => sum+end-start,0);
}

export function intersectAttendanceIntervals(left = [], right = []) {
  const result = [];
  for (const [a,b] of mergeAttendanceIntervals(left)) {
    for (const [c,d] of mergeAttendanceIntervals(right)) {
      const start = Math.max(a,c);
      const end = Math.min(b,d);
      if (end > start) result.push([start,end]);
    }
  }
  return mergeAttendanceIntervals(result);
}

export function subtractAttendanceIntervals(source = [], excluded = []) {
  let remaining = mergeAttendanceIntervals(source);
  for (const [a,b] of mergeAttendanceIntervals(excluded)) {
    remaining = remaining.flatMap(([start,end]) => {
      if (b <= start || a >= end) return [[start,end]];
      return [[start,Math.min(end,a)],[Math.max(start,b),end]].filter(([s,e]) => e>s);
    });
  }
  return remaining;
}

export function clipAttendanceIntervals(intervals = [], start, end) {
  return intersectAttendanceIntervals(intervals,[[start,end]]);
}
