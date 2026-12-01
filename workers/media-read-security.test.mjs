import test from "node:test";
import assert from "node:assert/strict";

import {
  resolveMediaReadPolicy,
  readAuthorizedMedia,
} from "./core/repositories/media-read.js";

const fileName =
  "12345678-1234-4234-8234-123456789abc.jpg";

function context(overrides = {}) {
  return {
    salonId: "synthetic-salon",
    identity: {
      uid: "client-a",
      claims: {},
    },
    user: {
      status: "active",
    },
    role: "client",
    permissions: [],
    guestAccess: false,
    ...overrides,
  };
}

function input(overrides = {}) {
  return {
    ctx: context(),
    purpose: "client-avatar",
    salonId: "synthetic-salon",
    fileName,
    ...overrides,
  };
}

function harness() {
  const objects = new Map();
  const reads = [];

  function bucket(name) {
    return {
      async get(key) {
        reads.push({ name, key });
        return objects.get(`${name}:${key}`) || null;
      },
    };
  }

  return {
    reads,
    objects,

    env: {
      PRIVATE_MEDIA_BUCKET: bucket("private"),
      PUBLIC_MEDIA_BUCKET: bucket("public"),
    },

    seed(requestInput, overrides = {}) {
      const policy = resolveMediaReadPolicy(requestInput);

      objects.set(
        `${policy.visibility}:${policy.storageKey}`,
        {
          body: new Uint8Array([255, 216, 255, 217]),
          customMetadata: {
            purpose: requestInput.purpose,
            visibility: policy.visibility,
          },
          httpMetadata: {
            contentType: policy.contentType,
          },
          ...overrides,
        }
      );

      return policy;
    },
  };
}

test("private client image uses authenticated owner namespace", () => {
  const policy = resolveMediaReadPolicy(input());

  assert.equal(
    policy.storageKey,
    `managed-media/v1/synthetic-salon/client-avatar/client-a/${fileName}`
  );

  assert.equal(policy.visibility, "private");
});

test("guest cannot read private client images", async () => {
  const h = harness();

  await assert.rejects(
    readAuthorizedMedia(
      input({ ctx: null }),
      h.env
    ),
    error => error.status === 403
  );

  assert.equal(h.reads.length, 0);
});

test("anonymous account cannot read private images", async () => {
  const h = harness();

  const ctx = context({
    identity: {
      uid: "anonymous",
      claims: {
        firebase: {
          sign_in_provider: "anonymous",
        },
      },
    },
  });

  await assert.rejects(
    readAuthorizedMedia(input({ ctx }), h.env),
    error => error.status === 401
  );

  assert.equal(h.reads.length, 0);
});

test("inactive account cannot read private images", async () => {
  const h = harness();

  await assert.rejects(
    readAuthorizedMedia(
      input({
        ctx: context({
          user: { status: "disabled" },
        }),
      }),
      h.env
    ),
    error => error.status === 403
  );

  assert.equal(h.reads.length, 0);
});

test("private image cannot cross tenant boundary", async () => {
  const h = harness();

  await assert.rejects(
    readAuthorizedMedia(
      input({ salonId: "other-salon" }),
      h.env
    ),
    /media_read:tenant_mismatch/
  );

  assert.equal(h.reads.length, 0);
});

test("different client cannot read another client's image", async () => {
  const h = harness();

  h.seed(input());

  const another = context({
    identity: {
      uid: "client-b",
      claims: {},
    },
  });

  await assert.rejects(
    readAuthorizedMedia(
      input({ ctx: another }),
      h.env
    ),
    error => error.status === 404
  );

  assert.equal(h.reads.length, 1);
  assert.match(h.reads[0].key, /client-avatar\/client-b\//);
});

test("own private image can be read without browser caching", async () => {
  const h = harness();

  h.seed(input());

  const response = await readAuthorizedMedia(input(), h.env);

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "image/jpeg");
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(h.reads[0].name, "private");
});

test("employee image uses canonical employee link", async () => {
  const h = harness();

  const employeeInput = input({
    purpose: "employee-avatar",
    ctx: context({
      role: "staff",
      employeeId: "employee-a",
      permissions: ["workspace.employee_portal.view"],
    }),
  });

  h.seed(employeeInput);

  const response = await readAuthorizedMedia(
    employeeInput, h.env
  );

  assert.equal(response.status, 200);
  assert.match(h.reads[0].key, /employee-avatar\/employee-a\//);
});

test("employee without canonical link cannot read employee image", async () => {
  const h = harness();

  await assert.rejects(
    readAuthorizedMedia(
      input({
        purpose: "employee-avatar",
        ctx: context({
          role: "staff",
          employeeId: "",
          permissions: ["workspace.employee_portal.view"],
        }),
      }),
      h.env
    ),
    /media_upload:employee_link_required/
  );

  assert.equal(h.reads.length, 0);
});

test("public booking guide can be read without login", async () => {
  const h = harness();

  const publicInput = input({
    purpose: "booking-hair-guide",
    ctx: null,
  });

  h.seed(publicInput);

  const response = await readAuthorizedMedia(
    publicInput, h.env
  );

  assert.equal(response.status, 200);
  assert.equal(h.reads[0].name, "public");
  assert.equal(response.headers.get("Cache-Control"), "public, max-age=300");
});

test("arbitrary storage paths and file types are rejected", async () => {
  const h = harness();

  for (const name of [
    "../private.jpg",
    "/private.jpg",
    "test.svg",
    "test.html",
    "nested/test.jpg",
    "test%2Fprivate.jpg",
  ]) {
    await assert.rejects(
      readAuthorizedMedia(
        input({ fileName: name }),
        h.env
      ),
      /media_read:invalid_file_name/
    );
  }

  assert.equal(h.reads.length, 0);
});

test("incorrect object visibility cannot be exposed", async () => {
  const h = harness();

  h.seed(input(), {
    customMetadata: {
      purpose: "client-avatar",
      visibility: "public",
    },
  });

  await assert.rejects(
    readAuthorizedMedia(input(), h.env),
    /media_read:invalid_object/
  );
});

test("incorrect object MIME type cannot be exposed", async () => {
  const h = harness();

  h.seed(input(), {
    httpMetadata: {
      contentType: "text/html",
    },
  });

  await assert.rejects(
    readAuthorizedMedia(input(), h.env),
    /media_read:invalid_object/
  );
});

test("missing private bucket cannot fall back to legacy storage", async () => {
  const h = harness();

  delete h.env.PRIVATE_MEDIA_BUCKET;

  h.env.FILES_BUCKET = {
    async get() {
      assert.fail("Unexpected legacy storage read");
    },
  };

  await assert.rejects(
    readAuthorizedMedia(input(), h.env),
    /media_read:storage_not_configured/
  );
});

test("identical public and private bindings fail closed", async () => {
  const h = harness();

  h.env.PUBLIC_MEDIA_BUCKET = h.env.PRIVATE_MEDIA_BUCKET;

  await assert.rejects(
    readAuthorizedMedia(input(), h.env),
    /media_read:storage_isolation_required/
  );

  assert.equal(h.reads.length, 0);
});

test("unknown image returns not found", async () => {
  const h = harness();

  await assert.rejects(
    readAuthorizedMedia(input(), h.env),
    error => error.status === 404
  );
});