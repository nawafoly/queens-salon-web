import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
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

function createHarness() {
  const state = {
    generation: 1,
    calls: 0,
    request: deferred(),
  };

  const auth = {
    currentUser: {
      uid: "synthetic-user-a",
      isAnonymous: false,
    },
  };

  class CoreApiError extends Error {
    constructor(status, code, message) {
      super(message);
      this.status = status;
      this.code = code;
    }
  }

  const dependencies = {
    "./firebase": {
      auth,
      getAuthSessionGeneration: () => state.generation,
    },
    "./CoreAccountService": {
      CoreAccountService: {
        me() {
          state.calls++;
          return state.request.promise;
        },
      },
    },
    "./coreApiClient": {
      CoreApiError,
    },
    "../helpers/permissions": {
      PERMISSION_SCHEMA_VERSION: 1,
    },
  };

  const source = fs.readFileSync(
    path.resolve("src/services/authAccess.ts"),
    "utf8"
  );

  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;

  const exports = {};

  vm.runInNewContext(compiled, {
    exports,
    require(name) {
      if (!(name in dependencies)) {
        throw new Error("Unexpected import: " + name);
      }

      return dependencies[name];
    },
  }, {
    filename: "authAccess.runtime.js",
    timeout: 5000,
  });

  function account(uid = "synthetic-user-a") {
    return {
      user: {
        uid,
        firebaseUid: uid,
        role: "admin",
        active: true,
        email: "synthetic@example.test",
        displayName: "Synthetic User",
        phone: "",
      },
      permissions: {
        dashboard: true,
      },
      employeeLink: null,
    };
  }

  return {
    auth,
    state,
    account,
    CoreApiError,
    read: exports.readVerifiedUserAccess,
  };
}

function isSessionError(error) {
  return error?.status === 401 &&
    error?.code === "core_auth:session_changed";
}

test("current authenticated session accepts verified account", async () => {
  const h = createHarness();

  const pending = h.read("synthetic-user-a");

  h.state.request.resolve(h.account());

  const result = await pending;

  assert.equal(result.exists, true);
  assert.equal(result.active, true);
  assert.equal(result.role, "admin");
  assert.equal(result.uid, "synthetic-user-a");
  assert.equal(h.state.calls, 1);
});

test("missing Firebase session never requests authorization", async () => {
  const h = createHarness();

  h.auth.currentUser = null;

  await assert.rejects(
    h.read("synthetic-user-a"),
    isSessionError
  );

  assert.equal(h.state.calls, 0);
});

test("anonymous Firebase session cannot obtain authorization", async () => {
  const h = createHarness();

  h.auth.currentUser.isAnonymous = true;

  await assert.rejects(
    h.read("synthetic-user-a"),
    isSessionError
  );

  assert.equal(h.state.calls, 0);
});

test("requested UID must match the current Firebase user", async () => {
  const h = createHarness();

  await assert.rejects(
    h.read("synthetic-user-b"),
    isSessionError
  );

  assert.equal(h.state.calls, 0);
});

test("logout during account request rejects stale privileges", async () => {
  const h = createHarness();

  const pending = h.read("synthetic-user-a");

  h.auth.currentUser = null;
  h.state.generation++;

  h.state.request.resolve(h.account());

  await assert.rejects(pending, isSessionError);
});

test("account switch during request rejects old account privileges", async () => {
  const h = createHarness();

  const pending = h.read("synthetic-user-a");

  h.auth.currentUser = {
    uid: "synthetic-user-b",
    isAnonymous: false,
  };

  h.state.generation++;

  h.state.request.resolve(h.account());

  await assert.rejects(pending, isSessionError);
});

test("replacement session with same UID rejects stale response", async () => {
  const h = createHarness();

  const pending = h.read("synthetic-user-a");

  h.auth.currentUser = {
    uid: "synthetic-user-a",
    isAnonymous: false,
  };

  h.state.generation++;

  h.state.request.resolve(h.account());

  await assert.rejects(pending, isSessionError);
});

test("A to B to A transition invalidates original authorization request", async () => {
  const h = createHarness();

  const original = h.auth.currentUser;

  const pending = h.read("synthetic-user-a");

  h.auth.currentUser = {
    uid: "synthetic-user-b",
    isAnonymous: false,
  };

  h.state.generation++;

  h.auth.currentUser = original;
  h.state.generation++;

  h.state.request.resolve(h.account());

  await assert.rejects(pending, isSessionError);
});

test("generation change invalidates response even with same user object", async () => {
  const h = createHarness();

  const pending = h.read("synthetic-user-a");

  h.state.generation++;

  h.state.request.resolve(h.account());

  await assert.rejects(pending, isSessionError);
});

test("stale error response is not accepted after session change", async () => {
  const h = createHarness();

  const pending = h.read("synthetic-user-a");

  h.auth.currentUser = null;
  h.state.generation++;

  h.state.request.reject(
    new h.CoreApiError(403, "ACCOUNT_PENDING", "Pending")
  );

  await assert.rejects(pending, isSessionError);
});

test("Core account UID mismatch fails closed", async () => {
  const h = createHarness();

  const pending = h.read("synthetic-user-a");

  h.state.request.resolve(h.account("synthetic-user-b"));

  const result = await pending;

  assert.equal(result.exists, false);
  assert.equal(result.active, false);
  assert.equal(result.role, "guest");
  assert.equal(result.profile, null);
});

test("current pending account cannot become active", async () => {
  const h = createHarness();

  const pending = h.read("synthetic-user-a");

  h.state.request.reject(
    new h.CoreApiError(403, "ACCOUNT_PENDING", "Pending")
  );

  const result = await pending;

  assert.equal(result.exists, false);
  assert.equal(result.active, false);
  assert.equal(result.role, "pending");
});

test("Core session-changed error is propagated", async () => {
  const h = createHarness();

  const pending = h.read("synthetic-user-a");

  h.state.request.reject(
    new h.CoreApiError(
      401,
      "core_auth:session_changed",
      "Session changed"
    )
  );

  await assert.rejects(pending, isSessionError);
});

test("empty UID returns inactive guest without requesting Core", async () => {
  const h = createHarness();

  const result = await h.read(" ");

  assert.equal(result.exists, false);
  assert.equal(result.active, false);
  assert.equal(result.role, "guest");
  assert.equal(h.state.calls, 0);
});