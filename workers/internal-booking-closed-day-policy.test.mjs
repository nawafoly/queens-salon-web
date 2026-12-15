import test from "node:test";
import assert from "node:assert/strict";
import { isInternalBookingAvailabilityAllowed as allowed }
  from "../src/helpers/internalBookingAvailabilityPolicy.ts";

test("Closed salon allows only active authorized rest-day staff", () => {
  const regular = {
    active: true,
    availableForDate: true,
    availabilitySource: "weekly_schedule"
  };
  const assigned = {
    ...regular,
    availabilitySource: "weekly_rest_work_assignment"
  };

  assert.equal(allowed(regular, true), true);
  assert.equal(allowed(regular, false), false);
  assert.equal(allowed(assigned, false), true);
  assert.equal(allowed({...assigned, active: false}, false), false);
  assert.equal(allowed({...assigned, availableForDate: false}, false), false);
  assert.equal(allowed({...assigned, availabilitySource: undefined}, false), false);
  assert.equal(allowed(null, false), false);
});
