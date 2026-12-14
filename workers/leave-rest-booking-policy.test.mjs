import assert from "node:assert/strict";
import test from "node:test";

import {
  resolveStaffBookingDay,
  resolveStaffBookingDaysBatch,
  deriveBookingWorkingRanges,
} from "./core/repositories/booking-staff-policy.js";

const salonId = "main";
const staff = {
  id: "emp-1",
  active: 1,
  employment_status: "active",
};

function fakeDb({
  date = "2026-08-31",
  leave = false,
  recall = false,
  weeklyOff = false,
  weeklyRestAssignment = false,
  overtimeFacts = [],
} = {}) {
  const rows = {
    employee_leaves: leave
      ? [{
          id: "leave-1",
          salon_id: salonId,
          employee_id: staff.id,
          status: "approved",
          leave_type: "annual",
          duration_kind: "full_day",
          start_date: date,
          end_date: date,
        }]
      : [],
    employee_leave_recalls: recall
      ? [{
          id: "recall-1",
          salon_id: salonId,
          leave_id: "leave-1",
          employee_id: staff.id,
          recall_date: date,
          status: "active",
        }]
      : [],
    employee_absences: [],
    employee_overtime_records: overtimeFacts.map(fact => fact.record),
    employee_requests: overtimeFacts.map(fact => fact.request),
    employee_weekly_rest_work_assignments: weeklyRestAssignment
      ? [{
          id: "rest-work-1",
          salon_id: salonId,
          employee_id: staff.id,
          rest_date: date,
          start_time: "15:00",
          end_time: "23:00",
          attendance_lock_enabled: 0,
          attendance_lock_after_minutes: 0,
          status: "assigned",
          created_at: date + "T00:00:00.000Z",
        }]
      : [],
  };

  return {
    __fakeD1: true,
    rows(table) {
      return rows[table] || [];
    },
    async first(sql, params = []) {
      const q = String(sql).replace(/\s+/g, " ").trim();

      if (
        q.includes("FROM employee_profiles p") &&
        q.includes("FROM employee_employment e")
      ) {
        return {
          employee_id: staff.id,
          has_profile: 1,
          has_employment: 1,
          profile_status: "active",
          employment_status: "active",
          end_date: null,
        };
      }

      if (q.includes("FROM employee_weekly_rest_work_assignments")) {
        return rows.employee_weekly_rest_work_assignments.find(
          (row) =>
            row.salon_id === params[0] &&
            row.employee_id === params[1] &&
            row.rest_date === params[2] &&
            row.status === "assigned"
        ) || null;
      }

      if (q.includes("FROM hr_schedule_exceptions")) return null;
      if (q.includes("FROM hr_shift_assignments")) return null;

      if (q.includes("FROM hr_work_schedules")) {
        return {
          id: "schedule-1",
          salon_id: salonId,
          employee_id: staff.id,
          weekday: params[2],
          active: weeklyOff ? 0 : 1,
          start_time: "15:00",
          end_time: "23:00",
          template_start_time: "15:00",
          template_end_time: "23:00",
          attendance_lock_enabled: 0,
          attendance_lock_after_minutes: 0,
          late_grace_minutes: 0,
          break_minutes: 0,
          overtime_after_minutes: 0,
        };
      }

      throw new Error("Unhandled fake first query: " + q);
    },
    async all(sql) {
      const q = String(sql).replace(/\s+/g, " ").trim();
      if (q.includes("FROM employee_leaves")) return rows.employee_leaves;
      if (q.includes("FROM employee_absences")) return rows.employee_absences;
      if (q.includes("FROM employee_weekly_rest_work_assignments")) {
        return rows.employee_weekly_rest_work_assignments;
      }
      throw new Error("Unhandled fake all query: " + q);
    },
  };
}

test("approved annual leave remains unavailable for booking without recall", async () => {
  const date = "2026-08-31";
  const day = await resolveStaffBookingDay(
    fakeDb({ date, leave: true }),
    salonId,
    staff,
    date
  );
  assert.equal(day.available, false);
  assert.equal(day.reason, "approved_leave");
});

test("active annual recall removes only that date from the booking leave block", async () => {
  const date = "2026-08-31";
  const day = await resolveStaffBookingDay(
    fakeDb({ date, leave: true, recall: true }),
    salonId,
    staff,
    date
  );
  assert.equal(day.available, true);
  assert.equal(day.source, "weekly_schedule");
});

test("weekly rest remains unavailable without an explicit work assignment", async () => {
  const date = "2026-08-31";
  const day = await resolveStaffBookingDay(
    fakeDb({ date, weeklyOff: true }),
    salonId,
    staff,
    date
  );
  assert.equal(day.available, false);
  assert.equal(day.reason, "weekly_or_schedule_off");
});

test("weekly-rest work assignment opens the authorized booking window without rewriting the schedule", async () => {
  const date = "2026-08-31";
  const day = await resolveStaffBookingDay(
    fakeDb({
      date,
      weeklyOff: true,
      weeklyRestAssignment: true,
    }),
    salonId,
    staff,
    date,
    "16:00",
    "17:00"
  );
  assert.equal(day.available, true);
  assert.equal(day.source, "weekly_rest_work_assignment");
  assert.equal(day.startTime, "15:00");
  assert.equal(day.endTime, "23:00");
});

test("batch booking policy applies recall and weekly-rest authorization consistently", async () => {
  const date = "2026-08-31";

  const recallBatch = await resolveStaffBookingDaysBatch(
    fakeDb({ date, leave: true, recall: true }),
    salonId,
    [staff],
    date
  );
  assert.equal(recallBatch[0].day.available, true);

  const restBatch = await resolveStaffBookingDaysBatch(
    fakeDb({ date, weeklyOff: true, weeklyRestAssignment: true }),
    salonId,
    [staff],
    date
  );
  assert.equal(restBatch[0].day.available, true);
  assert.equal(restBatch[0].day.source, "weekly_rest_work_assignment");
});

test("ARC-104-113 regression: login status does not control operational booking", async () => { const date = "2026-08-31"; for (const status of ["disabled","pending","deleted",undefined]) { const employee = {...staff, hr_account_status: status}; const day = await resolveStaffBookingDay(fakeDb({date}),salonId,employee,date,"16:00","17:00"); assert.equal(day.available,true); } }); test("ARC-104-113 regression: inactive employment remains blocked", async () => { const date = "2026-08-31"; const day = await resolveStaffBookingDay(fakeDb({date}),salonId,{...staff,hr_employment_status:"inactive",hr_account_status:"active"},date); assert.equal(day.available,false); }); test("ARC-104-113 regression: rest assignment rejects booking outside authorized hours", async () => { const date = "2026-08-31"; const day = await resolveStaffBookingDay(fakeDb({date,weeklyOff:true,weeklyRestAssignment:true}),salonId,staff,date,"14:00","15:00"); assert.equal(day.available,false); assert.equal(day.reason,"outside_shift"); }); test("ARC-104-113 regression: rest assignment does not override approved leave", async () => { const date = "2026-08-31"; const day = await resolveStaffBookingDay(fakeDb({date,weeklyOff:true,weeklyRestAssignment:true,leave:true}),salonId,staff,date); assert.equal(day.available,false); assert.equal(day.reason,"approved_leave"); });


const overtimeScope = {
  salonId: 'main',
  employeeId: 'emp-1',
  date: '2026-08-31',
};

const normalBookingWindow = {
  startTime: '15:00',
  endTime: '20:00',
};

function overtimeBookingFact(
  id,
  start,
  end,
  minutes,
  recordOverrides = {},
  requestOverrides = {}
) {
  return {
    record: {
      id,
      salon_id: 'main',
      employee_id: 'emp-1',
      request_id: `request-${id}`,
      date_key: overtimeScope.date,
      start_time: start,
      end_time: end,
      requested_minutes: minutes,
      approved_minutes: minutes,
      financial_status: 'pending_attendance',
      payout_status: 'approved',
      ...recordOverrides,
    },
    request: {
      id: `request-${id}`,
      salon_id: 'main',
      employee_id: 'emp-1',
      request_type: 'overtime',
      status: 'completed',
      execution_status: 'completed',
      source_reference_type: 'overtime',
      source_reference_id: id,
      ...requestOverrides,
    },
  };
}

function overtimeWorkingRanges(facts) {
  return deriveBookingWorkingRanges(
    normalBookingWindow,
    facts,
    overtimeScope
  );
}

test('ARC-113: authorized overtime before shift extends booking', () => {
  assert.deepEqual(
    overtimeWorkingRanges([
      overtimeBookingFact('before', '13:00', '15:00', 120),
    ]),
    [{ startTime: '13:00', endTime: '20:00' }]
  );
});

test('ARC-113: authorized overtime after shift extends booking', () => {
  assert.deepEqual(
    overtimeWorkingRanges([
      overtimeBookingFact('after', '20:00', '22:00', 120),
    ]),
    [{ startTime: '15:00', endTime: '22:00' }]
  );
});

test('ARC-113: overtime before and after shift merges correctly', () => {
  assert.deepEqual(
    overtimeWorkingRanges([
      overtimeBookingFact('after', '20:00', '22:00', 120),
      overtimeBookingFact('before', '13:00', '15:00', 120),
    ]),
    [{ startTime: '13:00', endTime: '22:00' }]
  );
});

test('ARC-113: disconnected overtime does not open the gap', () => {
  assert.deepEqual(
    overtimeWorkingRanges([
      overtimeBookingFact('later', '21:00', '23:00', 120),
    ]),
    [
      { startTime: '15:00', endTime: '20:00' },
      { startTime: '21:00', endTime: '23:00' },
    ]
  );
});

test('ARC-113: pending and cancelled requests cannot open booking', () => {
  for (const status of ['submitted', 'approved', 'executing', 'cancelled', 'rejected']) {
    assert.deepEqual(
      overtimeWorkingRanges([
        overtimeBookingFact('invalid', '20:00', '22:00', 120, {}, { status }),
      ]),
      [normalBookingWindow]
    );
  }
});

test('ARC-113: partial approval cannot authorize an ambiguous interval', () => {
  assert.deepEqual(
    overtimeWorkingRanges([
      overtimeBookingFact('partial', '20:00', '22:00', 120, {
        approved_minutes: 60,
      }),
    ]),
    [normalBookingWindow]
  );
});

test('ARC-113: financial settlement does not control operational authorization', () => {
  for (const financial_status of [
    'pending_attendance',
    'ready_for_payroll',
    'included',
    'comp_time_credited',
    'cancelled',
  ]) {
    assert.deepEqual(
      overtimeWorkingRanges([
        overtimeBookingFact('financial', '20:00', '22:00', 120, {
          financial_status,
        }),
      ]),
      [{ startTime: '15:00', endTime: '22:00' }]
    );
  }
});

test('ARC-113: mismatched scope and execution references are rejected', () => {
  const facts = [
    overtimeBookingFact('employee', '20:00', '22:00', 120, {
      employee_id: 'another-employee',
    }),
    overtimeBookingFact('salon', '20:00', '22:00', 120, {
      salon_id: 'another-salon',
    }),
    overtimeBookingFact('date', '20:00', '22:00', 120, {
      date_key: '2026-09-01',
    }),
    overtimeBookingFact('reference', '20:00', '22:00', 120, {}, {
      source_reference_id: 'unrelated-record',
    }),
  ];

  assert.deepEqual(
    overtimeWorkingRanges(facts),
    [normalBookingWindow]
  );
});

test('ARC-113: overtime cannot create a booking window without a base shift', () => {
  assert.deepEqual(
    deriveBookingWorkingRanges(
      null,
      [overtimeBookingFact('off', '20:00', '22:00', 120)],
      overtimeScope
    ),
    []
  );
});

test('ARC-113: invalid and cross-midnight overtime stays closed pending explicit support', () => {
  assert.deepEqual(
    overtimeWorkingRanges([
      overtimeBookingFact('overnight', '23:00', '01:00', 120),
      overtimeBookingFact('invalid', '25:00', '26:00', 60),
      overtimeBookingFact('mismatch', '20:00', '22:00', 60),
    ]),
    [normalBookingWindow]
  );
});


test('ARC-113 integration: single and batch booking policy use authorized overtime', async () => {
  const date = overtimeScope.date;
  const facts = [
    overtimeBookingFact('early', '12:00', '14:00', 120),
    overtimeBookingFact('late', '23:00', '23:50', 50),
  ];

  const db = fakeDb({ date, overtimeFacts: facts });

  const day = await resolveStaffBookingDay(db, salonId, staff, date);
  const batch = await resolveStaffBookingDaysBatch(db, salonId, [staff], date);

  assert.deepEqual(day.workingRanges, [
    { startTime: '12:00', endTime: '14:00' },
    { startTime: '15:00', endTime: '23:50' },
  ]);

  assert.deepEqual(batch[0].day.workingRanges, day.workingRanges);

  assert.equal(
    (await resolveStaffBookingDay(db, salonId, staff, date, '12:00', '13:00')).available,
    true
  );

  assert.equal(
    (await resolveStaffBookingDay(db, salonId, staff, date, '14:00', '14:30')).available,
    false
  );

  assert.equal(
    (await resolveStaffBookingDay(db, salonId, staff, date, '13:30', '15:30')).available,
    false
  );

  assert.equal(
    (await resolveStaffBookingDay(db, salonId, staff, date, '23:00', '23:40')).available,
    true
  );

  assert.equal(
    (await resolveStaffBookingDay(db, salonId, staff, date, '23:30', '23:55')).available,
    false
  );

  assert.ok(day.blockedRanges.some(range =>
    range.startTime === '14:00' && range.endTime === '15:00'
  ));
});

test('ARC-113 integration: overtime cannot override leave, absence or rest', async () => {
  const date = overtimeScope.date;
  const overtimeFacts = [
    overtimeBookingFact('early', '13:00', '15:00', 120),
  ];

  for (const options of [
    { leave: true },
    { weeklyOff: true },
  ]) {
    const day = await resolveStaffBookingDay(
      fakeDb({ date, overtimeFacts, ...options }),
      salonId, staff, date
    );
    assert.equal(day.available, false);
  }

  const absentDb = fakeDb({ date, overtimeFacts });

  absentDb.rows('employee_absences').push({
    id: 'absence-test',
    salon_id: salonId,
    employee_id: staff.id,
    date_key: date,
  });

  assert.equal(
    (await resolveStaffBookingDay(absentDb, salonId, staff, date)).available,
    false
  );

  const restDb = fakeDb({
    date, weeklyOff: true, weeklyRestAssignment: true, overtimeFacts
  });

  assert.equal(
    (await resolveStaffBookingDay(restDb, salonId, staff, date, '13:00', '14:00')).available,
    false
  );
});

test('ARC-113 integration: partial leave blocks overlapping overtime', async () => {
  const date = overtimeScope.date;
  const db = fakeDb({
    date,
    overtimeFacts: [
      overtimeBookingFact('early', '13:00', '15:00', 120),
    ],
  });

  db.rows('employee_leaves').push({
    id: 'partial-leave-test',
    salon_id: salonId,
    employee_id: staff.id,
    status: 'approved',
    start_date: date,
    end_date: date,
    duration_kind: 'partial',
    partial_start_time: '14:00',
    partial_end_time: '14:30',
  });

  const blocked = await resolveStaffBookingDay(
    db, salonId, staff, date, '14:00', '14:30'
  );

  assert.equal(blocked.available, false);
  assert.equal(blocked.reason, 'partial_leave');

  assert.equal(
    (await resolveStaffBookingDay(db, salonId, staff, date, '13:00', '14:00')).available,
    true
  );
});
