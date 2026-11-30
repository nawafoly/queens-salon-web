import test from "node:test";
import assert from "node:assert/strict";
import { sqliteD1 } from "./test-support/sqlite-d1.mjs";
import {
  listClients,
  getClientLoyaltySummary,
} from "./core/repositories/clients.js";

function fixture(t) {
  const db = sqliteD1();
  t.after(() => db.database.close());

  db.database.exec(`
    CREATE TABLE clients (
      id TEXT,
      salon_id TEXT,
      name TEXT,
      email TEXT,
      firebase_uid TEXT,
      phone_normalized TEXT,
      canonical_client_id TEXT,
      vip INTEGER DEFAULT 0,
      status TEXT DEFAULT 'active',
      created_at TEXT,
      updated_at TEXT,
      PRIMARY KEY (salon_id,id)
    );

    CREATE TABLE bookings (
      id TEXT,
      salon_id TEXT,
      client_id TEXT,
      total_halalas INTEGER,
      status TEXT,
      deleted_at TEXT,
      completed_at TEXT,
      updated_at TEXT,
      created_at TEXT,
      booking_date TEXT,
      start_time TEXT,
      PRIMARY KEY (salon_id,id)
    );

    CREATE TABLE refunds (
      id TEXT,
      salon_id TEXT,
      booking_id TEXT,
      amount_halalas INTEGER,
      status TEXT,
      PRIMARY KEY (salon_id,id)
    );

    CREATE TABLE loyalty_point_transactions (
      id TEXT,
      salon_id TEXT,
      client_id TEXT,
      type TEXT,
      points INTEGER,
      PRIMARY KEY (salon_id,id)
    );
  `);

  const insert = db.database.prepare(`
    INSERT INTO clients
      (id,salon_id,name,canonical_client_id,vip,created_at,updated_at)
    VALUES (?,?,?,?,?,'2026-01-01','2026-01-01')
  `);

  for (let i=0;i<520;i++) {
    const id = `client-${String(i).padStart(4,"0")}`;
    insert.run(id,"main",`Client ${i}`,id,0);
  }

  insert.run("a-old","main","Rare Search","a-old",1);
  insert.run("a-old","other","Rare Search","a-old",1);

  db.database.exec(`
    INSERT INTO bookings
      (id,salon_id,client_id,total_halalas,status,completed_at)
    VALUES
      ('booking-a','main','a-old',10000,'completed','2026-01-10'),
      ('booking-a','other','a-old',90000,'completed','2026-01-10'),
      ('booking-cancelled','main','a-old',50000,'cancelled',NULL),
      ('booking-other-client','main','client-0519',30000,'completed','2026-01-10');

    INSERT INTO bookings
      (id,salon_id,client_id,total_halalas,status,deleted_at)
    VALUES
      ('deleted','main','a-old',80000,'completed','2026-01-11');

    INSERT INTO refunds VALUES
      ('refund-a','main','booking-a',2500,'completed'),
      ('refund-b','other','booking-a',10000,'completed'),
      ('refund-void','main','booking-a',5000,'voided');

    INSERT INTO loyalty_point_transactions VALUES
      ('manual-a','main','a-old','adjustment',10),
      ('redeem-a','main','a-old','redeem',-5),
      ('manual-other','other','a-old','adjustment',1000),
      ('old-earn','main','a-old','earn',100),
      ('old-refund','main','a-old','refund',-25);
  `);

  return db;
}

function snapshot(db) {
  return Object.fromEntries(
    [
      "clients",
      "bookings",
      "refunds",
      "loyalty_point_transactions",
    ].map(table => [
      table,
      db.database.prepare(
        `SELECT * FROM ${table} ORDER BY salon_id,id`
      ).all()
    ])
  );
}

test("loyalty search executes before the bounded client page", async t => {
  const db = fixture(t);

  const first = await listClients(db,"main",{
    includeLoyalty:true,
  });

  assert.equal(first.length,500);
  assert.ok(!first.some(row=>row.id==="a-old"));

  const search = await listClients(db,"main",{
    includeLoyalty:true,
    search:"Rare Search",
    limit:1,
  });

  assert.equal(search.length,1);
  assert.equal(search[0].id,"a-old");
  assert.equal(search[0].salon_id,"main");
});

test("loyalty pagination uses deterministic ordering without duplicates", async t => {
  const db = fixture(t);

  const first = await listClients(db,"main",{
    includeLoyalty:true,
    limit:500,
    offset:0,
  });

  const second = await listClients(db,"main",{
    includeLoyalty:true,
    limit:500,
    offset:500,
  });

  assert.equal(first.length,500);
  assert.equal(second.length,21);

  assert.equal(
    new Set([...first,...second].map(row=>row.id)).size,
    521
  );
});

test("loyalty page honors the maximum limit and complete VIP filters", async t => {
  const db = fixture(t);

  const bounded = await listClients(db,"main",{
    includeLoyalty:true,
    limit:10000,
  });

  assert.equal(bounded.length,500);

  const vip = await listClients(db,"main",{
    includeLoyalty:true,
    segment:"vip",
    search:"Rare Search",
    source:"combined",
    limit:1,
  });

  assert.equal(vip.length,1);
  assert.equal(vip[0].id,"a-old");

  const excluded = await listClients(db,"main",{
    includeLoyalty:true,
    segment:"without-bookings",
    search:"Rare Search",
  });

  assert.deepEqual(excluded,[]);
});

test("loyalty excludes cross-tenant, cancelled and deleted financial history", async t => {
  const db = fixture(t);
  const before = snapshot(db);

  const rows = await listClients(db,"main",{
    includeLoyalty:true,
    search:"Rare Search",
  });

  assert.equal(rows.length,1);

  const row = rows[0];

  assert.equal(row.loyalty_earned,100);
  assert.equal(row.loyalty_reversed,25);
  assert.equal(row.loyalty_used,5);
  assert.equal(row.loyalty_balance,80);

  assert.deepEqual(snapshot(db),before);
});

test("full-salon loyalty summary is independent of the page limit", async t => {
  const db = fixture(t);
  const before = snapshot(db);

  const summary = await getClientLoyaltySummary(db,"main");

  assert.deepEqual(summary,{
    totalClients:521,
    vipCount:1,
    activeLoyaltyCount:2,
    totalPoints:380,
  });

  assert.deepEqual(snapshot(db),before);
});

test("plain client directory preserves the same canonical search", async t => {
  const db = fixture(t);

  const rows = await listClients(db,"main",{
    search:"Rare Search",
    segment:"vip",
    limit:1,
  });

  assert.equal(rows.length,1);
  assert.equal(rows[0].id,"a-old");
  assert.equal(rows[0].salon_id,"main");
});

test("refund reversal is capped by earned points", async t => {
  const db = fixture(t);

  db.database.exec(`
    INSERT INTO refunds VALUES
      ('extra-refund','main','booking-a',50000,'completed')
  `);

  const rows = await listClients(db,"main",{
    includeLoyalty:true,
    search:"Rare Search",
  });

  assert.equal(rows.length,1);
  assert.equal(rows[0].loyalty_earned,100);
  assert.equal(rows[0].loyalty_reversed,100);
  assert.equal(rows[0].loyalty_balance,5);
});