import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const stylesheet = read(
  "src/styles/dashboard-v2/dashboard-v2.css"
);

const floating = read(
  "src/styles/dashboard-v2/floating.css"
);

const modals = read(
  "src/styles/dashboard-v2/modals.css"
);

const dateCss = read(
  "src/styles/dashboard-v2/date-picker.css"
);

function rule(source, selector) {
  const start = source.indexOf(selector + " {");

  assert.notEqual(start, -1, `Missing rule: ${selector}`);

  const end = source.indexOf("}", start);

  return source.slice(start, end + 1);
}

function layer(source, selector) {
  const match = rule(source, selector)
    .match(/z-index\s*:\s*(\d+)/);

  assert.ok(match, `Missing layer: ${selector}`);

  return Number(match[1]);
}

test("dashboard stylesheet includes the canonical floating layer once", () => {
  const imports = stylesheet.match(
    /@import\s+["']\.\/floating\.css["']/g
  ) || [];

  assert.equal(imports.length, 1);
});

test("shared floating layer is above dashboard modal", () => {
  const floatingLayer = layer(
    floating,
    ".dashboard-v2.dsv2-floating-root"
  );

  const modalLayer = layer(
    modals,
    ".dashboard-v2.dsv2-overlay-root"
  );

  assert.ok(floatingLayer > modalLayer);
  assert.ok(floatingLayer <= 2147483647);
});

test("floating root does not intercept outside pointer events", () => {
  assert.match(
    rule(floating, ".dashboard-v2.dsv2-floating-root"),
    /pointer-events\s*:\s*none/
  );
});

test("floating content receives pointer events", () => {
  assert.match(
    rule(floating, ".dashboard-v2.dsv2-floating-root > *"),
    /pointer-events\s*:\s*auto/
  );
});

test("date picker does not override the canonical floating root", () => {
  assert.doesNotMatch(dateCss, /dsv2-floating-root/);
});

for (const component of [
  "DashboardDatePickerV2",
  "DashboardMonthPickerV2",
  "DashboardSelectV2",
]) {
  test(`${component} uses the shared floating portal`, () => {
    const source = read(
      `src/components/dashboard-v2/${component}.tsx`
    );

    assert.match(source, /dsv2-floating-root/);
    assert.match(source, /createPortal\s*\(/);
  });
}

test("date availability remains controlled by explicit bounds", () => {
  const source = read(
    "src/components/dashboard-v2/DashboardDatePickerV2.tsx"
  );

  assert.match(
    source,
    /Boolean\(\(minDate && date < minDate\) \|\| \(maxDate && date > maxDate\)\)/
  );
});
