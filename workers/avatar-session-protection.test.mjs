import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

function handler(file, name) {
  const source = fs.readFileSync(file, "utf8");

  const ast = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );

  const matches = [];

  function visit(node) {
    if (
      ts.isFunctionDeclaration(node) &&
      node.name?.text === name &&
      node.body
    ) {
      matches.push(node);
    }

    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      node.initializer &&
      (
        ts.isArrowFunction(node.initializer) ||
        ts.isFunctionExpression(node.initializer)
      )
    ) {
      matches.push(node.initializer);
    }

    ts.forEachChild(node, visit);
  }

  visit(ast);

  assert.equal(matches.length, 1);
  assert.equal(ast.parseDiagnostics.length, 0);

  return matches[0].getText(ast);
}

const client = handler(
  "src/pages/Profile.tsx",
  "handleAvatarChange"
);

const employee = handler(
  "src/pages/hr/EmployeeProfile.tsx",
  "handleAvatarPick"
);

test("client avatar captures initiating Firebase identity", () => {
  assert.match(
    client,
    /captureAuthSession\(effectiveUid\)/
  );
});

test("client avatar verifies session after upload", () => {
  assert.match(
    client,
    /await uploadFileToR2[\s\S]*?;\s*avatarSession\.assertCurrent\(\);/
  );
});

test("client profile update requires original session", () => {
  assert.match(
    client,
    /avatarSession\.assertCurrent\(\);\s*const\s+\w+\s*=\s*await\s+ClientPortalService\.patchProfile/
  );
});

test("client session is checked before applying profile response", () => {
  assert.match(
    client,
    /await ClientPortalService\.patchProfile[\s\S]*?;\s*avatarSession\.assertCurrent\(\);/
  );
});

test("employee avatar captures initiating employee session", () => {
  assert.match(
    employee,
    /captureAuthSession\(session\.uid\)/
  );
});

test("employee avatar verifies session after upload", () => {
  assert.match(
    employee,
    /await uploadFileToR2[\s\S]*?;\s*avatarSession\.assertCurrent\(\);/
  );
});

test("employee profile update requires original session", () => {
  assert.match(
    employee,
    /avatarSession\.assertCurrent\(\);\s*const\s+\w+\s*=\s*await\s+CoreHrService\.saveMyEmployeeProfile/
  );
});

test("employee session is checked before applying saved profile", () => {
  assert.match(
    employee,
    /await CoreHrService\.saveMyEmployeeProfile[\s\S]*?;\s*avatarSession\.assertCurrent\(\);/
  );
});