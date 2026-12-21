import test from "node:test";
import assert from "node:assert/strict";
import { addUnaskedShops } from "../../sites/compare/src/unasked-shops.js";

const A = { id: "a", name: "Shop A", origin: "https://a.example" };
const B = { id: "b", name: "Shop B", origin: "https://b.example" };
const C = { id: "c", name: "Shop C", origin: "https://c.example" };
const map = (...rows) => new Map(rows.map((row) => [row.shop.origin, row]));

test("a listed shop without a row becomes unconfirmed with the reason not_asked", () => {
  const rows = map({ shop: B, state: "confirmed", ref: "ABCDEFGH" });
  const full = addUnaskedShops(rows, [A, B]);
  assert.deepEqual(full.get(A.origin), { shop: A, state: "unconfirmed", reason: "not_asked" });
  assert.equal(full.get(B.origin), rows.get(B.origin));
  assert.equal(rows.size, 1, "the input does not change");
});

test("the rows follow the order of the shop list", () => {
  const full = addUnaskedShops(map({ shop: C, state: "confirmed" }, { shop: A, state: "confirmed" }), [A, B, C]);
  assert.deepEqual([...full.keys()], [A.origin, B.origin, C.origin]);
});

test("a row that exists keeps its own reason", () => {
  for (const reason of ["consent_declined", "skipped_by_runtime", "shop_unreachable", "no_offer_ref"]) {
    assert.equal(addUnaskedShops(map({ shop: A, state: "unconfirmed", reason }), [A]).get(A.origin).reason, reason);
  }
});

test("a shop with expected false gets no row, but keeps a row that it has", () => {
  const optional = { ...B, expected: false };
  assert.deepEqual([...addUnaskedShops(map({ shop: A, state: "confirmed" }), [A, optional]).keys()], [A.origin]);
  assert.equal(addUnaskedShops(map({ shop: optional, state: "confirmed" }), [A, optional]).size, 2);
});

test("a message that asked no shop gets no rows", () => {
  assert.equal(addUnaskedShops(new Map(), [A, B]).size, 0);
});
