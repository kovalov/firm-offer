// The seed SQL of a signing shop, run on an in-memory SQLite database (the D1 dialect).

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { seedSql } from "../../scripts/shop-db.mjs";

const DAYS = { Kyiv: 1, Lviv: 2, Odesa: 2, Warsaw: 4, Berlin: 5 };

function catalog() {
  return [
    { id: "a-1", title: "Item A", price_minor: 1000, stock: 3, delivery_days: { ...DAYS }, alternative_id: null },
    { id: "b-2", title: "Item B", price_minor: 2000, stock: 0, delivery_days: { ...DAYS }, alternative_id: "a-1" },
  ];
}

function items(db) {
  return db.prepare("SELECT id, title, price_minor, stock, delivery_days, alternative_id FROM items ORDER BY id").all()
    .map((row) => ({ ...row }));
}

test("the seed creates the tables and adds each catalog item", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(await seedSql(catalog()));
  assert.deepEqual(items(db).map((row) => [row.id, row.stock]), [["a-1", 3], ["b-2", 0]]);
});

test("running the seed again changes nothing", async () => {
  const db = new DatabaseSync(":memory:");
  const sql = await seedSql(catalog());
  db.exec(sql);
  const first = items(db);
  db.exec(sql);
  assert.deepEqual(items(db), first);
});

test("the seed keeps the live stock but applies changed titles, prices, days and alternatives", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(await seedSql(catalog()));
  db.exec("UPDATE items SET stock = 1 WHERE id = 'a-1'");
  const changed = catalog();
  changed[0].title = "Item A2";
  changed[0].price_minor = 1500;
  changed[0].delivery_days.Kyiv = 3;
  changed[1].alternative_id = null;
  db.exec(await seedSql(changed));
  const [a, b] = items(db);
  assert.equal(a.stock, 1, "live stock stays");
  assert.equal(a.title, "Item A2");
  assert.equal(a.price_minor, 1500);
  assert.equal(JSON.parse(a.delivery_days).Kyiv, 3);
  assert.equal(b.alternative_id, null);
});

test("the seed removes an item that is no longer in the catalog", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(await seedSql(catalog()));
  db.exec(await seedSql([{ ...catalog()[0] }]));
  assert.deepEqual(items(db).map((row) => row.id), ["a-1"]);
});

test("the seed refuses a catalog with a bad item", async () => {
  const bad = catalog();
  delete bad[0].delivery_days.Berlin;
  await assert.rejects(seedSql(bad), /delivery_days\.Berlin/);
  const unknownAlternative = catalog();
  unknownAlternative[1].alternative_id = "no-such-item";
  await assert.rejects(seedSql(unknownAlternative), /alternative_id/);
});
