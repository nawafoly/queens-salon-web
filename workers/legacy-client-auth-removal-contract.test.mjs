import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = file => fs.readFileSync(file, "utf8");

const login = read("src/pages/Login.tsx");
const app = read("src/App.tsx");
const profile = read("src/pages/Profile.tsx");
const session = read("src/services/localAuthSession.ts");

test("client login cannot authenticate a local password record", () => {
  assert.doesNotMatch(login, /storeClientSessionLegacy/);
  assert.doesNotMatch(login, /item\.password\s*===\s*password/);
  assert.doesNotMatch(login, /client-token-/);
  assert.match(login, /await loginWithEmail\(identifier, password\)/);
  assert.match(login, /await verifyClientAccount\(user\)/);
});

test("client registration retains Firebase and Core verification", () => {
  assert.match(login, /await registerClientWithEmail\(/);
  assert.match(login, /await verifyClientAccount\(user\)/);
});

test("stored session only recognizes Firebase cache marker", () => {
  assert.match(session, /return authToken === "firebase";/);
  assert.doesNotMatch(session, /client-token-/);
  assert.doesNotMatch(session, /isLegacyClientSession/);
});

test("client routes require initialized live Firebase authentication", () => {
  const route = app.slice(
    app.indexOf("const renderClientRoute"),
    app.indexOf("const renderPendingRoute")
  );

  assert.match(route, /if \(!authReady \|\| !firebaseAuthReady\)/);
  assert.match(route, /if \(!authUser\) return <Navigate to="\/login"/);
  assert.match(route, /isClientRole\(role\) && userActive/);
  assert.doesNotMatch(route, /legacyClientSession|hasProfileShellCache/);
});

test("application does not fabricate a Firebase user from storage", () => {
  assert.match(app, /const effectiveSessionUser = authUser;/);
  assert.doesNotMatch(app, /isLegacyClientSession/);
});

test("client profile does not read local currentUser identity", () => {
  assert.doesNotMatch(profile, /localStorage\.getItem\("currentUser"\)/);
  assert.doesNotMatch(profile, /localStorage\.getItem\("authToken"\)/);
  assert.match(profile, /if \(!authChecked \|\| !firebaseUser\)/);
});

test("avatar upload begins with live Firebase UID", () => {
  assert.match(profile, /String\(auth\.currentUser\?\.uid \|\| ""\)\.trim\(\)/);
  assert.match(profile, /effectiveUid !== firebaseUid/);
  assert.match(profile, /auth\.currentUser !== firebaseUser/);
  assert.doesNotMatch(profile, /firebaseUid \|\| firebaseUser\?\.uid \|\| cachedProfile\?\.uid/);
});

test("canonical client profile operations remain available", () => {
  assert.match(profile, /ClientPortalService\.snapshot\(\)/);
  assert.match(profile, /ClientPortalService\.patchProfile\(/);
  assert.match(profile, /ClientPortalService\.updatePreferences\(/);
});

test("live account authorization remains mandatory in App", () => {
  assert.match(app, /await CoreAccountService\.me\(\)/);
  assert.match(app, /if \(!authUser\) return <Navigate to="\/hr"/);
  assert.match(app, /setUserRole\("guest"\)/);
});