// CORE D1 ONLY — booking availability must follow the operational HR truth.

import {
  cleanText,
  dbAll,
  dbFirst,
  placeholders,
} from '../d1.js';
import {
  resolveEmployeeShift,
  resolveEmployeeShiftsBatch,
} from './shift-control.js';
import { staffIsActive } from './staff.js';
import { resolveOvertimeAuthorizedWindow } from './overtime-authorized-window.js';

function safeFakeRows(db, table) {
  if (!db?.__fakeD1 || typeof db.rows !== 'function') return [];
  try {
    return db.rows(table);
  } catch {
    return [];
  }
}



function activeRecallIdsForDateFake(db, salonId, date) {
  return new Set(
    safeFakeRows(db, 'employee_leave_recalls')
      .filter((row) =>
        row.salon_id === salonId &&
        cleanText(row.recall_date) === date &&
        cleanText(row.status).toLowerCase() === 'active'
      )
      .map((row) => cleanText(row.leave_id))
      .filter(Boolean)
  );
}

async function approvedLeavesForDate(db, salonId, employeeId, date) {
  if (db?.__fakeD1) {
    const recalledLeaveIds = activeRecallIdsForDateFake(db, salonId, date);
    return safeFakeRows(db, 'employee_leaves').filter((row) =>
      row.salon_id === salonId &&
      cleanText(row.employee_id) === employeeId &&
      cleanText(row.status).toLowerCase() === 'approved' &&
      cleanText(row.start_date) <= date &&
      cleanText(row.end_date) >= date &&
      !recalledLeaveIds.has(cleanText(row.id))
    );
  }

  return dbAll(
    db,
    `SELECT leave.* FROM employee_leaves leave
      WHERE leave.salon_id = ?
        AND leave.employee_id = ?
        AND LOWER(leave.status) = 'approved'
        AND leave.start_date <= ?
        AND leave.end_date >= ?
        AND NOT EXISTS (
          SELECT 1 FROM employee_leave_recalls recall
           WHERE recall.salon_id = leave.salon_id
             AND recall.leave_id = leave.id
             AND recall.recall_date = ?
             AND recall.status = 'active'
        )
      ORDER BY leave.start_date DESC`,
    [salonId, employeeId, date, date, date]
  );
}

async function absenceForDate(db, salonId, employeeId, date) {
  if (db?.__fakeD1) {
    return safeFakeRows(db, 'employee_absences').find((row) =>
      row.salon_id === salonId &&
      cleanText(row.employee_id) === employeeId &&
      cleanText(row.date_key) === date
    ) || null;
  }

  return dbFirst(
    db,
    `SELECT * FROM employee_absences
      WHERE salon_id = ? AND employee_id = ? AND date_key = ?
      ORDER BY created_at DESC LIMIT 1`,
    [salonId, employeeId, date]
  );
}

function bookingClockMinutes(value) {
  const time = cleanText(value);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

// Operational authorization is independent of financial settlement.
// A partial approval without an explicit interval cannot extend booking.
function authorizedOvertimeBookingRange(record, request, scope) {
  if (
    !record ||
    !request ||
    record.salon_id !== scope.salonId ||
    request.salon_id !== scope.salonId ||
    record.employee_id !== scope.employeeId ||
    request.employee_id !== scope.employeeId ||
    record.date_key !== scope.date ||
    request.id !== record.request_id ||
    request.request_type !== 'overtime' ||
    request.status !== 'completed' ||
    request.execution_status !== 'completed' ||
    request.source_reference_type !== 'overtime' ||
    request.source_reference_id !== record.id
  ) {
    return null;
  }

  const window = resolveOvertimeAuthorizedWindow(record);

  if (!window || window.overnight) return null;

  return {
    startTime: window.startTime,
    endTime: window.endTime,
  };
}

export function deriveBookingWorkingRanges(
  baseWindow,
  overtimeFacts = [],
  scope = {}
) {
  const startTime = cleanText(baseWindow?.startTime);
  const endTime = cleanText(baseWindow?.endTime);

  const start = bookingClockMinutes(startTime);
  const end = bookingClockMinutes(endTime);

  // Overtime alone must not override a missing or invalid base window.
  if (start === null || end === null || end <= start) {
    return [];
  }

  const windows = [{ startTime, endTime }];

  for (const fact of overtimeFacts) {
    const range = authorizedOvertimeBookingRange(
      fact.record,
      fact.request,
      scope
    );

    if (range) windows.push(range);
  }

  windows.sort(
    (a, b) =>
      a.startTime.localeCompare(b.startTime) ||
      a.endTime.localeCompare(b.endTime)
  );

  const merged = [];

  for (const window of windows) {
    const previous = merged[merged.length - 1];

    if (previous && window.startTime <= previous.endTime) {
      if (window.endTime > previous.endTime) {
        previous.endTime = window.endTime;
      }
    } else {
      merged.push({ ...window });
    }
  }

  return merged;
}

export async function loadBookingOvertimeFacts(
  db,
  salonId,
  employeeIds,
  date
) {
  const ids = Array.from(new Set(employeeIds.map(cleanText).filter(Boolean)));
  const wanted = new Set(ids);
  const result = new Map();

  function append(record, request) {
    const employeeId = cleanText(record?.employee_id);

    if (!wanted.has(employeeId)) return;

    if (!authorizedOvertimeBookingRange(record, request, {
      salonId,
      employeeId,
      date,
    })) return;

    const facts = result.get(employeeId) || [];
    facts.push({ record, request });
    result.set(employeeId, facts);
  }

  if (!ids.length) return result;

  if (db?.__fakeD1) {
    const requests = new Map(
      safeFakeRows(db, 'employee_requests')
        .filter(row => row.salon_id === salonId)
        .map(row => [row.id, row])
    );

    const revokedIds = new Set(
      safeFakeRows(db, 'employee_overtime_booking_revocations')
        .filter(row => row.salon_id === salonId)
        .map(row => row.overtime_record_id)
    );

    for (const record of safeFakeRows(db, 'employee_overtime_records')) {
      if (revokedIds.has(record.id)) continue;
      append(record, requests.get(record.request_id));
    }

    return result;
  }

  // Bound query parameters for D1 and avoid one query per employee.
  for (let offset = 0; offset < ids.length; offset += 80) {
    const chunk = ids.slice(offset, offset + 80);

    const rows = await dbAll(
      db,
      `SELECT overtime.*,
              request.id AS booking_request_id,
              request.salon_id AS booking_request_salon_id,
              request.employee_id AS booking_request_employee_id,
              request.request_type AS booking_request_type,
              request.status AS booking_request_status,
              request.execution_status AS booking_execution_status,
              request.source_reference_type AS booking_reference_type,
              request.source_reference_id AS booking_reference_id
         FROM employee_overtime_records overtime
         JOIN employee_requests request
           ON request.salon_id = overtime.salon_id
          AND request.id = overtime.request_id
          AND request.employee_id = overtime.employee_id
        WHERE overtime.salon_id = ?
          AND overtime.date_key = ?
          AND overtime.employee_id IN (${placeholders(chunk.length)})
          AND request.request_type = 'overtime'
          AND request.status = 'completed'
          AND request.execution_status = 'completed'
          AND request.source_reference_type = 'overtime'
          AND request.source_reference_id = overtime.id
          AND NOT EXISTS (
            SELECT 1
              FROM employee_overtime_booking_revocations revocation
             WHERE revocation.salon_id = overtime.salon_id
               AND revocation.overtime_record_id = overtime.id
          )`,
      [salonId, date, ...chunk]
    );

    for (const row of rows) {
      append(row, {
        id: row.booking_request_id,
        salon_id: row.booking_request_salon_id,
        employee_id: row.booking_request_employee_id,
        request_type: row.booking_request_type,
        status: row.booking_request_status,
        execution_status: row.booking_execution_status,
        source_reference_type: row.booking_reference_type,
        source_reference_id: row.booking_reference_id,
      });
    }
  }

  return result;
}

function resolvedShiftWindow(shift) {
  const start = cleanText(
    shift?.start_time || shift?.startTime || shift?.template_start_time || shift?.templateStartTime
  );
  const end = cleanText(
    shift?.end_time || shift?.endTime || shift?.template_end_time || shift?.templateEndTime
  );
  return { start, end };
}

function timeInsideRange(time, start, end) {
  const value = cleanText(time);
  if (!value || !start || !end) return false;
  return value >= start && value <= end;
}

function isPartialLeave(row) {
  return cleanText(row?.duration_kind).toLowerCase() === 'partial' &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(cleanText(row?.partial_start_time)) &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(cleanText(row?.partial_end_time));
}

function rangesOverlap(startA, endA, startB, endB) {
  return Boolean(startA && endA && startB && endB && startA < endB && endA > startB);
}

function partialLeaveRanges(leaves) {
  return leaves
    .filter(isPartialLeave)
    .map((row) => ({
      startTime: cleanText(row.partial_start_time),
      endTime: cleanText(row.partial_end_time),
      source: 'employee_leaves',
      reason: 'partial_leave',
      leaveId: cleanText(row.id),
      leaveType: cleanText(row.leave_type),
    }));
}

function resolveStaffBookingDayFromFacts(
  staff,
  date,
  leaves,
  absence,
  shift,
  startTime = "",
  endTime = "",
  overtimeFacts = [],
  salonId = ""
) {
  const employeeId =
    cleanText(
      staff?.id
    );

  if (
    !employeeId ||
    !date ||
    !staffIsActive(
      staff
    )
  ) {
    return {
      available: false,
      reason: "inactive",
      source: "staff",
      blockedRanges: [],
    };
  }

  const fullLeave =
    leaves.find(
      (row) =>
        !isPartialLeave(row)
    );

  if (fullLeave) {
    return {
      available: false,
      reason:
        "approved_leave",
      source:
        "employee_leaves",
      leaveType:
        cleanText(
          fullLeave.leave_type
        ),
      leaveId:
        cleanText(
          fullLeave.id
        ),
      leaveNote:
        cleanText(
          fullLeave.hr_note ||
            fullLeave.employee_note
        ),
      blockedRanges: [],
    };
  }

  const blockedRanges =
    partialLeaveRanges(
      leaves
    );

  if (
    startTime &&
    endTime &&
    blockedRanges.some(
      (range) =>
        rangesOverlap(
          startTime,
          endTime,
          range.startTime,
          range.endTime
        )
    )
  ) {
    return {
      available: false,
      reason:
        "partial_leave",
      source:
        "employee_leaves",
      blockedRanges,
    };
  }

  if (absence) {
    return {
      available: false,
      reason: "absence",
      source:
        "employee_absences",
      absenceType:
        cleanText(
          absence.absence_type
        ),
      absenceId:
        cleanText(
          absence.id
        ),
      blockedRanges,
    };
  }

  if (
    shift &&
    cleanText(
      shift.source
    ) !== "none"
  ) {
    const exceptionType =
      cleanText(
        shift.exception_type ||
        shift.exceptionType
      ).toLowerCase();

    if (
      exceptionType === "off" ||
      exceptionType === "rest" ||
      Number(
        shift.active
      ) === 0
    ) {
      return {
        available: false,
        reason:
          exceptionType ===
          "rest"
            ? "rest"
            : "weekly_or_schedule_off",
        source:
          cleanText(
            shift.source
          ) ||
          "hr_schedule",
        shift,
        blockedRanges,
      };
    }

    const {
      start,
      end,
    } =
      resolvedShiftWindow(
        shift
      );

    const workingRanges = deriveBookingWorkingRanges(
      { startTime: start, endTime: end },
      cleanText(shift.source) === 'weekly_rest_work_assignment'
        ? []
        : overtimeFacts,
      { salonId, employeeId, date }
    );

    if (!workingRanges.length) {
      return {
        available: false,
        reason:
          "no_working_window",
        source:
          cleanText(
            shift.source
          ),
        shift,
        blockedRanges,
      };
    }

    const windowStart = workingRanges[0].startTime;
    const windowEnd = workingRanges[workingRanges.length - 1].endTime;

    // Preserve compatibility for consumers using outer bounds
    // and blockedRanges instead of multiple working windows.
    for (let index = 1; index < workingRanges.length; index += 1) {
      blockedRanges.push({
        startTime: workingRanges[index - 1].endTime,
        endTime: workingRanges[index].startTime,
        source: 'hr_schedule',
        reason: 'outside_authorized_working_range',
      });
    }

    if (startTime || endTime) {
      const from = bookingClockMinutes(startTime);
      const to = bookingClockMinutes(endTime);

      if (
        from === null ||
        to === null ||
        to <= from ||
        !workingRanges.some(range =>
          startTime >= range.startTime &&
          endTime <= range.endTime
        )
      ) {
        return {
          available: false,
          reason:
            "outside_shift",
          source:
            cleanText(
              shift.source
            ),
          startTime: windowStart,
          endTime: windowEnd,
          workingRanges,
          shift,
          blockedRanges,
        };
      }
    }

    return {
      available: true,
      reason: "",
      source:
        cleanText(
          shift.source
        ),
      startTime: windowStart,
      endTime: windowEnd,
      workingRanges,
      shift,
      blockedRanges,
    };
  }

  return {
    available: false,
    reason:
      "no_hr_schedule",
    source:
      "hr_schedule",
    blockedRanges,
  };
}

export async function resolveStaffBookingDay(
  db,
  salonId,
  staff,
  dateValue,
  startTime = "",
  endTime = ""
) {
  const employeeId =
    cleanText(
      staff?.id
    );

  const date =
    cleanText(
      dateValue
    );

  if (
    !employeeId ||
    !date ||
    !staffIsActive(
      staff
    )
  ) {
    return resolveStaffBookingDayFromFacts(
      staff,
      date,
      [],
      null,
      null,
      startTime,
      endTime
    );
  }

  const leaves =
    await approvedLeavesForDate(
      db,
      salonId,
      employeeId,
      date
    );

  if (
    leaves.some(
      (row) =>
        !isPartialLeave(row)
    )
  ) {
    return resolveStaffBookingDayFromFacts(
      staff,
      date,
      leaves,
      null,
      null,
      startTime,
      endTime
    );
  }

  const absence =
    await absenceForDate(
      db,
      salonId,
      employeeId,
      date
    );

  if (absence) {
    return resolveStaffBookingDayFromFacts(
      staff,
      date,
      leaves,
      absence,
      null,
      startTime,
      endTime
    );
  }

  const shift =
    await resolveEmployeeShift(
      db,
      salonId,
      employeeId,
      date
    ).catch(
      () => null
    );

  const overtimeByEmployee = await loadBookingOvertimeFacts(
    db, salonId, [employeeId], date
  );

  return resolveStaffBookingDayFromFacts(
    staff,
    date,
    leaves,
    absence,
    shift,
    startTime,
    endTime,
    overtimeByEmployee.get(employeeId) || [],
    salonId
  );
}

export async function resolveStaffBookingDaysBatch(
  db,
  salonId,
  staffRows,
  dateValue
) {
  const date =
    cleanText(
      dateValue
    );

  const staff =
    (Array.isArray(staffRows)
      ? staffRows
      : []
    ).filter(
      (row) =>
        cleanText(row?.id)
    );

  if (!staff.length) {
    return [];
  }

  const employeeIds =
    Array.from(
      new Set(
        staff.map(
          (row) =>
            cleanText(row.id)
        )
      )
    );

  let leaves;
  let absences;

  if (db?.__fakeD1) {
    const wanted =
      new Set(
        employeeIds
      );

    const recalledLeaveIds =
      activeRecallIdsForDateFake(
        db,
        salonId,
        date
      );

    leaves =
      safeFakeRows(
        db,
        "employee_leaves"
      ).filter(
        (row) =>
          row.salon_id === salonId &&
          wanted.has(
            cleanText(row.employee_id)
          ) &&
          cleanText(row.status).toLowerCase() === "approved" &&
          cleanText(row.start_date) <= date &&
          cleanText(row.end_date) >= date &&
          !recalledLeaveIds.has(
            cleanText(row.id)
          )
      );

    absences =
      safeFakeRows(
        db,
        "employee_absences"
      ).filter(
        (row) =>
          row.salon_id === salonId &&
          wanted.has(
            cleanText(row.employee_id)
          ) &&
          cleanText(row.date_key) === date
      );
  } else {
    const marks =
      placeholders(
        employeeIds.length
      );

    [leaves, absences] =
      await Promise.all([
        dbAll(
          db,
          'SELECT leave.* FROM employee_leaves leave ' +
            'WHERE leave.salon_id = ? ' +
            'AND leave.employee_id IN (' + marks + ') ' +
            'AND LOWER(leave.status) = \'approved\' ' +
            'AND leave.start_date <= ? AND leave.end_date >= ? ' +
            'AND NOT EXISTS (' +
              'SELECT 1 FROM employee_leave_recalls recall ' +
              'WHERE recall.salon_id = leave.salon_id ' +
              'AND recall.leave_id = leave.id ' +
              'AND recall.recall_date = ? ' +
              'AND recall.status = \'active\'' +
            ') ORDER BY leave.employee_id, leave.start_date DESC',
          [
            salonId,
            ...employeeIds,
            date,
            date,
            date,
          ]
        ),
        dbAll(
          db,
          'SELECT * FROM employee_absences ' +
            'WHERE salon_id = ? ' +
            'AND employee_id IN (' + marks + ') ' +
            'AND date_key = ? ' +
            'ORDER BY employee_id, created_at DESC',
          [
            salonId,
            ...employeeIds,
            date,
          ]
        ),
      ]);
  }

  const overtimeByEmployee = await loadBookingOvertimeFacts(
    db, salonId, employeeIds, date
  );

  const shiftBatch =
    await resolveEmployeeShiftsBatch(
      db,
      salonId,
      {
        employeeIds,
        dateFrom: date,
        dateTo: date,
      }
    );

  const leavesByEmployee =
    new Map();

  for (const row of leaves) {
    const employeeId =
      cleanText(
        row.employee_id
      );
    const current =
      leavesByEmployee.get(
        employeeId
      ) || [];
    current.push(row);
    leavesByEmployee.set(
      employeeId,
      current
    );
  }

  const absenceByEmployee =
    new Map();

  for (const row of absences) {
    const employeeId =
      cleanText(
        row.employee_id
      );
    if (
      employeeId &&
      !absenceByEmployee.has(
        employeeId
      )
    ) {
      absenceByEmployee.set(
        employeeId,
        row
      );
    }
  }

  const shiftByEmployee =
    new Map(
      (Array.isArray(
        shiftBatch?.rows
      )
        ? shiftBatch.rows
        : []
      )
        .map(
          (row) => [
            cleanText(row?.employee_id),
            row,
          ]
        )
        .filter(
          ([employeeId]) =>
            employeeId
        )
    );

  return staff.map(
    (row) => {
      const employeeId =
        cleanText(
          row.id
        );

      return {
        employeeId,
        day:
          resolveStaffBookingDayFromFacts(
            row,
            date,
            leavesByEmployee.get(
              employeeId
            ) || [],
            absenceByEmployee.get(
              employeeId
            ) || null,
            shiftByEmployee.get(
              employeeId
            ) || null,
            undefined,
            undefined,
            overtimeByEmployee.get(employeeId) || [],
            salonId
          ),
      };
    }
  );
}

export async function staffCanPerformService(db, salonId, staffIdValue, serviceIdValue, options = {}) {
  const staffId = cleanText(staffIdValue);
  const serviceId = cleanText(serviceIdValue);
  if (!staffId || !serviceId) return false;

  // Historical assignments remain stored, but disabled catalog entries
  // must not grant booking eligibility.
  if (db?.__fakeD1) {
    const activeService = safeFakeRows(db, 'services').some((row) =>
      row.salon_id === salonId &&
      cleanText(row.id) === serviceId &&
      Number(row.active) === 1
    );
    return (activeService || options.allowInactiveCatalogService === true) &&
      safeFakeRows(db, 'staff_services').some((row) =>
      row.salon_id === salonId &&
      cleanText(row.staff_id) === staffId &&
      cleanText(row.service_id) === serviceId &&
      Number(row.active) === 1
    );
  }

  const row = await dbFirst(
    db,
    `SELECT ss.staff_id FROM staff_services ss
       ${options.allowInactiveCatalogService === true ? '' : `
         JOIN services svc ON svc.salon_id = ss.salon_id
           AND svc.id = ss.service_id AND svc.active = 1`}
      WHERE ss.salon_id = ? AND ss.staff_id = ? AND ss.service_id = ?
        AND ss.active = 1
      LIMIT 1`,
    [salonId, staffId, serviceId]
  );
  return Boolean(row);
}
