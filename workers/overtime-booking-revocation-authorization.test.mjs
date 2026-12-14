import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  usesEmployeeRequestDomainIdempotency,
} from './core/idempotency.js';

const source = readFileSync(
  new URL('./core/index.js', import.meta.url),
  'utf8'
);

const start = source.indexOf(
  'case "employee-request:overtime-booking-revocation":'
);

const end = source.indexOf(
  'case "employee-profile:mine":',
  start
);

test('ARC-113: overtime revocation route enforces administrative permissions before data access', () => {
  assert.ok(start >= 0 && end > start);

  const handler = source.slice(start, end);
  const lookup = handler.indexOf('await getEmployeeRequest(');

  assert.ok(lookup > 0);

  for (const permission of [
    'employee_requests.view',
    'employee_requests.manage',
    'employee_requests.execute',
  ]) {
    const position = handler.indexOf(
      `requirePermission(ctx, "${permission}")`
    );

    assert.ok(
      position >= 0 && position < lookup,
      `${permission} must be checked before accessing request data`
    );
  }

  assert.match(
    handler,
    /requestRow\.request_type !== "overtime"/
  );

  assert.match(
    handler,
    /self_booking_revocation_forbidden/
  );

  assert.match(
    handler,
    /revokeOvertimeBookingAuthorization\(\s*db,\s*ctx\.salonId,/
  );

  assert.doesNotMatch(
    handler,
    /transitionEmployeeRequest\(|employee_requests\.own\.cancel/
  );
});

test('ARC-113: revocation replay must pass live route authorization', () => {
  const url =
    'https://example.test/api/core/hr/employee-requests/request-1/overtime-booking-revocation';

  assert.equal(
    usesEmployeeRequestDomainIdempotency(
      new Request(url, { method: 'POST' })
    ),
    true
  );

  assert.equal(
    usesEmployeeRequestDomainIdempotency(
      new Request(url, { method: 'GET' })
    ),
    false
  );

  assert.equal(
    usesEmployeeRequestDomainIdempotency(
      new Request(
        'https://example.test/api/core/hr/employee-requests/request-1/execute',
        { method: 'POST' }
      )
    ),
    false
  );
});