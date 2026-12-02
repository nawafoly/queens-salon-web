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

test("booking source remains syntactically valid", () => {
  assert.equal(ast.parseDiagnostics.length, 0);
});

test("booking cannot restore unowned legacy draft", () => {
  assert.doesNotMatch(
    source,
    /localStorage\.getItem\("bookingDraft"\)/
  );
});

test("booking never restores arbitrary parsed draft fields", () => {
  assert.doesNotMatch(
    source,
    /JSON\.parse\(draft\)/
  );
});

test("booking removes legacy draft during initialization", () => {
  const effects = [];

  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(ast) === "useEffect"
    ) {
      const text = node.getText(ast);

      if (
        text.includes(
          'localStorage.removeItem("bookingDraft")'
        )
      ) {
        effects.push(text);
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(ast);

  assert.ok(
    effects.some(effect =>
      effect.includes("Legacy drafts have no verified account ownership")
    )
  );
});

test("booking preserves confirmed success navigation", () => {
  assert.match(
    source,
    /buildSuccessNavigationPayload/
  );

  assert.match(
    source,
    /localStorage\.setItem\("booking_success_mode", "created"\)/
  );
});

test("booking preserves existing calendar preference", () => {
  assert.match(
    source,
    /localStorage\.getItem\(BOOKING_CALENDAR_PREF_KEY\)/
  );
});

test("booking identity transition still clears cart", () => {
  assert.match(
    source,
    /function clearBookingIdentity\(\)[\s\S]*?items: \[\]/
  );
});