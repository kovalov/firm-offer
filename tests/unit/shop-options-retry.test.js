// handleCreateOptions writes a whole option set in one D1 batch. When a ref is already
// taken, the batch fails, nothing is stored, and the handler signs the set again with new
// refs. This test uses a fake D1, so it can make the first batch fail.

import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyEnvelope } from "../../shared/offer.js";
import { handleCreateOptions } from "../../shop-server/handlers.js";

const SHOP = "https://shop.example";
const RULE = { express: { daysDelta: -2, priceDeltaMinor: 2000 }, economy: { daysDelta: 5, priceDeltaMinor: -1500 } };
const ROW = {
  id: "sx-200",
  title: "Sonar SX-200",
  price_minor: 18900,
  stock: 4,
  delivery_days: JSON.stringify({ Kyiv: 1, Lviv: 2, Odesa: 2, Warsaw: 4, Berlin: 5 }),
  alternative_id: null,
};

async function newKey() {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return { jwk, keys: { keys: [{ kid: "k1", kty: "OKP", crv: "Ed25519", x: jwk.x }] } };
}

/**
 * A fake D1 database. The item query gives ROW. Each batch call is recorded. The first
 * failures batch calls throw the error that D1 gives for a taken primary key.
 */
function fakeDb(failures) {
  const batches = [];
  return {
    batches,
    prepare(sql) {
      return {
        bind(...values) {
          return { sql, values, first: async () => (sql.includes("FROM items") ? ROW : null) };
        },
      };
    },
    async batch(statements) {
      batches.push(statements);
      if (batches.length <= failures) throw new Error("D1_ERROR: UNIQUE constraint failed: offers.ref: SQLITE_CONSTRAINT");
      return statements.map(() => ({ meta: { changes: 1 } }));
    },
  };
}

function request() {
  return new Request(`${SHOP}/api/offer-options`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ item_id: "sx-200", city: "Warsaw" }),
  });
}

test("a taken ref makes the handler sign the whole set again with new refs", async () => {
  const { jwk, keys } = await newKey();
  const DB = fakeDb(1);
  const now = new Date("2027-01-10T10:00:00.000Z");
  const response = await handleCreateOptions(request(), { DB, OFFER_SIGNING_JWK: JSON.stringify(jwk), SHOP_ORIGIN: SHOP }, now, RULE);

  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.count, 3);
  assert.equal(DB.batches.length, 2);
  const refsOf = (batch) => batch.map((statement) => statement.values[0]);
  const [first, second] = DB.batches.map(refsOf);
  assert.equal(first.filter((ref) => second.includes(ref)).length, 0, "the second batch uses new refs only");
  assert.ok(second.includes(body.ref));

  // The stored envelopes of the second batch are a valid set with the new standard ref.
  for (const statement of DB.batches[1]) {
    const envelope = JSON.parse(statement.values[1]);
    const result = await verifyEnvelope(envelope, { expectedShop: SHOP, keys, now });
    assert.equal(result.state, "confirmed");
    assert.equal(result.statement.set, body.ref);
  }
});

test("an error that is not a taken ref is not retried", async () => {
  const { jwk } = await newKey();
  const DB = fakeDb(0);
  DB.batch = async () => {
    throw new Error("D1_ERROR: database is locked");
  };
  await assert.rejects(
    handleCreateOptions(request(), { DB, OFFER_SIGNING_JWK: JSON.stringify(jwk), SHOP_ORIGIN: SHOP }, new Date(), RULE),
    /database is locked/,
  );
});
