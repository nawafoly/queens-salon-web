import test from "node:test";
import assert from "node:assert/strict";

import {
  handleMediaRequest,
} from "./core/media-http.js";

const fileName =
  "12345678-1234-4234-8234-123456789abc.jpg";

function harness() {
  const objects = new Map();
  const reads = [];
  const writes = [];

  const state = {
    uid: "client-a",
    authenticated: true,
    salonId: "synthetic-salon",
    authCalls: 0,
  };

  function bucket(name) {
    return {
      async get(key) {
        reads.push({ name, key });

        return objects.get(`${name}:${key}`) || null;
      },

      async put(key) {
        writes.push({ name, key });
        return { key };
      },
    };
  }

  const env = {
    SALON_ID: "synthetic-salon",
    ALLOWED_ORIGINS: "https://frontend.example.test",
    PRIVATE_MEDIA_BUCKET: bucket("private"),
    PUBLIC_MEDIA_BUCKET: bucket("public"),
  };

  const dependencies = {
    async authenticate() {
      state.authCalls++;

      if (!state.authenticated) {
        throw Object.assign(new Error("Login required"), {
          status: 401,
          code: "core_auth:login_required",
        });
      }

      return {
        salonId: state.salonId,
        identity: {
          uid: state.uid,
          claims: {},
        },
        user: {
          status: "active",
        },
        role: "client",
        permissions: [],
        guestAccess: false,
      };
    },
  };

  function seed(
    purpose = "client-avatar",
    visibility = "private",
    salonId = "synthetic-salon",
    uid = "client-a"
  ) {
    const prefix =
      `managed-media/v1/${salonId}/${purpose}`;

    const key = purpose === "booking-hair-guide"
      ? `${prefix}/${fileName}`
      : `${prefix}/${uid}/${fileName}`;

    objects.set(`${visibility}:${key}`, {
      body: new Uint8Array([255, 216, 255, 217]),
      customMetadata: {
        purpose,
        visibility,
      },
      httpMetadata: {
        contentType: "image/jpeg",
      },
    });
  }

  function send(
    purpose = "client-avatar",
    options = {}
  ) {
    const method = options.method || "GET";

    return handleMediaRequest(
      new Request(
        `https://core.example.test/api/core/media/read/${purpose}/${options.fileName || fileName}${options.query || ""}`,
        {
          method,
          headers: {
            Origin: "https://frontend.example.test",
            Authorization: "Bearer synthetic-token",
            ...options.headers,
          },
        }
      ),
      env,
      dependencies
    );
  }

  return {
    env,
    state,
    reads,
    writes,
    seed,
    send,
  };
}

test("private read requires authentication", async () => {
  const h = harness();

  h.state.authenticated = false;

  const response = await h.send();

  assert.equal(response.status, 401);
  assert.equal(h.reads.length, 0);
});

test("authenticated owner can read private image", async () => {
  const h = harness();

  h.seed();

  const response = await h.send();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "image/jpeg");
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");

  assert.deepEqual(
    [...new Uint8Array(await response.arrayBuffer())],
    [255, 216, 255, 217]
  );

  assert.equal(h.reads[0].name, "private");
  assert.equal(h.state.authCalls, 1);
});

test("different account cannot read another client image", async () => {
  const h = harness();

  h.seed();
  h.state.uid = "client-b";

  const response = await h.send();

  assert.equal(response.status, 404);
  assert.match(h.reads[0].key, /client-avatar\/client-b\//);
});

test("private tenant cannot be overridden by request query", async () => {
  const h = harness();

  h.seed();
  h.state.salonId = "other-salon";

  const response = await h.send(
    "client-avatar",
    {
      query: "?salonId=synthetic-salon&uid=client-a",
    }
  );

  assert.equal(response.status, 404);
  assert.match(h.reads[0].key, /other-salon/);
});

test("public image uses server configured tenant", async () => {
  const h = harness();

  h.seed("booking-hair-guide", "public");

  h.state.authenticated = false;

  const response = await h.send(
    "booking-hair-guide",
    {
      query: "?salonId=untrusted-salon",
    }
  );

  assert.equal(response.status, 200);
  assert.equal(h.state.authCalls, 0);
  assert.equal(h.reads[0].name, "public");

  assert.match(
    h.reads[0].key,
    /synthetic-salon\/booking-hair-guide\//
  );
});

test("missing public tenant configuration fails closed", async () => {
  const h = harness();

  delete h.env.SALON_ID;

  const response = await h.send("booking-hair-guide");

  assert.equal(response.status, 503);
  assert.equal(h.reads.length, 0);
});

test("unapproved origin cannot read private media", async () => {
  const h = harness();

  const response = await h.send(
    "client-avatar",
    {
      headers: {
        Origin: "https://unapproved.example.test",
      },
    }
  );

  assert.equal(response.status, 403);
  assert.equal(h.state.authCalls, 0);
  assert.equal(h.reads.length, 0);
});

test("private image response preserves CORS and security headers", async () => {
  const h = harness();

  h.seed();

  const response = await h.send();

  assert.equal(
    response.headers.get("Access-Control-Allow-Origin"),
    "https://frontend.example.test"
  );

  assert.equal(
    response.headers.get("X-Content-Type-Options"),
    "nosniff"
  );

  assert.equal(
    response.headers.get("Content-Security-Policy"),
    "default-src 'none'; sandbox"
  );
});

test("read preflight does not access storage", async () => {
  const h = harness();

  const response = await h.send(
    "client-avatar",
    {
      method: "OPTIONS",
    }
  );

  assert.equal(response.status, 204);
  assert.match(
    response.headers.get("Access-Control-Allow-Methods"),
    /GET/
  );

  assert.equal(h.reads.length, 0);
  assert.equal(h.state.authCalls, 0);
});

test("POST cannot mutate a media read route", async () => {
  const h = harness();

  const response = await h.send(
    "client-avatar",
    {
      method: "POST",
    }
  );

  assert.equal(response.status, 405);
  assert.equal(h.writes.length, 0);
  assert.equal(h.reads.length, 0);
});

test("arbitrary file paths cannot reach storage", async () => {
  const h = harness();

  const response = await h.send(
    "client-avatar",
    {
      fileName: "nested/file.jpg",
    }
  );

  assert.equal(response.status, 404);
  assert.equal(h.reads.length, 0);
});

test("private storage failure hides internal errors", async () => {
  const h = harness();

  h.env.PRIVATE_MEDIA_BUCKET = {
    async get() {
      throw new Error("synthetic-internal-storage-error");
    },
  };

  const response = await h.send();

  assert.equal(response.status, 503);

  assert.doesNotMatch(
    await response.text(),
    /synthetic-internal-storage-error/
  );
});