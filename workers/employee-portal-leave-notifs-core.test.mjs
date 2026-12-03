import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const scoped = [
  "src/pages/EmployeePortal.tsx",
  "src/pages/hr/EmployeeRequests.tsx",
  "src/pages/hr/EmployeePayroll.tsx",
  "src/pages/hr/EmployeeNotifications.tsx",
  "src/components/EmployeeNotificationBellMenu.tsx",
];

test("employee portal leave/notifications scoped files do not import employeeHub", () => {
  for (const file of scoped) {
    const source = readFileSync(file, "utf8");
    assert.equal(
      /services\/employeeHub/.test(source),
      false,
      `${file} still imports employeeHub`
    );
  }
});

test("employee portal notifications use Core workforce + request notification services", () => {
  const portal = readFileSync("src/pages/EmployeePortal.tsx", "utf8");
  const notifications = readFileSync("src/pages/hr/EmployeeNotifications.tsx", "utf8");
  const bell = readFileSync("src/components/EmployeeNotificationBellMenu.tsx", "utf8");
  const core = readFileSync("src/services/employeeNotificationsCore.ts", "utf8");

  assert.match(portal, /employeeNotificationsCore/);
  assert.match(portal, /listEmployeeRequestNotifications/);
  assert.match(notifications, /markAllEmployeeNotificationsRead/);
  assert.match(notifications, /markAllEmployeeRequestNotificationsRead/);
  assert.match(bell, /employeeNotificationsCore/);
  assert.match(core, /CoreWorkforceService\.listNotifications/);
  assert.match(core, /CoreWorkforceService\.markAllNotificationsRead/);
  assert.equal(/firebase\/firestore/.test(core), false);
});

test("employee request center and retained leave adapters are Core-owned", () => {
  const page = readFileSync("src/pages/hr/EmployeeRequests.tsx", "utf8");
  const service = readFileSync("src/services/employeeRequests.ts", "utf8");
  const leaveCore = readFileSync("src/services/employeeLeaveRequestsCore.ts", "utf8");

  assert.match(page, /\bcreateEmployeeRequest\s*\(/);
  assert.doesNotMatch(page, /\bcreateManagedLeaveRequest\s*\(/);
  assert.match(service, /\/api\/core\/hr\/employee-requests\/mine/);

  assert.match(leaveCore, /listCoreEmployeeRequests\(\{ type: "leave"/);
  assert.doesNotMatch(leaveCore, /\bcreateManagedEmployeeRequest\b/);
  assert.doesNotMatch(leaveCore, /\blistMyEmployeeRequests\b/);
  assert.equal(/firebase\/firestore/.test(leaveCore), false);
});
