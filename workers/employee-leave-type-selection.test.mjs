import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(
  new URL("../src/components/hr/LeaveRequestDocument.tsx", import.meta.url),
  "utf8"
);

const model = readFileSync(
  new URL("../src/documents/leave/leaveRequestModel.ts", import.meta.url),
  "utf8"
);

const optionBlock = model.match(
  /export const LEAVE_TYPE_OPTIONS = \[([\s\S]*?)\] as const;/
);

assert.ok(optionBlock, "Canonical leave options missing");

const canonicalOptions = Array.from(
  optionBlock[1].matchAll(/value:\s*"([^"]+)"/g),
  match => ({ value: match[1] })
);

assert.ok(canonicalOptions.length > 0);

const handlerMatch = source.match(
  /const updateLeaveType = \(value: string\) => \{([\s\S]*?)\n  \};/
);

assert.ok(handlerMatch, "Leave type handler missing");

function selectType(value, startDate = "") {
  const updates = [];

  const context = {
    LEAVE_TYPE_OPTIONS: canonicalOptions,

    startDate,

    minimumAnnualLeaveRequestDate: () => "2026-12-06",

    update: (key, nextValue) => {
      updates.push([key, nextValue]);
    },

    value,
  };

  vm.runInNewContext(
    `(function(value) {${handlerMatch[1]}})(value)`,
    context
  );

  return updates;
}

test("editable leave document enables leave type selection", () => {
  assert.match(source, /onSelect=\{updateLeaveType\}/);
  assert.match(
    source,
    /onClick=\{onSelect \? \(\) => onSelect\(item\.value\) : undefined\}/
  );
});

test("historical leave document remains read-only", () => {
  assert.match(
    source,
    /<LeaveTypeRow options=\{data\.leaveTypeOptions\} language=\{language\} \/>/
  );
});

for (const type of canonicalOptions.map(option => option.value).filter(value => value !== "annual")) {
  test(`${type} selection preserves selected dates`, () => {
    assert.deepEqual(
      selectType(type, "2026-12-04"),
      [
        ["leaveType", type],
        ["employeeSignatureDataUrl", ""],
      ]
    );
  });
}

test("annual leave clears dates that violate notice period", () => {
  assert.deepEqual(
    selectType("annual", "2026-12-04"),
    [
      ["leaveType", "annual"],
      ["startDate", ""],
      ["endDate", ""],
      ["employeeSignatureDataUrl", ""],
    ]
  );
});

test("valid future annual dates remain selected", () => {
  assert.deepEqual(
    selectType("annual", "2026-12-10"),
    [
      ["leaveType", "annual"],
      ["employeeSignatureDataUrl", ""],
    ]
  );
});

test("unknown leave type cannot enter the form", () => {
  assert.deepEqual(selectType("invalid_type"), []);
});

test("changing type requires a fresh employee signature", () => {
  assert.ok(
    selectType("emergency").some(
      ([key, value]) =>
        key === "employeeSignatureDataUrl" && value === ""
    )
  );
});
