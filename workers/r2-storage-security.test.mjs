import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

import {
  createFileMetadata,
  putFileContent,
  getFileContentFromMetadata,
} from "./core/repositories/files.js";

function fakeDb(existing = null) {
  const writes = [];

  const db = {
    prepare(sql) {
      return {
        bind(...values) {
          return {
            async run() {
              writes.push({ sql, values });

              return {
                success: true,
                meta: { changes: 1 },
              };
            },

            async first() {
              return existing;
            },

            async all() {
              return { results: [] };
            },
          };
        },
      };
    },
  };

  return { db, writes };
}

const fileInput = {
  employeeId: "synthetic-employee",
  category: "employee_request",
  fileName: "document.pdf",
  contentType: "application/pdf",
};

test("new file metadata receives unique server-generated storage key", async () => {
  const h = fakeDb();

  const first = await createFileMetadata(
    h.db, "synthetic-salon", fileInput
  );

  const second = await createFileMetadata(
    h.db, "synthetic-salon", fileInput
  );

  assert.notEqual(first.id, second.id);
  assert.notEqual(first.storage_key, second.storage_key);

  assert.match(
    first.storage_key,
    /^managed-files\/v1\/synthetic-salon\/[0-9a-f-]{36}$/
  );

  assert.equal(first.bucket_name, null);
  assert.equal(h.writes.length, 2);
});

test("caller-supplied storage locations are rejected", async () => {
  for (const field of [
    "storageKey",
    "storage_key",
    "bucketName",
    "bucket_name",
  ]) {
    const h = fakeDb();

    await assert.rejects(
      createFileMetadata(h.db, "synthetic-salon", {
        ...fileInput,
        [field]: "synthetic-existing-object",
      }),
      error =>
        error.status === 400 &&
        error.code === "files_r2:storage_location_server_managed"
    );

    assert.equal(h.writes.length, 0);
  }
});

test("caller cannot select new metadata identifier", async () => {
  const h = fakeDb();

  const row = await createFileMetadata(
    h.db,
    "synthetic-salon",
    {
      ...fileInput,
      id: "caller-selected-id",
    }
  );

  assert.notEqual(row.id, "caller-selected-id");
});

test("new keys do not include caller-controlled file names", async () => {
  const h = fakeDb();

  const row = await createFileMetadata(
    h.db,
    "synthetic-salon",
    {
      ...fileInput,
      fileName: "../../synthetic-document.pdf",
    }
  );

  assert.doesNotMatch(row.storage_key, /\.\./);
  assert.doesNotMatch(row.storage_key, /document\.pdf/);
});

test("new metadata storage keys are tenant scoped", async () => {
  const h = fakeDb();

  const a = await createFileMetadata(
    h.db, "tenant-a", fileInput
  );

  const b = await createFileMetadata(
    h.db, "tenant-b", fileInput
  );

  assert.ok(a.storage_key.startsWith("managed-files/v1/tenant-a/"));
  assert.ok(b.storage_key.startsWith("managed-files/v1/tenant-b/"));
});

function contentHarness() {
  const metadata = {
    id: "synthetic-file",
    salon_id: "synthetic-salon",
    storage_key: "synthetic/existing/file",
    file_name: "document.pdf",
    content_type: "application/pdf",
    category: "employee_request",
  };

  const h = fakeDb(metadata);
  const puts = [];

  const env = {
    FILES_BUCKET: {
      async put(key, body, options) {
        puts.push({
          key,
          bytes: body.byteLength,
          options,
        });

        return {};
      },

      async get() {
        return {
          body: new Uint8Array([1, 2, 3]),
          httpMetadata: {
            contentType: "application/pdf",
          },
        };
      },
    },
  };

  return {
    ...h,
    metadata,
    puts,
    env,
    upload(type, data, maxBytes = 100) {
      return putFileContent(
        h.db,
        metadata.salon_id,
        metadata.id,
        new Request("https://synthetic.example.test/file", {
          method: "PUT",
          headers: { "Content-Type": type },
          body: data,
        }),
        env,
        { maxBytes }
      );
    },
  };
}

test("empty file cannot reach storage", async () => {
  const h = contentHarness();

  await assert.rejects(
    h.upload("application/pdf", new Uint8Array()),
    error => error.code === "files_r2:empty_file"
  );

  assert.equal(h.puts.length, 0);
  assert.equal(h.writes.length, 0);
});

test("unsafe declared content types cannot reach storage", async () => {
  for (const type of [
    "text/html",
    "image/svg+xml",
    "application/javascript",
    "application/xhtml+xml",
    "TEXT/HTML; charset=utf-8",
    "application/xml",
  ]) {
    const h = contentHarness();

    await assert.rejects(
      h.upload(type, new Uint8Array([1, 2, 3])),
      error => error.code === "files_r2:unsafe_content_type"
    );

    assert.equal(h.puts.length, 0);
    assert.equal(h.writes.length, 0);
  }
});

test("existing configured file-size limit is preserved", async () => {
  const h = contentHarness();

  await assert.rejects(
    h.upload("application/pdf", new Uint8Array(101), 100),
    error => error.code === "files_r2:file_too_large"
  );

  assert.equal(h.puts.length, 0);
});

test("valid binary upload preserves existing object key", async () => {
  const h = contentHarness();

  await h.upload(
    "application/pdf",
    new Uint8Array([37, 80, 68, 70])
  );

  assert.equal(h.puts.length, 1);

  assert.equal(
    h.puts[0].key,
    h.metadata.storage_key
  );
});

test("private file downloads disable caching and MIME sniffing", async () => {
  const h = contentHarness();

  const response = await getFileContentFromMetadata(
    h.metadata, h.env
  );

  assert.equal(response.headers.get("Cache-Control"), "private, no-store");

  assert.equal(
    response.headers.get("X-Content-Type-Options"),
    "nosniff"
  );
});

test("retired presign endpoint cannot issue read or write URLs", () => {
  const source = fs.readFileSync(
    "api/r2-presign.ts", "utf8"
  );

  const exports = {};

  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;

  vm.runInNewContext(compiled, {
    exports,
    require(name) {
      throw new Error(`Unexpected dependency: ${name}`);
    },
  });

  for (const method of ["GET", "POST", "OPTIONS"]) {
    let status;
    let body;

    const response = {
      setHeader() {},
      status(value) {
        status = value;
        return this;
      },
      json(value) {
        body = value;
        return this;
      },
    };

    exports.default({ method }, response);

    assert.equal(status, 410);
    assert.equal(body.ok, false);
    assert.equal(body.error, "r2_presign:retired");
    assert.equal(body.putUrl, undefined);
    assert.equal(body.getUrl, undefined);
  }
});

test("development bindings do not enable remote storage", () => {
  const source = fs.readFileSync(
    "wrangler.core.dev.jsonc", "utf8"
  );

  assert.doesNotMatch(source, /"remote"\s*:\s*true/);

  assert.equal(
    [...source.matchAll(/"remote"\s*:\s*false/g)].length,
    3
  );
});