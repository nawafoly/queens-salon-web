import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const fileName =
  "12345678-1234-4234-8234-123456789abc.jpg";

function deferred() {
  let resolve;

  const promise = new Promise(r => {
    resolve = r;
  });

  return { promise, resolve };
}

function harness() {
  const exports = {};
  const calls = [];

  const state = {
    current: true,
    token: "synthetic-token",
    endpointConfigured: true,
    tokenCalls: 0,
  };

  const assertCurrent = () => {
    if (!state.current) {
      throw new Error("auth_session_changed");
    }
  };

  const session = {
    uid: "client-a",

    assertCurrent,

    async getToken() {
      assertCurrent();

      state.tokenCalls++;

      return state.token;
    },
  };

  const image = new Blob(
    [new Uint8Array([255, 216, 255, 217])],
    { type: "image/jpeg" }
  );

  const receipt = {
    storageKey:
      `managed-media/v1/synthetic-salon/client-avatar/client-a/${fileName}`,
    contentType: "image/jpeg",
    sizeBytes: image.size,
    purpose: "client-avatar",
    visibility: "private",
  };

  state.fetch = async () =>
    new Response(
      JSON.stringify({
        ok: true,
        data: receipt,
      }),
      {
        status: 201,
        headers: {
          "Content-Type": "application/json",
        },
      }
    );

  const source = fs.readFileSync(
    "src/services/CoreMediaService.ts",
    "utf8"
  );

  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;

  vm.runInNewContext(compiled, {
    exports,

    require(name) {
      if (name === "./authSessionGuard") {
        return {
          captureAuthSession() {
            assertCurrent();
            return session;
          },
        };
      }

      if (name === "../config/dataSourceFlags") {
        return {
          requireCoreWorkerUrl() {
            if (!state.endpointConfigured) {
              throw new Error("core_url_missing");
            }

            return "https://core.example.test";
          },
        };
      }

      throw new Error(`Unexpected dependency: ${name}`);
    },

    async fetch(url, init) {
      calls.push({ url, init });

      return state.fetch(url, init);
    },
  });

  return {
    api: exports,
    state,
    calls,
    session,
    image,
    receipt,
  };
}

test("valid media upload uses authenticated Core endpoint", async () => {
  const h = harness();

  const result = await h.api.uploadCoreMedia(
    "client-avatar", h.image
  );

  assert.equal(result.fileName, fileName);
  assert.equal(result.visibility, "private");
  assert.equal(h.calls.length, 1);

  assert.equal(
    h.calls[0].url,
    "https://core.example.test/api/core/media/upload/client-avatar"
  );

  assert.equal(
    h.calls[0].init.headers.Authorization,
    "Bearer synthetic-token"
  );

  assert.equal(h.calls[0].init.redirect, "error");
  assert.equal(h.calls[0].init.cache, "no-store");
  assert.equal(h.calls[0].init.body, h.image);
});

test("missing session cannot upload media", async () => {
  const h = harness();
  h.state.current = false;

  await assert.rejects(
    h.api.uploadCoreMedia("client-avatar", h.image),
    /auth_session_changed/
  );

  assert.equal(h.calls.length, 0);
});

test("unsupported image is rejected before token retrieval", async () => {
  const h = harness();

  const file = new Blob(
    ["synthetic"],
    { type: "image/svg+xml" }
  );

  await assert.rejects(
    h.api.uploadCoreMedia("client-avatar", file),
    /unsupported_image_type/
  );

  assert.equal(h.state.tokenCalls, 0);
  assert.equal(h.calls.length, 0);
});

test("oversized image is rejected before network request", async () => {
  const h = harness();

  const file = new Blob(
    [new Uint8Array(5 * 1024 * 1024 + 1)],
    { type: "image/jpeg" }
  );

  await assert.rejects(
    h.api.uploadCoreMedia("client-avatar", file),
    /image_too_large/
  );

  assert.equal(h.calls.length, 0);
});

test("missing endpoint fails closed", async () => {
  const h = harness();
  h.state.endpointConfigured = false;

  await assert.rejects(
    h.api.uploadCoreMedia("client-avatar", h.image),
    /core_url_missing/
  );

  assert.equal(h.state.tokenCalls, 0);
  assert.equal(h.calls.length, 0);
});

test("session change during upload rejects old response", async () => {
  const h = harness();

  const pending = deferred();

  h.state.fetch = () => pending.promise;

  const operation = h.api.uploadCoreMedia(
    "client-avatar", h.image
  );

  await Promise.resolve();

  h.state.current = false;

  pending.resolve(
    new Response(
      JSON.stringify({ ok: true, data: h.receipt }),
      { status: 201 }
    )
  );

  await assert.rejects(
    operation,
    /auth_session_changed/
  );
});

test("session change during JSON parsing rejects old receipt", async () => {
  const h = harness();

  h.state.fetch = async () => ({
    ok: true,
    status: 201,

    async json() {
      h.state.current = false;

      return {
        ok: true,
        data: h.receipt,
      };
    },
  });

  await assert.rejects(
    h.api.uploadCoreMedia("client-avatar", h.image),
    /auth_session_changed/
  );
});

test("successful HTTP status without receipt is rejected", async () => {
  const h = harness();

  h.state.fetch = async () =>
    new Response(
      JSON.stringify({ ok: true }),
      { status: 201 }
    );

  await assert.rejects(
    h.api.uploadCoreMedia("client-avatar", h.image),
    /upload_unconfirmed/
  );
});

test("receipt belonging to another client is rejected", async () => {
  const h = harness();

  h.receipt.storageKey =
    `managed-media/v1/synthetic-salon/client-avatar/client-b/${fileName}`;

  await assert.rejects(
    h.api.uploadCoreMedia("client-avatar", h.image),
    /owner_mismatch/
  );
});

test("private image cannot receive public visibility", async () => {
  const h = harness();

  h.receipt.visibility = "public";

  await assert.rejects(
    h.api.uploadCoreMedia("client-avatar", h.image),
    /invalid_storage_receipt/
  );
});

test("public guide URL contains no authentication token", () => {
  const h = harness();

  const url = h.api.getPublicMediaUrl(fileName);

  assert.equal(
    url,
    `https://core.example.test/api/core/media/read/booking-hair-guide/${fileName}`
  );

  assert.equal(h.state.tokenCalls, 0);
});

test("invalid public image path is rejected", () => {
  const h = harness();

  assert.throws(
    () => h.api.getPublicMediaUrl("../synthetic.jpg"),
    /invalid_file_name/
  );
});

test("private image uses authenticated binary response", async () => {
  const h = harness();

  h.state.fetch = async () =>
    new Response(h.image, {
      headers: {
        "Content-Type": "image/jpeg",
      },
    });

  const blob = await h.api.readPrivateMedia(
    "client-avatar", fileName
  );

  assert.equal(blob.size, h.image.size);
  assert.equal(blob.type, "image/jpeg");

  assert.equal(
    h.calls[0].init.headers.Authorization,
    "Bearer synthetic-token"
  );
});

test("session change during private binary read rejects image", async () => {
  const h = harness();

  h.state.fetch = async () => ({
    ok: true,

    headers: new Headers({
      "Content-Type": "image/jpeg",
    }),

    async blob() {
      h.state.current = false;
      return h.image;
    },
  });

  await assert.rejects(
    h.api.readPrivateMedia("client-avatar", fileName),
    /auth_session_changed/
  );
});

test("private response cannot substitute HTML content", async () => {
  const h = harness();

  h.state.fetch = async () =>
    new Response("<html>synthetic</html>", {
      headers: {
        "Content-Type": "text/html",
      },
    });

  await assert.rejects(
    h.api.readPrivateMedia("client-avatar", fileName),
    /unexpected_content_type/
  );
});

test("server failure cannot be interpreted as upload success", async () => {
  const h = harness();

  h.state.fetch = async () =>
    new Response(
      JSON.stringify({
        ok: false,
        error: "media_upload:storage_conflict",
      }),
      { status: 409 }
    );

  await assert.rejects(
    h.api.uploadCoreMedia("client-avatar", h.image),
    /media_upload:storage_conflict/
  );
});