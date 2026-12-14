import test from 'node:test';
import assert from 'node:assert/strict';

import {
  selectCanonicalStaffRows,
} from '../src/helpers/canonicalStaffRows.ts';

import {
  normalizeId,
} from './core/d1.js';

import {
  staffIsActive,
  staffIsPubliclyBookable,
  listStaff,
  getStaff,
  listStaffByIds,
} from './core/repositories/staff.js';

const id = 'employee-\u0633\u0627\u0631\u0629';
const aliasId = encodeURIComponent(id);

test('ARC-110: canonical false and empty fields win regardless of input order', () => {
  const canonical = {
    id,
    active: false,
    showOnBooking: false,
    firebaseUid: '',
    phoneNormalized: '',
    avatarUrl: null,
    specialties: [],
    schedules: [],
  };

  const alias = {
    id: aliasId,
    active: true,
    showOnBooking: true,
    firebaseUid: 'old-uid',
    phoneNormalized: 'old-phone',
    avatarUrl: 'old-avatar',
    specialties: ['removed-service'],
    schedules: [{ id: 'old-shift' }],
  };

  for (const rows of [
    [canonical, alias],
    [alias, canonical],
  ]) {
    const result =
      selectCanonicalStaffRows(rows, normalizeId);

    assert.equal(result.length, 1);
    assert.equal(result[0].canonical, true);
    assert.deepEqual(result[0].row, canonical);
  }
});

test('ARC-110: alias-only records are identifiable without merging', () => {
  const alias = {
    id: aliasId,
    active: true,
  };

  const result =
    selectCanonicalStaffRows([alias], normalizeId);

  assert.equal(result.length, 1);
  assert.equal(result[0].id, id);
  assert.equal(result[0].canonical, false);
  assert.deepEqual(result[0].row, alias);
});

test('ARC-111: legacy identity does not authorize booking', () => {
  const canonical = {
    id,
    active: 1,
    employment_status: 'active',
    show_on_booking: 1,
  };

  const alias = {
    ...canonical,
    id: aliasId,
  };

  assert.equal(staffIsActive(canonical), true);
  assert.equal(staffIsPubliclyBookable(canonical), true);

  assert.equal(staffIsActive(alias), false);
  assert.equal(staffIsPubliclyBookable(alias), false);
});

test('ARC-111: account status remains independent of employment', () => {
  for (const accountStatus of [
    'active',
    'disabled',
    'pending',
    'deleted',
    null,
  ]) {
    assert.equal(
      staffIsActive({
        id,
        active: 1,
        employment_status: 'active',
        hr_profile_status: 'active',
        hr_employment_status: 'active',
        hr_account_status: accountStatus,
      }),
      true
    );
  }
});

test('ARC-111: failed HR read never becomes successful staff response', async () => {
  const row = {
    id: 'employee-test',
    salon_id: 'main',
    active: 1,
    employment_status: 'active',
    show_on_booking: 1,
  };

  const db = {
    prepare(sql) {
      const statement = {
        bind() {
          return statement;
        },
        async first() {
          return row;
        },
        async all() {
          if (sql.includes('FROM employee_profiles')) {
            throw new Error('Simulated HR read failure');
          }

          if (sql.includes('FROM staff_services')) {
            return { results: [] };
          }

          if (
            sql.includes('FROM staff ') ||
            sql.includes('FROM staff\n')
          ) {
            return { results: [row] };
          }

          return { results: [] };
        },
      };

      return statement;
    },
  };

  for (const read of [
    () => getStaff(db, 'main', row.id),
    () => listStaff(db, 'main', { active: true }),
    () => listStaffByIds(db, 'main', [row.id]),
  ]) {
    await assert.rejects(
      read,
      error =>
        error?.status === 503 &&
        error?.code === 'core_staff:hr_status_unavailable'
    );
  }
});
