import test from "node:test";
import assert from "node:assert/strict";

import {
  createAssistantContext,
  updateAssistantContext,
  hasAssistantService,
  hasAssistantBookingSelection,
} from "../src/helpers/assistantContext.ts";

const initial = () => createAssistantContext();

const selected = () => [
  { type: "service", serviceId: "color" },
  { type: "date", date: "2099-06-15" },
  { type: "staff", staffId: "staff-a" },
  { type: "time", time: "15:00" },
].reduce(updateAssistantContext, initial());

test("initial context contains no selection", () => {
  assert.deepEqual(initial(), {
    serviceId: null,
    date: null,
    staffId: null,
    time: null,
  });

  assert.equal(hasAssistantService(initial()), false);
  assert.equal(hasAssistantBookingSelection(initial()), false);
});

test("service selection is retained", () => {
  const context = updateAssistantContext(initial(), {
    type: "service",
    serviceId: "color",
  });

  assert.equal(context.serviceId, "color");
  assert.equal(hasAssistantService(context), true);
  assert.equal(hasAssistantBookingSelection(context), false);
});

test("complete selection contains all required fields", () => {
  assert.deepEqual(selected(), {
    serviceId: "color",
    date: "2099-06-15",
    staffId: "staff-a",
    time: "15:00",
  });

  assert.equal(hasAssistantBookingSelection(selected()), true);
});

test("changing service clears dependent selections", () => {
  assert.deepEqual(
    updateAssistantContext(selected(), {
      type: "service",
      serviceId: "haircut",
    }),
    {
      serviceId: "haircut",
      date: null,
      staffId: null,
      time: null,
    }
  );
});

test("changing date clears staff and time", () => {
  assert.deepEqual(
    updateAssistantContext(selected(), {
      type: "date",
      date: "2099-06-16",
    }),
    {
      serviceId: "color",
      date: "2099-06-16",
      staffId: null,
      time: null,
    }
  );
});

test("changing staff clears the selected time", () => {
  assert.deepEqual(
    updateAssistantContext(selected(), {
      type: "staff",
      staffId: "staff-b",
    }),
    {
      serviceId: "color",
      date: "2099-06-15",
      staffId: "staff-b",
      time: null,
    }
  );
});

test("reselecting the same service preserves context", () => {
  const context = selected();

  assert.deepEqual(
    updateAssistantContext(context, {
      type: "service",
      serviceId: "color",
    }),
    context
  );
});

test("reselecting the same date preserves context", () => {
  const context = selected();

  assert.deepEqual(
    updateAssistantContext(context, {
      type: "date",
      date: "2099-06-15",
    }),
    context
  );
});

test("reselecting the same staff preserves context", () => {
  const context = selected();

  assert.deepEqual(
    updateAssistantContext(context, {
      type: "staff",
      staffId: "staff-a",
    }),
    context
  );
});

test("date cannot be selected without a service", () => {
  assert.deepEqual(
    updateAssistantContext(initial(), {
      type: "date",
      date: "2099-06-15",
    }),
    initial()
  );
});

test("staff cannot be selected without a service and date", () => {
  const context = updateAssistantContext(initial(), {
    type: "service",
    serviceId: "color",
  });

  assert.deepEqual(
    updateAssistantContext(context, {
      type: "staff",
      staffId: "staff-a",
    }),
    context
  );
});

test("time cannot be selected before staff", () => {
  const context = {
    serviceId: "color",
    date: "2099-06-15",
    staffId: null,
    time: null,
  };

  assert.deepEqual(
    updateAssistantContext(context, {
      type: "time",
      time: "15:00",
    }),
    context
  );
});

test("invalid calendar dates are rejected", () => {
  const context = selected();

  for (const date of [
    "2099-02-30",
    "2099-13-01",
    "2099-06-31",
    "invalid",
    "",
  ]) {
    assert.deepEqual(
      updateAssistantContext(context, {
        type: "date",
        date,
      }),
      context
    );
  }
});

test("invalid appointment times are rejected", () => {
  const context = selected();

  for (const time of [
    "25:00",
    "24:00",
    "15:60",
    "3:00",
    "invalid",
    "",
  ]) {
    assert.deepEqual(
      updateAssistantContext(context, {
        type: "time",
        time,
      }),
      context
    );
  }
});

test("empty identifiers are rejected", () => {
  const context = selected();

  for (const value of ["", " ", "   "]) {
    assert.deepEqual(
      updateAssistantContext(context, {
        type: "service",
        serviceId: value,
      }),
      context
    );

    assert.deepEqual(
      updateAssistantContext(context, {
        type: "staff",
        staffId: value,
      }),
      context
    );
  }
});

test("reset removes the entire conversation context", () => {
  assert.deepEqual(
    updateAssistantContext(selected(), {
      type: "reset",
    }),
    initial()
  );
});

test("context transitions never mutate previous state", () => {
  const context = Object.freeze(selected());
  const snapshot = { ...context };

  const next = updateAssistantContext(context, {
    type: "service",
    serviceId: "haircut",
  });

  assert.deepEqual(context, snapshot);
  assert.notEqual(next, context);
});