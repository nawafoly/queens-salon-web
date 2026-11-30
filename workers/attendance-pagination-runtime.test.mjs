import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

function fixture() {
  const source = readFileSync(
    new URL("../src/services/attendanceWorkerService.ts", import.meta.url),
    "utf8"
  );

  const ast = ts.createSourceFile(
    "attendanceWorkerService.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );

  assert.equal(ast.parseDiagnostics.length, 0);

  const names = new Set([
    "cleanText",
    "assertAttendanceRequestSession",
    "fetchCompleteAttendanceRecordsFromWorker",
  ]);

  const declarations = ast.statements
    .filter(node =>
      (
        ts.isFunctionDeclaration(node) &&
        names.has(node.name?.text)
      ) ||
      (
        ts.isVariableStatement(node) &&
        node.declarationList.declarations.some(
          item => item.name.getText(ast).startsWith("ATTENDANCE_COMPLETE_")
        )
      )
    )
    .map(node => node.getText(ast));

  assert.equal(declarations.length, 6);

  const compiled = ts.transpileModule(
    declarations.join("\n"),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
      },
    }
  ).outputText;

  const exports = {};
  const auth = { currentUser: { uid: "synthetic-user" } };
  const calls = [];
  const pages = [];

  vm.runInNewContext(compiled, {
    exports,
    auth,
    getAuthSessionGeneration: () => 0,
    fetchAttendanceRecordsFromWorker: async input => {
      calls.push(input);

      const next = pages.shift();

      if (!next) throw new Error("unexpected_page_request");

      if (next instanceof Error) throw next;

      if (typeof next === "function") return next();

      return next;
    },
  });

  return {
    auth,
    getAuthSessionGeneration: () => 0,
    calls,
    pages,
    load: () => exports.fetchCompleteAttendanceRecordsFromWorker({
      employeeUid: "synthetic-uid",
      employeeDocId: "synthetic-employee",
      fromDate: "2026-11-01",
      toDate: "2026-11-30",
      result: "allowed",
    }),
  };
}

function records(count, offset = 0) {
  return Array.from({ length: count }, (_, index) => ({
    id: `record-${offset + index}`,
    employeeUid: "synthetic-uid",
    employeeDocId: "synthetic-employee",
  }));
}

function page(rows, total, cursor = null) {
  return { records: rows, total, nextCursor: cursor, state: null, snapshot: "synthetic-snapshot", employee: { employeeUid: "synthetic-uid", employeeDocId: "synthetic-employee" } };
}

for (const count of [0, 199, 200]) {
  test(`complete attendance accepts exactly ${count} records`, async () => {
    const f = fixture();
    f.pages.push(page(records(count), count));

    const result = await f.load();

    assert.equal(result.records.length, count);
    assert.equal(result.total, count);
    assert.equal(result.nextCursor, null);
    assert.equal(f.calls.length, 1);
  });
}

test("201 records require two complete pages", async () => {
  const f = fixture();

  f.pages.push(
    page(records(200), 201, "cursor-1"),
    page(records(1, 200), 201)
  );

  const result = await f.load();

  assert.equal(result.records.length, 201);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].cursor, "cursor-1");

  for (const call of f.calls) {
    assert.equal(call.employeeUid, "synthetic-uid");
    assert.equal(call.employeeDocId, "synthetic-employee");
    assert.equal(call.fromDate, "2026-11-01");
    assert.equal(call.toDate, "2026-11-30");
    assert.equal(call.limit, 200);
  }
});

test("multiple pages preserve all unique records", async () => {
  const f = fixture();

  f.pages.push(
    page(records(200), 450, "cursor-1"),
    page(records(200, 200), 450, "cursor-2"),
    page(records(50, 400), 450)
  );

  const result = await f.load();

  assert.equal(result.records.length, 450);
  assert.equal(new Set(result.records.map(row => row.id)).size, 450);
});

test("duplicate records are rejected", async () => {
  const f = fixture();

  f.pages.push(
    page(records(1), 2, "cursor-1"),
    page(records(1), 2)
  );

  await assert.rejects(
    f.load(),
    /attendance_records_duplicate_across_pages/
  );
});

test("repeated cursor is rejected", async () => {
  const f = fixture();

  f.pages.push(
    page(records(1), 3, "cursor-1"),
    page(records(1, 1), 3, "cursor-1")
  );

  await assert.rejects(
    f.load(),
    /attendance_records_repeated_cursor/
  );
});

test("partial results cannot be reported as complete", async () => {
  const f = fixture();

  f.pages.push(page(records(2), 3));

  await assert.rejects(
    f.load(),
    /attendance_records_incomplete_result/
  );
});

test("failed intermediate page rejects the entire read", async () => {
  const f = fixture();

  f.pages.push(
    page(records(1), 2, "cursor-1"),
    new Error("synthetic_page_failure")
  );

  await assert.rejects(f.load(), /synthetic_page_failure/);
});

test("changed total rejects inconsistent pages", async () => {
  const f = fixture();

  f.pages.push(
    page(records(1), 2, "cursor-1"),
    page(records(1, 1), 3)
  );

  await assert.rejects(
    f.load(),
    /attendance_records_total_changed_during_pagination/
  );
});

for (const total of [undefined, null, "2", -1, 1.5, NaN]) {
  test(`invalid total ${String(total)} is rejected`, async () => {
    const f = fixture();

    f.pages.push(page([], total));

    await assert.rejects(
      f.load(),
      /attendance_records_invalid_total/
    );
  });
}

test("bounded record limit cannot be exceeded", async () => {
  const f = fixture();

  f.pages.push(page([], 100001));

  await assert.rejects(
    f.load(),
    /attendance_records_bounded_limit_exceeded/
  );
});

test("unexpected cursor after complete result is rejected", async () => {
  const f = fixture();

  f.pages.push(page(records(1), 1, "unexpected-cursor"));

  await assert.rejects(
    f.load(),
    /attendance_records_unexpected_cursor/
  );
});

test("empty page cannot advance a cursor", async () => {
  const f = fixture();

  f.pages.push(page([], 1, "cursor-1"));

  await assert.rejects(
    f.load(),
    /attendance_records_empty_page_with_cursor/
  );
});

test("malformed record is rejected", async () => {
  const f = fixture();

  f.pages.push(page([{ id: 123 }], 1));

  await assert.rejects(
    f.load(),
    /attendance_records_invalid_record/
  );
});

test("logout during pagination prevents partial data return", async () => {
  const f = fixture();

  f.pages.push(
    page(records(1), 2, "cursor-1"),
    () => {
      f.auth.currentUser = null;
      return page(records(1, 1), 2);
    }
  );

  await assert.rejects(
    f.load(),
    /attendance_auth_session_changed/
  );
});

test("account switching cannot combine attendance pages", async () => {
  const f = fixture();

  f.pages.push(
    page(records(1), 2, "cursor-1"),
    () => {
      f.auth.currentUser = { uid: "other-account" };
      return page(records(1, 1), 2);
    }
  );

  await assert.rejects(
    f.load(),
    /attendance_auth_session_changed/
  );
});
