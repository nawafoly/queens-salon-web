import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  evaluateCheckInWindow,
} from "./attendance-worker.js";

async function source(path) {
  return readFile(
    new URL(`../${path}`, import.meta.url),
    "utf8"
  );
}

test("employee attendance portal uses self-service Core routes only", async () => {
  const portal = await source(
    "src/pages/hr/EmployeeOverview.tsx"
  );

  assert.doesNotMatch(
    portal,
    /CoreHrService\.listAbsences\(/
  );

  assert.doesNotMatch(
    portal,
    /CoreHrService\.resolveEmployeeShiftsRange\(/
  );

  assert.doesNotMatch(
    portal,
    /attendanceCoreEmployeeId/
  );

  assert.match(
    portal,
    /CoreHrService\.listMyAbsences\(\)/
  );

  assert.match(
    portal,
    /CoreHrService\.resolveMyShiftsRange\(/
  );

  assert.match(
    portal,
    /canAttemptCheckInWithServerValidation/
  );
});

test("Core exposes identity-bound attendance self-service routes", async () => {
  const core = await source(
    "workers/core/index.js"
  );

  assert.match(
    core,
    /\/api\/core\/hr\/employee-portal\/absences/
  );

  assert.match(
    core,
    /\/api\/core\/hr\/employee-portal\/resolved-shifts/
  );

  assert.match(
    core,
    /attendance\.own\.view/
  );

  assert.match(
    core,
    /requestedEmployeeId[\s\S]*requestedEmployeeId !== ownEmployeeId[\s\S]*403[\s\S]*core_attendance:cross_employee_forbidden/
  );

  assert.match(
    core,
    /employeeIds:\s*\[\s*ownEmployeeId\s*,?\s*\]/
  );
});

test("administrative attendance routes remain permission protected", async () => {
  const core = await source(
    "workers/core/index.js"
  );

  assert.match(
    core,
    /\/api\/core\/hr\/absences/
  );

  assert.match(
    core,
    /attendance\.absences\.manage/
  );

  assert.match(
    core,
    /\/api\/core\/hr\/resolved-shifts\/batch/
  );

  assert.match(
    core,
    /employees\.schedule\.manage/
  );
});

test("CoreHrService self calls never send browser-selected employee identity", async () => {
  const service = await source(
    "src/services/CoreHrService.ts"
  );

  assert.match(
    service,
    /async listMyAbsences\(\)/
  );

  assert.match(
    service,
    /\/api\/core\/hr\/employee-portal\/absences/
  );

  assert.match(
    service,
    /async resolveMyShiftsRange\(/
  );

  assert.match(
    service,
    /\/api\/core\/hr\/employee-portal\/resolved-shifts/
  );
});

test("check-in fails closed without canonical Core shift", () => {
  assert.deepEqual(
    evaluateCheckInWindow({
      type: "check_in",
      now: "2026-08-27T06:00:00.000Z",
      shift: null,
    }),
    {
      result: "rejected",
      rejectionReason:
        "core_shift_resolution_unavailable",
    }
  );

  assert.deepEqual(
    evaluateCheckInWindow({
      type: "check_in",
      now: "2026-08-27T06:00:00.000Z",
      shift: {
        source: "none",
      },
    }),
    {
      result: "rejected",
      rejectionReason:
        "not_scheduled_workday",
    }
  );

  assert.equal(
    evaluateCheckInWindow({
      type: "check_out",
      now: "2026-08-27T06:00:00.000Z",
      shift: null,
    }).result,
    "allowed"
  );
});

function readCalendarStatusColors(css, status, property) {
  const values = [];

  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = match[1];

    if (
      !new RegExp(
        "\\.is-" + status + "(?![\\w-])"
      ).test(selectors)
    ) {
      continue;
    }

    const declaration = new RegExp(
      "--employee-attendance-day-" +
        property +
        "\\s*:\\s*(#[0-9a-f]{6})\\b",
      "ig"
    );

    for (const value of match[2].matchAll(declaration)) {
      values.push(value[1].toLowerCase());
    }
  }

  assert.ok(values.length > 0, "Missing status: " + status);

  return [...new Set(values)];
}

test("late, leave and exception calendar colors are distinct", async () => {
  const css = await source(
    "src/styles/dashboard-v2/components/employee-attendance-month-status.css"
  );

  const expected = {
    complete: "#15803d",
    absent: "#dc2626",
    late: "#ea580c",
    leave: "#9333ea",
    "off-day": "#2563eb",
    exception: "#db2777",
    shortage: "#ca8a04",
    partial: "#475569",
  };

  for (const [status, accent] of Object.entries(expected)) {
    assert.deepEqual(
      readCalendarStatusColors(css, status, "accent"),
      [accent],
      "Conflicting accent declarations: " + status
    );
  }

  assert.equal(
    new Set(Object.values(expected)).size,
    Object.keys(expected).length
  );
});

test("calendar palette parser cannot borrow another status color", () => {
  const css = `
    .day.is-late {
      --employee-attendance-day-accent: #d97706;
    }
    .day.is-leave {
      --employee-attendance-day-accent: #ca8a04;
    }
  `;

  assert.deepEqual(
    readCalendarStatusColors(css, "late", "accent"),
    ["#d97706"]
  );

  assert.deepEqual(
    readCalendarStatusColors(css, "leave", "accent"),
    ["#ca8a04"]
  );

  assert.throws(
    () => readCalendarStatusColors(css, "exception", "accent")
  );
});

test("employee calendar keeps one short primary label and promotes off-day exceptions to exception", async () => {
  const view = await source(
    "src/components/AttendanceMonthView.tsx"
  );

  assert.match(
    view,
    /attendance-month__primary-status-label/
  );

  assert.match(
    view,
    /cell\.status === "off_day" && cell\.isException/
  );

  assert.doesNotMatch(
    view,
    /attendance-month__exception-label/
  );
});

test("employee attendance calendar follows the employee portal language", async () => {
  const [view, overview] = await Promise.all([
    source("src/components/AttendanceMonthView.tsx"),
    source("src/pages/hr/EmployeeOverview.tsx"),
  ]);

  assert.match(view, /language\?: "ar" \| "en"/);
  assert.match(view, /Employee attendance record|Attendance management/);
  assert.match(view, /dir=\{language === "ar" \? "rtl" : "ltr"\}/);
  assert.match(overview, /language=\{language\}/);
});

test("all attendance statuses have distinct canonical backgrounds", async () => {
  const css = await source(
    "src/styles/dashboard-v2/components/employee-attendance-month-status.css"
  );

  const expected = {
    complete: "#ecfdf3",
    absent: "#fee2e2",
    late: "#fff7ed",
    leave: "#f3e8ff",
    "off-day": "#eff6ff",
    exception: "#fce7f3",
    shortage: "#fefce8",
    partial: "#f1f5f9",
  };

  for (const [status, color] of Object.entries(expected)) {
    assert.deepEqual(
      readCalendarStatusColors(css, status, "bg"),
      [color],
      "Conflicting background: " + status
    );
  }

  assert.equal(
    new Set(Object.values(expected)).size,
    Object.keys(expected).length
  );
});
