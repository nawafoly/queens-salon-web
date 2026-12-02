import test from "node:test";
import assert from "node:assert/strict";

import {
  authorizeMediaPurpose,
  detectImageType,
  readBoundedImage,
  uploadAuthorizedMedia,
} from "./core/repositories/media-upload.js";

function context(overrides = {}) {
  return {
    salonId: "synthetic-salon",
    identity: {
      uid: "synthetic-user",
      claims: {},
    },
    user: {
      status: "active",
      primary_role: "client",
    },
    role: "client",
    permissions: [],
    employeeId: "",
    guestAccess: false,
    ...overrides,
  };
}

const jpeg = new Uint8Array([
  255, 216, 255, 224, 0, 1, 255, 217
]);

function request(bytes = jpeg, type = "image/jpeg", headers = {}) {
  return new Request("https://synthetic.example.test/upload", {
    method: "POST",
    headers: {
      "Content-Type": type,
      ...headers,
    },
    body: bytes,
  });
}

function bucketHarness() {
  const puts = [];

  return {
    puts,
    env: {
      FILES_BUCKET: {
        async put(key, body, options) {
          puts.push({ key, body, options });

          return { key };
        }
      }
    }
  };
}

test("guest cannot upload media", () => {
  assert.throws(
    () => authorizeMediaPurpose(
      context({ user: null, guestAccess: true }),
      "client-avatar"
    ),
    /media_upload:login_required/
  );
});

test("anonymous Firebase identity cannot upload", () => {
  assert.throws(
    () => authorizeMediaPurpose(
      context({
        identity: {
          uid: "anonymous",
          claims: {
            firebase: {
              sign_in_provider: "anonymous"
            }
          }
        }
      }),
      "client-avatar"
    ),
    /media_upload:login_required/
  );
});

test("disabled accounts cannot upload", () => {
  assert.throws(
    () => authorizeMediaPurpose(
      context({ user: { status: "disabled" } }),
      "client-avatar"
    ),
    /media_upload:account_inactive/
  );
});

test("client avatar uses verified identity and tenant", () => {
  const policy = authorizeMediaPurpose(
    context(), "client-avatar"
  );

  assert.equal(
    policy.prefix,
    "managed-media/v1/synthetic-salon/client-avatar/synthetic-user"
  );

  assert.equal(policy.visibility, "private");
});

test("client cannot upload public booking media", () => {
  assert.throws(
    () => authorizeMediaPurpose(
      context(), "booking-hair-guide"
    ),
    /media_upload:admin_role_required/
  );
});

test("employee avatar requires linked employee identity", () => {
  assert.throws(
    () => authorizeMediaPurpose(
      context({
        role: "staff",
        permissions: ["workspace.employee_portal.view"],
      }),
      "employee-avatar"
    ),
    /media_upload:employee_link_required/
  );
});

test("employee avatar derives owner from canonical link", () => {
  const policy = authorizeMediaPurpose(
    context({
      role: "staff",
      permissions: ["workspace.employee_portal.view"],
      employeeId: "synthetic-employee",
    }),
    "employee-avatar"
  );

  assert.equal(
    policy.prefix,
    "managed-media/v1/synthetic-salon/employee-avatar/synthetic-employee"
  );
});

test("admin uses canonical settings role without synthetic permission", () => {
  const policy = authorizeMediaPurpose(
    context({
      role: "admin",
      permissions: [],
    }),
    "booking-hair-guide"
  );

  assert.equal(policy.visibility, "public");
});

test("authorized booking administrator can upload guide", () => {
  const policy = authorizeMediaPurpose(
    context({
      role: "admin",
      permissions: [],
    }),
    "booking-hair-guide"
  );

  assert.equal(policy.visibility, "public");
});

test("arbitrary upload purposes are rejected", () => {
  assert.throws(
    () => authorizeMediaPurpose(context(), "../arbitrary"),
    /media_upload:invalid_purpose/
  );
});

test("JPEG signature is recognized", () => {
  assert.equal(detectImageType(jpeg), "image/jpeg");
});

test("SVG and HTML declared types are rejected", async () => {
  for (const type of ["image/svg+xml", "text/html"]) {
    await assert.rejects(
      readBoundedImage(request(jpeg, type)),
      /media_upload:unsupported_image_type/
    );
  }
});

test("non-image content cannot masquerade as JPEG", async () => {
  const bytes = new TextEncoder().encode("<html>test</html>");

  await assert.rejects(
    readBoundedImage(request(bytes)),
    /media_upload:image_signature_mismatch/
  );
});

test("empty image is rejected", async () => {
  await assert.rejects(
    readBoundedImage(request(new Uint8Array())),
    /media_upload:empty_image/
  );
});

test("declared image size exceeding limit is rejected", async () => {
  await assert.rejects(
    readBoundedImage(
      request(jpeg, "image/jpeg", {
        "Content-Length": String(6 * 1024 * 1024)
      })
    ),
    /media_upload:image_too_large/
  );
});

test("actual body size cannot bypass upload limit", async () => {
  await assert.rejects(
    readBoundedImage(
      request(new Uint8Array(5 * 1024 * 1024 + 1))
    ),
    /media_upload:image_too_large/
  );
});

test("unauthorized upload performs no storage write", async () => {
  const h = bucketHarness();

  await assert.rejects(
    uploadAuthorizedMedia(
      context(), "booking-hair-guide", request(), h.env
    )
  );

  assert.equal(h.puts.length, 0);
});

test("storage key is generated by server and cannot be overwritten", async () => {
  const h = bucketHarness();

  const a = await uploadAuthorizedMedia(
    context(), "client-avatar", request(), h.env
  );

  const b = await uploadAuthorizedMedia(
    context(), "client-avatar", request(), h.env
  );

  assert.notEqual(a.storageKey, b.storageKey);
  assert.equal(h.puts.length, 2);

  assert.equal(
    h.puts[0].options.onlyIf.etagDoesNotMatch,
    "*"
  );

  assert.equal(a.visibility, "private");
});

test("storage failure never reports successful upload", async () => {
  const env = {
    FILES_BUCKET: {
      async put() {
        throw new Error("synthetic_storage_failure");
      }
    }
  };

  await assert.rejects(
    uploadAuthorizedMedia(
      context(), "client-avatar", request(), env
    ),
    /synthetic_storage_failure/
  );
});

test("conditional storage conflict fails closed", async () => {
  const env = {
    FILES_BUCKET: {
      async put() {
        return null;
      }
    }
  };

  await assert.rejects(
    uploadAuthorizedMedia(
      context(), "client-avatar", request(), env
    ),
    /media_upload:storage_conflict/
  );
});