import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

function loadClient() {
  const auth = { currentUser: null };
  const requests = [];
  let generation = 0;
  let fetchHandler;

  const source = readFileSync(
    new URL("../src/services/coreApiClient.ts", import.meta.url),
    "utf8"
  ).replace(/^import .+;\r?$/gm, "");

  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  }).outputText;

  const exports = {};

  vm.runInNewContext(compiled, {
    exports,
    localizedCoreApiMessage: (status, code, fallback) => fallback || code || String(status),
    auth,
    getAuthSessionGeneration: () => generation,
    requireCoreWorkerUrl: () => "http://127.0.0.1:8807",
    pendingResponseReconciliations: () => [],
    confirmedResponseReconciliations: () => [],
    crypto: globalThis.crypto,
    URL,
    AbortController,
    DOMException,
    setTimeout,
    clearTimeout,
    console: { warn() {} },
    fetch: async (url, init) => {
      requests.push({ url, init });
      return fetchHandler(url, init);
    },
  });

  return {
    auth,
    getAuthSessionGeneration: () => generation,
    requests,
    api: exports.coreApiRequest,
    advanceSession: () => { generation += 1; },
    respond(fn) {
      fetchHandler = fn;
    },
  };
}

function user(uid) {
  return {
    uid,
    async getIdToken() {
      return `synthetic-${uid}`;
    },
  };
}

function response(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return payload;
    },
  };
}

test("Core request cannot cross accounts during token retrieval", async () => {
  const f = loadClient();

  f.auth.currentUser = {
    uid: "account-a",
    async getIdToken() {
      f.auth.currentUser = user("account-b");
      return "synthetic-account-a";
    },
  };

  await assert.rejects(
    f.api("/api/test"),
    error => error.code === "core_auth:session_changed"
  );

  assert.equal(f.requests.length, 0);
});

test("Core response cannot restore data after logout", async () => {
  const f = loadClient();

  f.auth.currentUser = user("account-a");

  f.respond(async () => {
    f.auth.currentUser = null;
    return response(200, { ok: true, data: ["protected"] });
  });

  await assert.rejects(
    f.api("/api/test"),
    error => error.code === "core_auth:session_changed"
  );

  assert.equal(f.requests.length, 1);
});

test("401 cannot replay an operation under another account", async () => {
  const f = loadClient();

  f.auth.currentUser = user("account-a");

  f.respond(async () => {
    f.auth.currentUser = user("account-b");
    return response(401, { ok: false });
  });

  await assert.rejects(
    f.api("/api/test", {
      method: "POST",
      body: { amount: 100 },
      operationId: "synthetic-operation",
    }),
    error => error.code === "core_api:write_outcome_unknown" && error.details.operationId === "synthetic-operation"
  );

  assert.equal(f.requests.length, 1);
});

test("401 retry preserves account and operation identifier", async () => {
  const f = loadClient();

  f.auth.currentUser = user("account-a");

  f.respond(async () =>
    f.requests.length === 1
      ? response(401, { ok: false })
      : response(200, { ok: true, data: "completed" })
  );

  assert.equal(
    await f.api("/api/test", {
      method: "POST",
      body: { amount: 100 },
      operationId: "synthetic-operation",
    }),
    "completed"
  );

  assert.equal(f.requests.length, 2);

  for (const request of f.requests) {
    assert.equal(
      request.init.headers.Authorization,
      "Bearer synthetic-account-a"
    );
    assert.equal(
      request.init.headers["Idempotency-Key"],
      "synthetic-operation"
    );
  }
});

test("same UID in a replacement session does not inherit old response", async () => {
  const f = loadClient();

  f.auth.currentUser = user("account-a");

  f.respond(async () => {
    f.auth.currentUser = user("account-a");
    return response(200, { ok: true, data: "old-session" });
  });

  await assert.rejects(
    f.api("/api/test"),
    error => error.code === "core_auth:session_changed"
  );
});

test("independent GET calls do not reuse an unscoped in-flight response", async () => {
  const f = loadClient();

  f.auth.currentUser = user("account-a");

  f.respond(async () =>
    response(200, {
      ok: true,
      data: "response",
    })
  );

  await Promise.all([
    f.api("/api/test"),
    f.api("/api/test"),
  ]);

  assert.equal(f.requests.length, 2);
});

test("a response cannot cross an A to B to A session transition", async () => {
  const f = loadClient();
  const original = user("account-a");
  f.auth.currentUser = original;
  f.respond(async () => {
    f.auth.currentUser = user("account-b");
    f.advanceSession();
    f.auth.currentUser = original;
    f.advanceSession();
    return response(200, { ok: true, data: ["old session"] });
  });
  await assert.rejects(f.api("/api/test"), error => error.code === "core_auth:session_changed");
});
