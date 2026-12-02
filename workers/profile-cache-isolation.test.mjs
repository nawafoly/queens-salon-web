import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source = fs.readFileSync(
  "src/pages/Profile.tsx",
  "utf8"
);

const ast = ts.createSourceFile(
  "Profile.tsx",
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);

assert.equal(ast.parseDiagnostics.length, 0);

const readers = ast.statements.filter(
  node =>
    ts.isFunctionDeclaration(node) &&
    node.name?.text === "readOwnedClientProfile"
);

assert.equal(readers.length, 1);

function harness(uid, cache, anonymous = false) {
  const auth = {
    currentUser: uid
      ? { uid, isAnonymous: anonymous }
      : null,
  };

  const localStorage = {
    getItem() {
      return cache;
    },
  };

  const compiled = ts.transpileModule(
    readers[0].getText(ast),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
      },
    }
  ).outputText;

  const context = {
    auth,
    localStorage,
  };

  vm.runInNewContext(compiled, context);

  return {
    read: context.readOwnedClientProfile,
  };
}

test("owned cache can be read by its current account", () => {
  const h = harness(
    "client-a",
    JSON.stringify({
      uid: "client-a",
      name: "Synthetic client A",
    })
  );

  assert.equal(
    h.read("client-a").name,
    "Synthetic client A"
  );
});

test("different client cache is rejected", () => {
  const h = harness(
    "client-b",
    JSON.stringify({
      uid: "client-a",
      phone: "synthetic-phone",
    })
  );

  assert.equal(
    Object.keys(h.read("client-b")).length,
    0
  );
});

test("caller cannot request a different Firebase UID", () => {
  const h = harness(
    "client-b",
    JSON.stringify({ uid: "client-a" })
  );

  assert.equal(
    Object.keys(h.read("client-a")).length,
    0
  );
});

test("logged-out account cannot read profile cache", () => {
  const h = harness(
    null,
    JSON.stringify({ uid: "client-a" })
  );

  assert.equal(
    Object.keys(h.read("client-a")).length,
    0
  );
});

test("anonymous session cannot read profile cache", () => {
  const h = harness(
    "client-a",
    JSON.stringify({ uid: "client-a" }),
    true
  );

  assert.equal(
    Object.keys(h.read("client-a")).length,
    0
  );
});

test("legacy cache without UID is rejected", () => {
  const h = harness(
    "client-a",
    JSON.stringify({ name: "Legacy" })
  );

  assert.equal(
    Object.keys(h.read("client-a")).length,
    0
  );
});

test("malformed browser cache is rejected safely", () => {
  const h = harness("client-a", "{invalid");

  assert.equal(
    Object.keys(h.read("client-a")).length,
    0
  );
});

test("array cache is rejected", () => {
  const h = harness("client-a", "[]");

  assert.equal(
    Object.keys(h.read("client-a")).length,
    0
  );
});

test("profile cannot display unscoped fallback avatar", () => {
  assert.doesNotMatch(
    source,
    /fallbackAvatar/
  );

  assert.doesNotMatch(
    source,
    /avatar:\s*stableAvatar\s*\|\|\s*prev\.avatar/
  );
});

test("profile portal response is fenced by original session", () => {
  assert.match(
    source,
    /const snapshot = await ClientPortalService\.snapshot\(\);\s*if \(!alive \|\| !portalSession\.isCurrent\(\)\) return;/
  );
});

test("profile edit response is fenced before updating UI", () => {
  assert.match(
    source,
    /const editSession = captureAuthSession\(firebaseUid\)/
  );

  assert.match(
    source,
    /editSession\.assertCurrent\(\);\s*const next/
  );
});

test("avatar cache merge requires verified owner", () => {
  assert.match(
    source,
    /const cached = readOwnedClientProfile\(effectiveUid\)/
  );
});