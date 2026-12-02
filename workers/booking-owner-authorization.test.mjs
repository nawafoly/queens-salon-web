import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = fs.readFileSync(
  "src/pages/Booking.tsx",
  "utf8"
);

const ast = ts.createSourceFile(
  "Booking.tsx",
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);

const matches = [];

function visit(node) {
  if (
    ts.isFunctionDeclaration(node) &&
    node.name?.text === "updateOwnerState"
  ) {
    matches.push(node);
  }

  ts.forEachChild(node, visit);
}

visit(ast);

assert.equal(matches.length, 1);

const handler = matches[0].getText(ast);

test("booking no longer trusts stored role for owner access", () => {
  assert.doesNotMatch(source, /\breadLocalRole\b/);
  assert.doesNotMatch(handler, /localStorage/);
});

test("booking owner access is denied while verification is pending", () => {
  assert.match(
    handler,
    /setIsOwner\(false\);[\s\S]*?await CoreAccountService\.me/
  );
});

test("booking rejects unauthenticated and anonymous accounts", () => {
  assert.match(
    handler,
    /if \(!user \|\| user\.isAnonymous\) return;/
  );
});

test("booking owner verification captures initiating session", () => {
  assert.match(
    handler,
    /captureAuthSession\(user\.uid\)/
  );
});

test("booking owner response cannot cross sessions", () => {
  assert.match(
    handler,
    /requestRevision !== revision \|\|\s*!session\.isCurrent\(\)/
  );
});

test("booking verifies account UID", () => {
  assert.match(
    handler,
    /accountUid === session\.uid/
  );
});

test("booking requires an active Core account", () => {
  assert.match(
    handler,
    /account\.user\?\.status === "active"/
  );
});

test("booking administrative guide access is restricted to owner and admin", () => {
  assert.match(
    handler,
    /role === "owner" \|\| role === "admin"/
  );
});