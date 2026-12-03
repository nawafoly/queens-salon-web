import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const read = path =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const portal = read("src/pages/EmployeePortal.tsx");
const page = read("src/pages/hr/EmployeeRequests.tsx");
const service = read("src/services/employeeRequests.ts");

test("retired employee request pages remain deleted", () => {
  for (const file of [
    "src/pages/hr/EmployeeLeave.tsx",
    "src/pages/hr/EmployeePermissionRequests.tsx",
  ]) {
    assert.equal(
      existsSync(new URL(`../${file}`, import.meta.url)),
      false
    );
  }
});

test("historical request routes retain canonical redirects", () => {
  assert.match(
    portal,
    /path="leave"[\s\S]{0,180}\/employee\/requests\?new=leave/
  );
  assert.match(
    portal,
    /path="permission"[\s\S]{0,180}\/employee\/requests\?new=permission/
  );
});

test("canonical request center retains own-view authorization", () => {
  assert.match(
    portal,
    /path="requests"[\s\S]{0,180}permission="employee_requests\.own\.view"/
  );
});

test("employee submission uses the self-service Core endpoint", () => {
  assert.match(page, /\bcreateEmployeeRequest\s*\(/);
  assert.doesNotMatch(page, /\bcreateManagedLeaveRequest\s*\(/);
  assert.doesNotMatch(page, /\bcreateLeaveRequest\s*\(/);
  assert.doesNotMatch(page, /services\/employeeHub/);

  const start = service.indexOf(
    "export async function createEmployeeRequest("
  );

  const end = service.indexOf(
    "export async function employeeRequestAction("
  );

  assert.ok(start >= 0 && end > start);

  const self = service.slice(start, end);

  assert.match(self, /\/api\/core\/hr\/employee-requests\/mine/);
  assert.match(self, /method: "POST"/);
});

test("retired managed employee request client must not return", () => {
  assert.doesNotMatch(service, /\bcreateManagedEmployeeRequest\b/);
});
