import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { SA_LEAVE_TYPES } from "../src/helpers/hr/saLeaveEntitlements.js";

function load(file, dependencies) {
  const source = readFileSync(
    new URL(file, import.meta.url),
    "utf8"
  );

  const result = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
    reportDiagnostics: true,
  });

  assert.equal(
    (result.diagnostics || []).filter(
      item => item.category === ts.DiagnosticCategory.Error
    ).length,
    0
  );

  const exports = {};

  vm.runInNewContext(result.outputText, {
    exports,
    require(name) {
      assert.ok(
        Object.hasOwn(dependencies, name),
        "Unexpected dependency: " + name
      );

      return dependencies[name];
    },
  });

  return exports;
}

const labels = load(
  "../src/helpers/hr/leaveTypeLabels.ts",
  {
    "./saLeaveEntitlements.js": { SA_LEAVE_TYPES },
  }
);

const document = load(
  "../src/documents/leave/leaveRequestModel.ts",
  {
    "../../helpers/hr/leaveTypeLabels": labels,
    "../../services/employeeRequests": {
      EMPLOYEE_REQUEST_STATUS_LABELS: {
        submitted: "مقدم",
      },
    },
  }
);

const helper = load(
  "../src/helpers/hr/employeeLeave.ts",
  {
    "./leaveTypeLabels": labels,
  }
);

const {
  getRecordedLeaveTypeLabel,
  LEAVE_TYPE_LABELS,
} = labels;

test("UTF8 Arabic label survives file transport", () => {
  const actual = getRecordedLeaveTypeLabel("annual");

  assert.equal(actual.codePointAt(0), 0x0625);

  assert.equal(
    actual,
    "\u0625\u062c\u0627\u0632\u0629 \u0633\u0646\u0648\u064a\u0629"
  );
});

test("display registry exactly covers central policy types", () => {
  assert.deepEqual(
    Object.keys(LEAVE_TYPE_LABELS).sort(),
    Object.values(SA_LEAVE_TYPES).sort()
  );
});

for (const type of Object.values(SA_LEAVE_TYPES)) {
  test("Arabic and English labels: " + type, () => {
    const ar = getRecordedLeaveTypeLabel(type, "ar");
    const en = getRecordedLeaveTypeLabel(type, "en");

    assert.match(ar, /[\u0600-\u06FF]/);
    assert.doesNotMatch(ar, /[?\uFFFD]/);
    assert.match(en, /[A-Za-z]/);
    assert.notEqual(ar, type);

    assert.equal(helper.getLeaveTypeLabel(type), ar);
  });

  for (const language of ["ar", "en"]) {
    test("historical document: " + type + " " + language, () => {
      const result = document.buildLeaveRequestDocumentData({
        id: "synthetic-request",
        employee_id: "synthetic-employee",
        request_number: "LEV-TEST",
        status: "submitted",
        payload: {
          leaveType: type,
          startDate: "2026-12-20",
          endDate: "2026-12-20",
        },
      }, language);

      const selected =
        result.leaveTypeOptions.filter(item => item.checked);

      assert.equal(selected.length, 1);
      assert.equal(selected[0].value, type);
      assert.equal(
        selected[0].label,
        getRecordedLeaveTypeLabel(type, language)
      );
      assert.equal(
        result.leaveTypeLabel,
        getRecordedLeaveTypeLabel(type, language)
      );
    });
  }
}

test("weekly-rest and overtime remain distinct", () => {
  assert.notEqual(
    getRecordedLeaveTypeLabel("weekly_rest_substitute_use"),
    getRecordedLeaveTypeLabel("overtime_comp_time_use")
  );
});

test("legacy rest remains distinct", () => {
  assert.equal(getRecordedLeaveTypeLabel("rest"), "راحة");
  assert.notEqual(
    getRecordedLeaveTypeLabel("rest"),
    getRecordedLeaveTypeLabel("weekly_rest_substitute_use")
  );
});

test("unknown type remains visible", () => {
  assert.equal(
    getRecordedLeaveTypeLabel("historical-unknown"),
    "نوع غير معروف: historical-unknown"
  );
});

for (const input of [undefined, null, "", " ", 123]) {
  test("missing or invalid label: " + input, () => {
    assert.equal(
      getRecordedLeaveTypeLabel(input),
      "نوع الإجازة غير محدد"
    );
  });
}

test("employee submission options remain unchanged", () => {
  assert.deepEqual(
    Array.from(document.LEAVE_TYPE_OPTIONS, item => item.value),
    ["annual", "emergency", "unpaid", "sick"]
  );
});

test("unknown historical document keeps original type", () => {
  const result = document.buildLeaveRequestDocumentData({
    status: "submitted",
    payload: { leaveType: "historical-custom-type" },
  });

  const selected =
    result.leaveTypeOptions.filter(item => item.checked);

  assert.equal(selected.length, 1);
  assert.equal(selected[0].value, "historical-custom-type");
  assert.equal(
    selected[0].label,
    "نوع غير معروف: historical-custom-type"
  );
});

test("missing historical type selects no option", () => {
  const result = document.buildLeaveRequestDocumentData({
    status: "submitted",
    payload: {},
  });

  assert.equal(
    result.leaveTypeOptions.filter(item => item.checked).length,
    0
  );

  assert.equal(result.leaveTypeLabel, "نوع الإجازة غير محدد");
});

test("historical snake-case type is readable", () => {
  const result = document.buildLeaveRequestDocumentData({
    status: "submitted",
    payload: {
      leave_type: "weekly_rest_substitute_use"
    },
  });

  assert.equal(
    result.leaveTypeOptions.find(item => item.checked).value,
    "weekly_rest_substitute_use"
  );
});

test("weekly-rest Arabic display label remains exact", () => {
  assert.equal(
    getRecordedLeaveTypeLabel("weekly_rest_substitute_use"),
    "\u0631\u0627\u062d\u0629 \u0623\u0633\u0628\u0648\u0639\u064a\u0629 \u062a\u0639\u0648\u064a\u0636\u064a\u0629"
  );
});
