import test from "node:test";
import assert from "node:assert/strict";

import {
  handleMediaRequest,
  isMediaRequest,
} from "./core/media-http.js";

function harness(overrides = {}) {
  const writes = [];
  const authCalls = [];

  function bucket(name) {
    return {
      async put(key, bytes, options) {
        writes.push({ name, key, bytes, options });
        return { key };
      },
    };
  }

  const env = {
    ALLOWED_ORIGINS: "https://frontend.example.test",
    PRIVATE_MEDIA_BUCKET: bucket("private"),
    PUBLIC_MEDIA_BUCKET: bucket("public"),
  };

  const ctx = {
    salonId: "synthetic-salon",
    user: { status: "active" },
    identity: { uid: "synthetic-client", claims: {} },
    role: "client",
    permissions: [],
    guestAccess: false,
    ...overrides,
  };

  const dependencies = {
    async authenticate(request) {
      authCalls.push(request);

      if (!request.headers.get("Authorization")) {
        throw Object.assign(new Error("Synthetic login required"), {
          status: 401,
          code: "core_auth:login_required",
        });
      }

      return ctx;
    },
  };

  async function send(purpose = "client-avatar", options = {}) {
    const method = options.method || "POST";

    const headers = new Headers({
      "Content-Type": "image/jpeg",
      "Origin": "https://frontend.example.test",
      "Authorization": "Bearer synthetic-token",
      ...options.headers,
    });

    if (options.noAuth) {
      headers.delete("Authorization");
    }

    return handleMediaRequest(
      new Request(
        `https://core.example.test/api/core/media/upload/${purpose}`,
        {
          method,
          headers,
          body: method === "POST"
            ? new Uint8Array([255, 216, 255, 224, 0, 1, 255, 217])
            : undefined,
        }
      ),
      env,
      dependencies
    );
  }

  return {
    env,
    ctx,
    writes,
    authCalls,
    dependencies,
    send,
  };
}

test("media route matching stays scoped to dedicated namespace", () => {
  assert.equal(
    isMediaRequest(new Request(
      "https://core.example.test/api/core/media/upload/client-avatar"
    )),
    true
  );

  assert.equal(
    isMediaRequest(new Request(
      "https://core.example.test/api/core/files"
    )),
    false
  );
});

test("unauthenticated media request performs no storage writes", async () => {
  const h = harness();
  const response = await h.send("client-avatar", { noAuth: true });

  assert.equal(response.status, 401);
  assert.equal(h.writes.length, 0);
});

test("client avatar uses private media bucket", async () => {
  const h = harness();
  const response = await h.send();

  assert.equal(response.status, 201);
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].name, "private");

  const body = await response.json();

  assert.equal(body.ok, true);
  assert.equal(body.data.visibility, "private");
});

test("client cannot write public booking guide", async () => {
  const h = harness();

  const response = await h.send("booking-hair-guide");

  assert.equal(response.status, 403);
  assert.equal(h.writes.length, 0);
});

test("authorized booking guide uses public bucket", async () => {
  const h = harness({
    role: "admin",
    permissions: ["settings.booking.manage"],
  });

  const response = await h.send("booking-hair-guide");

  assert.equal(response.status, 201);
  assert.equal(h.writes[0].name, "public");
});

test("employee avatar uses canonical employee link", async () => {
  const h = harness({
    role: "staff",
    employeeId: "employee-a",
    permissions: ["workspace.employee_portal.view"],
  });

  const response = await h.send("employee-avatar");

  assert.equal(response.status, 201);
  assert.equal(h.writes[0].name, "private");

  assert.match(
    h.writes[0].key,
    /employee-avatar\/employee-a\//
  );
});

test("missing private bucket cannot fall back to files bucket", async () => {
  const h = harness();

  delete h.env.PRIVATE_MEDIA_BUCKET;

  h.env.FILES_BUCKET = {
    async put() {
      assert.fail("Unexpected legacy bucket write");
    },
  };

  const response = await h.send();

  assert.equal(response.status, 503);
  assert.equal(h.writes.length, 0);
});

test("identical bucket bindings are rejected", async () => {
  const h = harness();

  h.env.PRIVATE_MEDIA_BUCKET = h.env.PUBLIC_MEDIA_BUCKET;

  const response = await h.send();

  assert.equal(response.status, 503);
  assert.equal(h.writes.length, 0);
});

test("unapproved browser origin is rejected before authentication", async () => {
  const h = harness();

  const response = await h.send("client-avatar", {
    headers: {
      Origin: "https://unapproved.example.test",
    },
  });

  assert.equal(response.status, 403);
  assert.equal(h.authCalls.length, 0);
  assert.equal(h.writes.length, 0);
});

test("approved origin can preflight without writing", async () => {
  const h = harness();

  const response = await h.send("client-avatar", {
    method: "OPTIONS",
  });

  assert.equal(response.status, 204);

  assert.equal(
    response.headers.get("Access-Control-Allow-Origin"),
    "https://frontend.example.test"
  );

  assert.equal(h.authCalls.length, 0);
  assert.equal(h.writes.length, 0);
});

test("GET cannot mutate media storage", async () => {
  const h = harness();

  const response = await h.send("client-avatar", {
    method: "GET",
  });

  assert.equal(response.status, 405);
  assert.equal(h.writes.length, 0);
});

test("unknown upload purpose cannot reach storage", async () => {
  const h = harness();

  const response = await h.send("unknown-purpose");

  assert.equal(response.status, 404);
  assert.equal(h.writes.length, 0);
});

test("storage failure hides internal infrastructure details", async () => {
  const h = harness();

  h.env.PRIVATE_MEDIA_BUCKET = {
    async put() {
      throw new Error("synthetic-internal-secret");
    },
  };

  const response = await h.send();

  assert.equal(response.status, 503);

  const text = await response.text();

  assert.doesNotMatch(text, /synthetic-internal-secret/);
  assert.match(text, /media_upload:service_unavailable/);
});

test("media upload response is not cacheable", async () => {
  const h = harness();

  const response = await h.send();

  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
});