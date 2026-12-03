
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

function read(file) {
  return readFileSync(
    new URL(file, import.meta.url),
    "utf8"
  );
}

const helper = read("../src/helpers/hr/employeeLeave.ts");
const dashboard = read("../src/pages/DashboardEmployees.tsx");
const stats = read("../src/pages/dashboardEmployees/EmployeeStatsSection.tsx");
const admin = read("../src/pages/AdminHrDashboard.tsx");

const retired = ["normalizeEmployeeLeaveRequest","buildEmployeeLeaveRequestPayload","EMPLOYEE_LEAVE_REQUESTS_COLLECTION","EMPLOYEE_LEAVE_TYPE_OPTIONS","normalizeLeaveRequestUserId","normalizeLeaveRequestEmployeeDocId","normalizeLeaveRequestAuthUid","getEmployeeLeavePolicy"];

for (const name of retired) {
  test("retired helper remains absent: " + name, () => {
    const ast = ts.createSourceFile(
      "employeeLeave.ts",
      helper,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS
    );

    const hits = [];

    function visit(node) {
      if (ts.isIdentifier(node) && node.text === name) {
        hits.push(node);
      }

      ts.forEachChild(node, visit);
    }

    visit(ast);

    assert.equal(hits.length, 0);
  });
}

test("dashboard does not import retired leave policy", () => {
  assert.doesNotMatch(
    dashboard,
    /\bgetEmployeeLeavePolicy\b/
  );
});

test("historical normalizer cannot fabricate annual type", () => {
  assert.doesNotMatch(
    helper,
    /raw\.leaveType\s*\|\|\s*"annual"/
  );
});

test("active shared date and status helpers remain", () => {
  for (const name of [
    "getLeaveTypeLabel",
    "getLeaveStatusMeta",
    "formatLeaveDateRange",
    "calculateLeaveDaysCount",
  ]) {
    assert.ok(helper.includes("export function " + name));
  }
});

test("statistics uses central leave labels", () => {
  assert.match(
    stats,
    /function leaveTypeLabel\(value: string\)\s*\{\s*return getRecordedLeaveTypeLabel\(value\);/
  );
});

test("admin retains raw historical type for review", () => {
  assert.match(
    admin,
    /getLeaveTypeLabel\(item\.type\s*\?\?\s*item\.rawLeaveType\)/
  );
});
