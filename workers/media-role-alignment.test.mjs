import test from "node:test";
import assert from "node:assert/strict";

import {
  ADMIN_ROLES,
} from "./core/d1.js";

import {
  authorizeMediaPurpose,
} from "./core/repositories/media-upload.js";

function context(role, overrides = {}) {
  return {
    identity: {
      uid: "synthetic-account",
      claims: {
        firebase: {
          sign_in_provider: "password",
        },
      },
    },
    user: {
      id: "synthetic-user",
      status: "active",
      deleted_at: null,
    },
    role,
    permissions: [],
    salonId: "synthetic-salon",
    employeeId: "",
    guestAccess: false,
    ...overrides,
  };
}

const purpose = "booking-hair-guide";

test("canonical settings roles are owner and admin", () => {
  assert.deepEqual(
    [...ADMIN_ROLES].sort(),
    ["admin", "owner"]
  );
});

for (const role of ADMIN_ROLES) {
  test(`${role} can upload guide using canonical role`, () => {
    const policy = authorizeMediaPurpose(
      context(role),
      purpose
    );

    assert.equal(policy.visibility, "public");

    assert.equal(
      policy.prefix,
      "managed-media/v1/synthetic-salon/booking-hair-guide"
    );
  });
}

for (const role of [
  "client",
  "staff",
  "hr",
  "accountant",
  "reception",
  "guest",
  "pending",
]) {
  test(`${role} cannot gain guide access from synthetic permission`, () => {
    assert.throws(
      () => authorizeMediaPurpose(
        context(role, {
          permissions: ["settings.booking.manage"],
        }),
        purpose
      ),
      /media_upload:admin_role_required/
    );
  });
}

test("disabled administrator cannot upload guide", () => {
  assert.throws(
    () => authorizeMediaPurpose(
      context("admin", {
        user: {
          status: "disabled",
        },
      }),
      purpose
    ),
    /media_upload:account_inactive/
  );
});

test("deleted administrator cannot upload guide", () => {
  assert.throws(
    () => authorizeMediaPurpose(
      context("owner", {
        user: {
          status: "active",
          deleted_at: "2026-01-01",
        },
      }),
      purpose
    ),
    /media_upload:account_inactive/
  );
});

test("guest context cannot upload guide", () => {
  assert.throws(
    () => authorizeMediaPurpose(
      context("owner", {
        guestAccess: true,
      }),
      purpose
    ),
    /media_upload:login_required/
  );
});

test("administrator without authenticated identity is rejected", () => {
  assert.throws(
    () => authorizeMediaPurpose(
      context("admin", {
        identity: null,
      }),
      purpose
    ),
    /media_upload:login_required/
  );
});

test("anonymous administrator is rejected", () => {
  assert.throws(
    () => authorizeMediaPurpose(
      context("admin", {
        identity: {
          uid: "synthetic-account",
          claims: {
            firebase: {
              sign_in_provider: "anonymous",
            },
          },
        },
      }),
      purpose
    ),
    /media_upload:login_required/
  );
});

test("missing tenant prevents guide upload", () => {
  assert.throws(
    () => authorizeMediaPurpose(
      context("admin", {
        salonId: "",
      }),
      purpose
    ),
    /media_upload:account_inactive/
  );
});

test("media prefix is isolated by canonical tenant", () => {
  const first = authorizeMediaPurpose(
    context("admin", {
      salonId: "tenant-a",
    }),
    purpose
  );

  const second = authorizeMediaPurpose(
    context("admin", {
      salonId: "tenant-b",
    }),
    purpose
  );

  assert.notEqual(first.prefix, second.prefix);
});