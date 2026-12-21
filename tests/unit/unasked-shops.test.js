import test from "node:test";
import assert from "node:assert/strict";
import { addUnaskedShops, askedRows, withAskedLater } from "../../sites/compare/src/unasked-shops.js";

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

test("a later round replaces only the not_asked rows, and keeps the order", () => {
  const notAsked = (shop) => ({ shop, state: "unconfirmed", reason: "not_asked" });
  const first = map({ shop: A, state: "confirmed", ref: "ABCDEFGH" }, notAsked(B), notAsked(C));
  const later = map({ shop: B, state: "out_of_stock" }, { shop: A, state: "unconfirmed", reason: "consent_declined" });
  const merged = withAskedLater(first, later);
  assert.deepEqual([...merged.keys()], [A.origin, B.origin, C.origin]);
  assert.equal(merged.get(A.origin), first.get(A.origin));
  assert.equal(merged.get(B.origin), later.get(B.origin));
  assert.equal(merged.get(C.origin).reason, "not_asked");
  assert.equal(first.get(B.origin).reason, "not_asked", "the input does not change");
});

test("askedRows leaves out only the not_asked rows", () => {
  const rows = [{ reason: "not_asked" }, { reason: "no_offer_ref" }, { state: "confirmed" }];
  assert.deepEqual(askedRows(rows), rows.slice(1));
});
