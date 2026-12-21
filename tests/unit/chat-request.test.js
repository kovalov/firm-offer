import test from "node:test";
import assert from "node:assert/strict";
import { asksForOptions, namesShop, sameOffers } from "../../sites/compare/src/chat-request.js";

const SHOPS = [{ name: "Volta Audio" }, { name: "Northbeam Electronics" }, { name: "Corner Gadget" }];
const A = "https://a.example";
const B = "https://b.example";
const offer = (id, city = "Kyiv") => ({ state: "confirmed", statement: { item: { id }, city } });
const none = { state: "unconfirmed", reason: "no_offer_ref" };

test("only a text with delivery options asks for round 2", () => {
  for (const text of ["Ask for delivery options for Halo H3", "any Delivery  Option?"]) assert.equal(asksForOptions(text), true, text);
  for (const text of ["Find firm offers for Halo H3 delivered to Kyiv", "What are my options?", "", null]) assert.equal(asksForOptions(text), false, String(text));
});

test("a text names a shop by the first word of its name", () => {
  for (const text of ["Halo H3 at Volta Audio", "ask northbeam only", "Corner?"]) assert.equal(namesShop(text, SHOPS), true, text);
  for (const text of ["Halo H3 to Kyiv", "Voltage converter", "", null]) assert.equal(namesShop(text, SHOPS), false, String(text));
});

test("rows belong to the shown table when the item and the city are the same", () => {
  const shown = new Map([[A, offer("halo-h3")], [B, none]]);
  assert.equal(sameOffers(shown, new Map([[A, offer("halo-h3")], [B, offer("halo-h3")]])), true);
  assert.equal(sameOffers(shown, new Map([[A, offer("sx-200")]])), false);
  assert.equal(sameOffers(shown, new Map([[A, offer("halo-h3", "Lviv")]])), false);
  // Nothing shows that this offer is for the same item.
  assert.equal(sameOffers(shown, new Map([[B, offer("sx-200")]])), false);
});

test("an expired row still names its item, an empty table has none, and rows without an offer keep the table", () => {
  const expired = new Map([[A, { state: "unconfirmed", reason: "expired", item: { id: "halo-h3" }, city: "Kyiv" }]]);
  assert.equal(sameOffers(expired, new Map([[A, offer("halo-h3")]])), true);
  assert.equal(sameOffers(new Map(), new Map([[A, offer("halo-h3")]])), false);
  assert.equal(sameOffers(expired, new Map([[A, none]])), true);
});
