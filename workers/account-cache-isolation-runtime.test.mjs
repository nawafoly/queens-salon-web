import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

function deferred() {
  let resolve;

  const promise = new Promise(r => {
    resolve = r;
  });

  return { promise, resolve };
}

function harness(file, exportName) {
  const exports = {};
  const calls = [];

  const auth = {
    currentUser: { uid: "account-a" },
  };

  const state = {
    generation: 1,
    request: async () => ({
      profile: {
        id: auth.currentUser?.uid || "guest",
        name: auth.currentUser?.uid || "guest",
      },
      value: auth.currentUser?.uid || "guest",
    }),
  };

  const firebase = {
    auth,
    getAuthSessionGeneration: () => state.generation,
  };

  function captureAuthSession() {
    const user = auth.currentUser;
    const generation = state.generation;

    if (!user) {
      throw new Error("auth_session_required");
    }

    const isCurrent = () =>
      auth.currentUser === user &&
      state.generation === generation;

    return {
      user,
      uid: user.uid,
      generation,
      isCurrent,

      assertCurrent() {
        if (!isCurrent()) {
          throw new Error("auth_session_changed");
        }
      },
    };
  }

  const source = fs.readFileSync(file, "utf8");

  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;

  vm.runInNewContext(compiled, {
    exports,

    require(name) {
      if (name === "./firebase") {
        return firebase;
      }

      if (name === "./authSessionGuard") {
        return { captureAuthSession };
      }

      if (name === "./coreApiClient") {
        return {
          coreApiRequest(url, options) {
            calls.push({
              url,
              uid: auth.currentUser?.uid,
              options,
            });

            return state.request(url, options);
          },
        };
      }

      throw new Error(`Unexpected dependency: ${name}`);
    },
  });

  function switchAccount(uid) {
    auth.currentUser = uid ? { uid } : null;
    state.generation++;
  }

  return {
    api: exports[exportName],
    auth,
    state,
    calls,
    switchAccount,
  };
}

function portal() {
  return harness(
    "src/services/ClientPortalService.ts",
    "ClientPortalService"
  );
}

function settings() {
  return harness(
    "src/services/CoreSettingsService.ts",
    "CoreSettingsService"
  );
}

test("portal cache is reused within the same session", async () => {
  const h = portal();

  await h.api.snapshot();
  await h.api.snapshot();

  assert.equal(h.calls.length, 1);
});

test("portal account B cannot receive account A snapshot", async () => {
  const h = portal();

  await h.api.snapshot();
  h.switchAccount("account-b");

  const result = await h.api.snapshot();

  assert.equal(result.profile.id, "account-b");
  assert.equal(h.calls.length, 2);
});

test("portal logout cannot expose cached account data", async () => {
  const h = portal();

  await h.api.snapshot();
  h.switchAccount(null);

  await assert.rejects(
    h.api.snapshot(),
    /auth_session_required/
  );
});

test("same UID replacement session receives fresh portal data", async () => {
  const h = portal();

  await h.api.snapshot();
  h.switchAccount("account-a");
  await h.api.snapshot();

  assert.equal(h.calls.length, 2);
});

test("portal stale response cannot populate another session", async () => {
  const h = portal();

  const pending = deferred();

  h.state.request = () => pending.promise;

  const old = h.api.snapshot();
  const rejected = assert.rejects(old, /auth_session_changed/);

  h.switchAccount("account-b");

  h.state.request = async () => ({
    profile: { id: "account-b" },
  });

  await h.api.snapshot();

  pending.resolve({
    profile: { id: "account-a" },
  });

  await rejected;

  const current = await h.api.snapshot();

  assert.equal(current.profile.id, "account-b");
});

test("portal invalidation prevents old response recaching", async () => {
  const h = portal();

  const pending = deferred();

  h.state.request = () => pending.promise;

  const old = h.api.snapshot();

  h.api.invalidateSnapshot();

  pending.resolve({
    profile: { id: "old-profile" },
  });

  await old;

  h.state.request = async () => ({
    profile: { id: "fresh-profile" },
  });

  const fresh = await h.api.snapshot();

  assert.equal(fresh.profile.id, "fresh-profile");
  assert.equal(h.calls.length, 2);
});

test("profile mutation response cannot cross sessions", async () => {
  const h = portal();

  const pending = deferred();

  h.state.request = () => pending.promise;

  const operation = h.api.patchProfile({
    name: "changed",
  });

  const rejected = assert.rejects(
    operation,
    /auth_session_changed/
  );

  h.switchAccount("account-b");

  pending.resolve({
    id: "account-a",
    name: "changed",
  });

  await rejected;
});

test("settings cache is reused only in the current session", async () => {
  const h = settings();

  await h.api.get("booking");
  await h.api.get("booking");

  assert.equal(h.calls.length, 1);
});

test("settings account B cannot inherit account A cache", async () => {
  const h = settings();

  await h.api.get("private-setting");

  h.switchAccount("account-b");

  const result = await h.api.get("private-setting");

  assert.equal(result.value, "account-b");
  assert.equal(h.calls.length, 2);
});

test("settings guests cannot inherit authenticated cache", async () => {
  const h = settings();

  await h.api.get("private-setting");

  h.switchAccount(null);

  const result = await h.api.get("private-setting");

  assert.equal(result.value, "guest");
  assert.equal(h.calls.length, 2);
});

test("settings stale response cannot populate new session", async () => {
  const h = settings();

  const pending = deferred();

  h.state.request = () => pending.promise;

  const old = h.api.get("booking");

  const rejected = assert.rejects(
    old,
    /settings_session_changed/
  );

  h.switchAccount("account-b");

  h.state.request = async () => ({
    value: "account-b",
  });

  await h.api.get("booking");

  pending.resolve({ value: "account-a" });

  await rejected;

  const current = await h.api.get("booking");

  assert.equal(current.value, "account-b");
});

test("settings invalidation prevents stale response recaching", async () => {
  const h = settings();

  const pending = deferred();

  h.state.request = () => pending.promise;

  const old = h.api.get("booking");

  h.api.invalidate("booking");

  pending.resolve({ value: "old" });

  await old;

  h.state.request = async () => ({
    value: "fresh",
  });

  const result = await h.api.get("booking");

  assert.equal(result.value, "fresh");
  assert.equal(h.calls.length, 2);
});

test("settings write response cannot cross sessions", async () => {
  const h = settings();

  const pending = deferred();

  h.state.request = () => pending.promise;

  const operation = h.api.save("booking", {
    synthetic: true,
  });

  const rejected = assert.rejects(
    operation,
    /settings_session_changed/
  );

  h.switchAccount("account-b");

  pending.resolve({ value: "account-a" });

  await rejected;
});

test("older settings read cannot overwrite confirmed write cache", async () => {
  const h = settings();

  const pending = deferred();

  h.state.request = () => pending.promise;

  const old = h.api.get("booking");

  h.state.request = async () => ({
    value: "updated",
  });

  await h.api.save("booking", "updated");

  pending.resolve({ value: "old" });

  await old;

  const current = await h.api.get("booking");

  assert.equal(current.value, "updated");
});