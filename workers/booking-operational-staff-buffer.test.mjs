import test from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveOperationalStaffBookingRange,
} from './core/repositories/booking-item-operational-staff.js';

test('ARC-113: reassignment includes the complete service buffer', () => {
  assert.deepEqual(
    resolveOperationalStaffBookingRange(
      { start_time: '21:30', end_time: '22:00' },
      { buffer_min: 15 }
    ),
    {
      startTime: '21:30',
      endTime: '22:00',
      occupiedEnd: '22:15',
      bufferMin: 15,
    }
  );
});

test('ARC-113: zero buffer preserves the original service interval', () => {
  const range = resolveOperationalStaffBookingRange(
    { start_time: '15:00', end_time: '16:00' },
    { buffer_min: 0 }
  );

  assert.equal(range.occupiedEnd, '16:00');
});

test('ARC-113: reassignment rejects buffer crossing midnight', () => {
  assert.throws(
    () => resolveOperationalStaffBookingRange(
      { start_time: '23:00', end_time: '23:50' },
      { buffer_min: 15 }
    ),
    /service_schedule_requires_review/
  );
});

test('ARC-113: invalid historical buffers fail closed', () => {
  for (const buffer of [-1, 241, 2.5, 'invalid']) {
    assert.throws(
      () => resolveOperationalStaffBookingRange(
        { start_time: '15:00', end_time: '16:00' },
        { buffer_min: buffer }
      ),
      /service_schedule_requires_review/
    );
  }
});

test('ARC-113: reassignment rejects invalid service intervals', () => {
  assert.throws(
    () => resolveOperationalStaffBookingRange(
      { start_time: '16:00', end_time: '15:00' },
      { buffer_min: 15 }
    ),
    /service_schedule_requires_review/
  );
});
