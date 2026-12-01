import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

function harness() {
  let generation = 1;
  let resolveToken;

  const pendingToken = new Promise(resolve => {
    resolveToken = resolve;
  });

  const user = {
    uid: "synthetic-a",
    isAnonymous: false,
    getIdToken: () => pendingToken
  };

  const auth = { currentUser: user };

  const exports = {};

  const source = fs.readFileSync(
    "src/services/authSessionGuard.ts", "utf8"
  );

  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022
    }
  }).outputText;

  vm.runInNewContext(compiled, {
    exports,
    require(name) {
      assert.equal(name, "./firebase");

      return {
        auth,
        getAuthSessionGeneration: () => generation
      };
    }
  });

  return {
    auth,
    user,
    capture: exports.captureAuthSession,
    resolveToken,
    advance: () => generation++
  };
}

test("stable session receives its own token", async () => {
  const h = harness();
  const session = h.capture("synthetic-a");

  const pending = session.getToken();
  h.resolveToken("synthetic-token");

  assert.equal(await pending, "synthetic-token");
  assert.equal(session.isCurrent(), true);
});

test("missing user cannot start protected operation", () => {
  const h = harness();
  h.auth.currentUser = null;

  assert.throws(h.capture, /auth_session_required/);
});

test("anonymous user cannot start protected operation", () => {
  const h = harness();
  h.user.isAnonymous = true;

  assert.throws(h.capture, /auth_session_required/);
});

test("requested UID must match active identity", () => {
  const h = harness();

  assert.throws(
    () => h.capture("synthetic-b"),
    /auth_session_identity_mismatch/
  );
});

test("logout invalidates captured session", () => {
  const h = harness();
  const session = h.capture();

  h.auth.currentUser = null;

  assert.equal(session.isCurrent(), false);
  assert.throws(session.assertCurrent, /auth_session_changed/);
});

test("different user invalidates captured session", () => {
  const h = harness();
  const session = h.capture();

  h.auth.currentUser = { uid: "synthetic-b" };

  assert.throws(session.assertCurrent, /auth_session_changed/);
});

test("same UID replacement invalidates captured session", () => {
  const h = harness();
  const session = h.capture();

  h.auth.currentUser = { ...h.user };

  assert.throws(session.assertCurrent, /auth_session_changed/);
});

test("generation change invalidates original session", () => {
  const h = harness();
  const session = h.capture();

  h.advance();

  assert.throws(session.assertCurrent, /auth_session_changed/);
});

test("token retrieval cannot cross sessions", async () => {
  const h = harness();
  const session = h.capture();

  const pending = session.getToken();

  h.auth.currentUser = null;
  h.advance();

  h.resolveToken("synthetic-token");

  await assert.rejects(pending, /auth_session_changed/);
});

test("empty token is rejected", async () => {
  const h = harness();
  const session = h.capture();

  const pending = session.getToken();

  h.resolveToken("");

  await assert.rejects(pending, /auth_session_token_missing/);
});

test("file upload rejects unconfirmed metadata", () => {
  const source = fs.readFileSync(
    "src/services/CoreFilesService.ts", "utf8"
  );

  assert.match(source, /files_r2:upload_unconfirmed/);
  assert.match(source, /redirect:\s*"error"/);
});

test("file download checks session after reading blob", () => {
  const source = fs.readFileSync(
    "src/services/CoreFilesService.ts", "utf8"
  );

  assert.match(
    source,
    /await response\.blob\(\);\s*session\.assertCurrent\(\)/
  );
});

test("employee file cleanup requires original session", () => {
  for (const name of [
    "employeeFilesCore.ts",
    "employeeProfilePhotoCore.ts"
  ]) {
    const source = fs.readFileSync(
      `src/services/${name}`, "utf8"
    );

    assert.match(source, /captureAuthSession\(\)/);

    assert.match(
      source,
      /if \(session\.isCurrent\(\)\)\s*\{/
    );
  }
});