import test from "node:test";
import assert from "node:assert/strict";
import { sqliteD1 } from "./test-support/sqlite-d1.mjs";
import { dbBatch } from "./core/d1.js";

function fixture(t) {
  const db = sqliteD1();
  t.after(() => db.database.close());

  db.database.exec(`
    CREATE TABLE items (
      id TEXT PRIMARY KEY,
      staff_id TEXT NOT NULL
    );

    CREATE TABLE locks (
      id TEXT PRIMARY KEY,
      staff_id TEXT NOT NULL
    );

    CREATE TABLE audit (
      id INTEGER PRIMARY KEY,
      description TEXT
    );

    CREATE TABLE jobs (
      id INTEGER PRIMARY KEY,
      generation INTEGER
    );

    INSERT INTO items VALUES ('item','old');

    INSERT INTO locks VALUES
      ('slot1','old'),('slot2','old');

    CREATE TRIGGER item_changed
    AFTER UPDATE ON items
    BEGIN
      INSERT INTO jobs(generation) VALUES (1);
      INSERT INTO jobs(generation) VALUES (2);
    END;
  `);

  return db;
}

function guard(count) {
  return {
    sql: "SELECT CASE WHEN changes() = ? THEN 1 ELSE json_extract('INVALID_STAFF_CAS', '$.value') END AS asserted",
    params: [count],
  };
}

function snapshot(db) {
  return Object.fromEntries(
    ["items","locks","audit","jobs"].map(table => [
      table,
      db.database.prepare(`SELECT * FROM ${table} ORDER BY id`).all()
    ])
  );
}

test("SQL direct changes excludes trigger side effects", async t => {
  const db = fixture(t);

  await dbBatch(db, [
    {sql:"UPDATE items SET staff_id='new' WHERE id='item'"},
    guard(1),
    {sql:"INSERT INTO audit(description) SELECT 'changed' WHERE changes()=1"},
    guard(1),
  ]);

  const rows = snapshot(db);

  assert.equal(rows.items[0].staff_id,"new");
  assert.equal(rows.jobs.length,2);
  assert.equal(rows.audit.length,1);
});

test("stale item CAS rolls back prior lock movement", async t => {
  const db = fixture(t);
  const before = snapshot(db);

  await assert.rejects(
    dbBatch(db, [
      {sql:"UPDATE locks SET staff_id='new' WHERE staff_id='old'"},
      guard(2),
      {sql:"UPDATE items SET staff_id='new' WHERE staff_id='stale'"},
      guard(1),
      {sql:"INSERT INTO audit(description) VALUES ('changed')"},
    ]),
    /malformed JSON/i
  );

  assert.deepEqual(snapshot(db),before);
});

test("unexpected source lock count aborts whole batch", async t => {
  const db = fixture(t);
  const before = snapshot(db);

  await assert.rejects(
    dbBatch(db, [
      {sql:"UPDATE locks SET staff_id='new' WHERE id='slot1'"},
      guard(2),
      {sql:"UPDATE items SET staff_id='new' WHERE id='item'"},
      guard(1),
    ]),
    /malformed JSON/i
  );

  assert.deepEqual(snapshot(db),before);
});

test("failed later invariant rolls back item, audit and trigger jobs", async t => {
  const db = fixture(t);
  const before = snapshot(db);

  await assert.rejects(
    dbBatch(db, [
      {sql:"UPDATE items SET staff_id='new' WHERE id='item'"},
      guard(1),
      {sql:"INSERT INTO audit(description) VALUES ('changed')"},
      guard(1),
      {sql:"UPDATE locks SET staff_id='new' WHERE id='missing'"},
      guard(1),
    ]),
    /malformed JSON/i
  );

  assert.deepEqual(snapshot(db),before);
});