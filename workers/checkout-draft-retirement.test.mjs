import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const checkout = fs.readFileSync(
  "src/pages/Checkout.tsx",
  "utf8"
);

const booking = fs.readFileSync(
  "src/pages/Booking.tsx",
  "utf8"
);

test("checkout remains syntactically valid", () => {
  const ast = ts.createSourceFile(
    "Checkout.tsx",
    checkout,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );

  assert.equal(ast.parseDiagnostics.length, 0);
});

test("checkout cannot restore unowned legacy draft", () => {
  assert.doesNotMatch(
    checkout,
    /localStorage\.getItem\("bookingDraft"\)/
  );
});

test("checkout cannot derive payment fields from legacy draft", () => {
  assert.doesNotMatch(
    checkout,
    /\bparsedDraft\b/
  );
});

test("checkout removes obsolete draft", () => {
  assert.match(
    checkout,
    /localStorage\.removeItem\("bookingDraft"\)/
  );
});

test("checkout retains current booking read path", () => {
  assert.match(
    checkout,
    /localStorage\.getItem\(BOOKING_KEY\)/
  );
});

test("checkout fails to empty state without booking", () => {
  assert.match(
    checkout,
    /setBooking\(null\)/
  );
});

test("booking and checkout have no legacy draft readers", () => {
  for (const source of [booking, checkout]) {
    assert.doesNotMatch(
      source,
      /localStorage\.getItem\("bookingDraft"\)/
    );
  }
});