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

const handlers = [];

function visit(node) {
  if (
    ts.isFunctionDeclaration(node) &&
    node.name?.text === "uploadHairGuide" &&
    node.body
  ) {
    handlers.push(node);
  }

  ts.forEachChild(node, visit);
}

visit(ast);

assert.equal(handlers.length, 1);
assert.equal(ast.parseDiagnostics.length, 0);

const handler = handlers[0].getText(ast);

test("booking guide does not use legacy R2 uploader", () => {
  assert.doesNotMatch(source, /\buploadFileToR2\b/);
});

test("booking guide uses authenticated Core media purpose", () => {
  assert.match(
    handler,
    /uploadCoreMedia\(\s*"booking-hair-guide",\s*file,\s*mediaSession/
  );
});

test("booking media captures initiating Firebase identity", () => {
  assert.match(
    handler,
    /captureAuthSession\(currentUser\.uid\)/
  );
});

test("booking guide URL uses confirmed media receipt", () => {
  assert.match(
    handler,
    /getPublicMediaUrl\(mediaReceipt\.fileName\)/
  );
});

test("session is verified after upload before settings mutation", () => {
  assert.match(
    handler,
    /await uploadCoreMedia[\s\S]*?mediaSession\.assertCurrent\(\);[\s\S]*?CoreSettingsService\.save/
  );
});

test("session is verified after reading booking settings", () => {
  assert.match(
    handler,
    /await CoreSettingsService\.get[\s\S]*?;\s*mediaSession\.assertCurrent\(\);/
  );
});

test("session is checked immediately before saving settings", () => {
  assert.match(
    handler,
    /mediaSession\.assertCurrent\(\);\s*await CoreSettingsService\.save/
  );
});

test("session is verified before updating guide UI", () => {
  assert.match(
    handler,
    /await CoreSettingsService\.save[\s\S]*?;\s*mediaSession\.assertCurrent\(\);[\s\S]*?setHairGuideUrl/
  );
});