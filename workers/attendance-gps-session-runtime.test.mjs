import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

function deferred() {
  let resolve;
  let reject;

  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

function harness() {
  const source = fs.readFileSync(
    "src/services/attendanceWorkerService.ts",
    "utf8"
  );

  const ast = ts.createSourceFile(
    "attendanceWorkerService.ts",
    source,
    ts.ScriptTarget.Latest,
    true
  );

  const names = [
    "assertAttendanceRequestSession",
    "submitAttendanceToWorker"
  ];

  const functions = names.map(name => {
    const declaration = ast.statements.find(
      node => ts.isFunctionDeclaration(node) &&
        node.name?.text === name
    );

    assert.ok(declaration, `Missing function: ${name}`);

    return declaration.getText(ast);
  }).join("\n");

  const compiled = ts.transpileModule(functions, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022
    }
  }).outputText;

  const auth = {
    currentUser: {
      uid: "synthetic-a",
      isAnonymous: false
    }
  };

  const state = {
    generation: 1,
    gpsCalls: 0,
    requests: [],
    endpointValid: true,
    gps: deferred()
  };

  const exports = {};

  const location = {
    lat: 24.5,
    lng: 39.5,
    accuracy: 15
  };

  vm.runInNewContext(compiled, {
    exports,
    auth,
    Date,

    getAuthSessionGeneration: () => state.generation,

    getAttendanceWorkerBaseUrl() {
      if (!state.endpointValid) {
        throw new Error("attendance_worker_url_missing");
      }

      return "https://attendance.example.test";
    },

    getBrowserPosition() {
      state.gpsCalls++;
      return state.gps.promise;
    },

    createRequestId: () => "synthetic-request",

    normalizeLocation: value => value,

    cleanText: value => String(value ?? "").trim(),

    getDeviceInfo: () => ({}),

    requestAttendanceWorker(pathname, init) {
      state.requests.push({
        uid: auth.currentUser?.uid,
        pathname,
        body: JSON.parse(init.body)
      });

      return Promise.resolve({
        ok: true,
        result: "allowed"
      });
    }
  });

  const submit = (overrides = {}) =>
    exports.submitAttendanceToWorker({
      employeeUid: "synthetic-a",
      employeeId: "employee-a",
      type: "check_in",
      ...overrides
    });

  return {
    auth,
    state,
    location,
    submit
  };
}

const sessionError = /attendance_auth_session_changed/;

test("stable session can submit attendance after GPS", async () => {
  const h = harness();
  const pending = h.submit();

  h.state.gps.resolve(h.location);

  const result = await pending;

  assert.equal(result.ok, true);
  assert.equal(h.state.requests.length, 1);
  assert.equal(h.state.requests[0].uid, "synthetic-a");
  assert.equal(h.state.gpsCalls, 1);
});

test("missing session does not request GPS or attendance", async () => {
  const h = harness();

  h.auth.currentUser = null;

  await assert.rejects(h.submit(), sessionError);

  assert.equal(h.state.gpsCalls, 0);
  assert.equal(h.state.requests.length, 0);
});

test("anonymous session cannot start attendance", async () => {
  const h = harness();

  h.auth.currentUser.isAnonymous = true;

  await assert.rejects(h.submit(), sessionError);

  assert.equal(h.state.gpsCalls, 0);
  assert.equal(h.state.requests.length, 0);
});

test("logout during GPS prevents attendance submission", async () => {
  const h = harness();
  const pending = h.submit();

  h.auth.currentUser = null;
  h.state.generation++;

  h.state.gps.resolve(h.location);

  await assert.rejects(pending, sessionError);

  assert.equal(h.state.requests.length, 0);
});

test("account switch during GPS cannot submit under another account", async () => {
  const h = harness();
  const pending = h.submit();

  h.auth.currentUser = {
    uid: "synthetic-b",
    isAnonymous: false
  };

  h.state.generation++;

  h.state.gps.resolve(h.location);

  await assert.rejects(pending, sessionError);

  assert.equal(h.state.requests.length, 0);
});

test("same UID replacement session rejects old GPS operation", async () => {
  const h = harness();
  const pending = h.submit();

  h.auth.currentUser = {
    uid: "synthetic-a",
    isAnonymous: false
  };

  h.state.generation++;

  h.state.gps.resolve(h.location);

  await assert.rejects(pending, sessionError);

  assert.equal(h.state.requests.length, 0);
});

test("A to B to A transition invalidates GPS operation", async () => {
  const h = harness();
  const original = h.auth.currentUser;
  const pending = h.submit();

  h.auth.currentUser = {
    uid: "synthetic-b",
    isAnonymous: false
  };

  h.state.generation++;

  h.auth.currentUser = original;
  h.state.generation++;

  h.state.gps.resolve(h.location);

  await assert.rejects(pending, sessionError);

  assert.equal(h.state.requests.length, 0);
});

test("generation change alone invalidates GPS operation", async () => {
  const h = harness();
  const pending = h.submit();

  h.state.generation++;

  h.state.gps.resolve(h.location);

  await assert.rejects(pending, sessionError);

  assert.equal(h.state.requests.length, 0);
});

test("GPS failure never sends attendance mutation", async () => {
  const h = harness();
  const pending = h.submit();

  h.state.gps.reject(new Error("synthetic_gps_failure"));

  await assert.rejects(pending, /synthetic_gps_failure/);

  assert.equal(h.state.requests.length, 0);
});

test("missing endpoint fails before collecting GPS", async () => {
  const h = harness();

  h.state.endpointValid = false;

  await assert.rejects(
    h.submit(),
    /attendance_worker_url_missing/
  );

  assert.equal(h.state.gpsCalls, 0);
  assert.equal(h.state.requests.length, 0);
});

test("provided location retains canonical attendance request", async () => {
  const h = harness();

  const result = await h.submit({
    location: h.location
  });

  assert.equal(result.ok, true);
  assert.equal(h.state.gpsCalls, 0);
  assert.equal(h.state.requests.length, 1);
  assert.equal(h.state.requests[0].pathname, "/attendance/record");
  assert.equal(h.state.requests[0].body.employeeId, "employee-a");
  assert.equal(h.state.requests[0].body.type, "check_in");
});

test("checkout retains its original attendance operation", async () => {
  const h = harness();

  await h.submit({
    location: h.location,
    type: "check_out"
  });

  assert.equal(h.state.requests.length, 1);
  assert.equal(h.state.requests[0].body.type, "check_out");
});