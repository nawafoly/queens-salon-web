
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './bookingDateUtils') {
      return nextResolve('./bookingDateUtils.ts', context);
    }
    return nextResolve(specifier, context);
  },
});

const {
  isStaffOperationallyInactive,
  isStaffOperationallyActiveForDate,
  isStaffBookableForPublicBooking,
} = await import('../src/helpers/staffOperationalStatus.ts');

const {
  employeeLoginState,
} = await import('../src/pages/dashboardEmployees/employeeDirectoryStatus.ts');

hooks.deregister();

const states = [
  'active',
  'disabled',
  'pending',
  'deleted',
  'unlinked',
  'unknown',
];

test('ARC-111: login state is independent of employment', () => {
  for (const status of states) {
    const employee = {
      active: true,
      employmentStatus: 'active',
      showOnBooking: true,
      accountStatus: status,
      hrAccountStatus: status,
      accountDisabled: true,
      account: { active: false, status },
      appUser: { disabled: true, status },
    };

    assert.equal(
      isStaffOperationallyInactive(employee),
      false
    );

    assert.equal(
      isStaffOperationallyActiveForDate(employee, '2099-01-01'),
      true
    );

    assert.equal(
      isStaffBookableForPublicBooking(employee, '2099-01-01'),
      true
    );
  }
});

test('ARC-111: active login cannot reactivate employment', () => {
  for (const employee of [
    { active: false, employmentStatus: 'active' },
    { active: true, employmentStatus: 'terminated' },
    { active: true, employmentStatus: 'inactive' },
    {
      active: true,
      employmentStatus: 'active',
      employment: { employment_status: 'ended' },
    },
  ]) {
    assert.equal(
      isStaffOperationallyInactive({
        ...employee,
        accountStatus: 'active',
      }),
      true
    );
  }
});

test('ARC-111: hidden staff remain operational', () => {
  const employee = {
    active: true,
    employmentStatus: 'active',
    accountStatus: 'disabled',
    showOnBooking: false,
  };

  assert.equal(
    isStaffOperationallyActiveForDate(employee, '2099-01-01'),
    true
  );

  assert.equal(
    isStaffBookableForPublicBooking(employee, '2099-01-01'),
    false
  );
});

test('ARC-111: expired employment remains unavailable', () => {
  assert.equal(
    isStaffOperationallyActiveForDate({
      active: true,
      employmentStatus: 'active',
      accountStatus: 'active',
      employmentEndDate: '2098-12-31',
    }, '2099-01-01'),
    false
  );
});

test('ARC-111: login labels preserve all account states', () => {
  for (const status of states) {
    assert.equal(
      employeeLoginState({ accountStatus: status }),
      status
    );
  }

  for (const status of [undefined, null, '', 'unexpected']) {
    assert.equal(
      employeeLoginState({ accountStatus: status }),
      'unknown'
    );
  }
});
