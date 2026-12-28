import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(
  new URL('./core/repositories/payroll.js', import.meta.url),
  'utf8'
);

const start = source.indexOf(
  'export async function upsertPayrollEntry('
);

assert.ok(start >= 0);

const rest = source.slice(start + 1);

const next = rest.search(
  /\n(?:export\s+)?(?:async\s+)?function\s+[\w$]+\s*\(/
);

const body = next >= 0
  ? source.slice(start, start + next + 1)
  : source.slice(start);

test('R40 payroll preview establishes read-only boundary at entry', () => {
  assert.match(
    body,
    /^export async function upsertPayrollEntry\([^]*?\) \{\s*if \(options\.previewOnly === true\) \{\s*db = createPayrollPreparationReadOnlyDb\(db\);\s*\}/
  );
});

test('R40 ordinary preview uses prepared target calculation', () => {
  assert.match(
    body,
    /if \(options\.previewOnly === true\) \{\s*targetBonus = await prepareTargetBonusToPayrollData\(\s*db,\s*salonId,/
  );
});

test('R40 target preparation is not limited to approval preview', () => {
  assert.doesNotMatch(
    body,
    /options\.previewOnly === true\s*&&\s*options\.prepareTargetBonus === true/
  );
});

test('R40 approval preparation still requires its callback', () => {
  assert.match(
    body,
    /options\.prepareTargetBonus === true\s*&&\s*typeof options\.onPreparedTargetBonus !== 'function'/
  );
});

test('R40 ordinary preview does not require an approval callback', () => {
  assert.match(
    body,
    /if \(typeof options\.onPreparedTargetBonus === 'function'\) \{\s*options\.onPreparedTargetBonus\(targetBonus\);/
  );
});

test('R40 persistent draft retains its existing target mutation path', () => {
  assert.match(
    body,
    /\} else \{\s*targetBonus = await applyTargetBonusToPayrollData\(/
  );
});
