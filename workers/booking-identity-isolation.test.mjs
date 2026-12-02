import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const booking = fs.readFileSync(
  "src/pages/Booking.tsx",
  "utf8"
);

const profile = fs.readFileSync(
  "src/services/userProfile.ts",
  "utf8"
);

function findFunction(source, name, kind) {
  const ast = ts.createSourceFile(
    "source",
    source,
    ts.ScriptTarget.Latest,
    true,
    kind
  );

  const matches = [];

  function visit(node) {
    if (
      ts.isFunctionDeclaration(node) &&
      node.name?.text === name
    ) {
      matches.push(node);
    }

    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      node.initializer
    ) {
      matches.push(node.initializer);
    }

    ts.forEachChild(node, visit);
  }

  visit(ast);

  assert.equal(matches.length, 1);

  return matches[0].getText(ast);
}

const cacheReader = findFunction(
  booking,
  "fillFromSignedInCache",
  ts.ScriptKind.TSX
);

const wallet = findFunction(
  booking,
  "loadSessionPackagesFromCore",
  ts.ScriptKind.TSX
);

test("booking no longer reads shared name cache", () => {
  assert.doesNotMatch(
    cacheReader,
    /localStorage\.getItem\("userName"\)/
  );
});

test("booking no longer reads shared phone cache", () => {
  assert.doesNotMatch(
    cacheReader,
    /localStorage\.getItem\("userPhone"\)/
  );
});

test("booking cache must match current session UID", () => {
  assert.match(
    cacheReader,
    /String\(cached\.uid \|\| ""\)\.trim\(\) !== session\.uid/
  );
});

test("booking identity changes clear previous personal data", () => {
  assert.match(
    booking,
    /if \(identityChanged\) \{\s*clearBookingIdentity\(\);/
  );

  const clear = findFunction(
    booking,
    "clearBookingIdentity",
    ts.ScriptKind.TSX
  );

  assert.match(clear, /name: ""/);
  assert.match(clear, /phone: ""/);
  assert.match(clear, /note: ""/);
  assert.match(clear, /items: \[\]/);
});

test("booking profile response checks request ownership", () => {
  assert.match(
    booking,
    /revision !== requestRevision \|\|\s*!session\.isCurrent\(\)/
  );
});

test("booking does not overwrite canonical profile cache", () => {
  assert.doesNotMatch(
    booking,
    /localStorage\.setItem\("user_profile_v1"/
  );
});

test("package wallet captures the initiating user", () => {
  assert.match(
    wallet,
    /captureAuthSession\(currentUser\.uid\)/
  );
});

test("package wallet rejects stale response before state update", () => {
  assert.match(
    wallet,
    /await PackageOperationsService\.myWallet\(\);\s*packageSession\.assertCurrent\(\);/
  );

  assert.match(
    wallet,
    /packageSession\.assertCurrent\(\);\s*setSessionPackageOptions\(rows\)/
  );
});

test("stale package failure cannot clear another session wallet", () => {
  assert.match(
    wallet,
    /if \(packageSession && !packageSession\.isCurrent\(\)\) return;/
  );
});

test("profile creation requires the initiating Firebase user", () => {
  assert.match(
    profile,
    /profileSession\.user !== user/
  );
});

test("profile mutation checks session before and after Core write", () => {
  assert.match(
    profile,
    /profileSession\.assertCurrent\(\);\s*await coreApiRequest\("\/api\/core\/client\/me", \{ method: "PATCH", body \}\);\s*profileSession\.assertCurrent\(\);/
  );
});

test("profile cache merge requires matching UID", () => {
  assert.match(
    profile,
    /String\(cached\.uid \|\| ""\)\.trim\(\) === uid/
  );
});