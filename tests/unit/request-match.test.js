// Unit tests for the rule that compares a signed offer with the buyer's form
// (shared/request-match.js).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as fc from "fast-check";
import { catalogLacks, cityInText, requestMismatch, sameName } from "../../shared/request-match.js";

const catalog = (site) => JSON.parse(readFileSync(new URL(`../../sites/shop-${site}/data/catalog.json`, import.meta.url), "utf8"));
const ITEMS = [...catalog("volta"), ...catalog("northbeam")].map(({ id, title }) => ({ id, title }));
const CITIES = ["Kyiv", "Lviv", "Odesa", "Warsaw", "Berlin"];
const SONAR = { id: "sx-200", title: "Sonar SX-200" };
const HALO = { id: "halo-h3", title: "Halo H3" };
const ECHO = { id: "echo-mini", title: "Echo Mini (demo: last unit)" };

test("an offer for another city is a city_mismatch, whatever the item is", async () => {
  assert.equal(requestMismatch({ item: SONAR, city: "Warsaw" }, { product: "Sonar SX-200", city: "Kyiv" }), "city_mismatch");
  assert.equal(requestMismatch({ item: HALO, city: "Warsaw" }, { product: "Sonar SX-200", city: "Kyiv" }), "city_mismatch");
  await fc.assert(
    fc.property(fc.constantFrom(...CITIES), fc.constantFrom(...CITIES), fc.constantFrom(...ITEMS), (signed, wanted, item) => {
      const reason = requestMismatch({ item, city: signed }, { product: item.title, city: wanted });
      assert.equal(reason, signed === wanted ? null : "city_mismatch");
    }),
  );
});

test("usual ways to write the product match the signed item", () => {
  const cases = [
    ["Sonar SX-200", SONAR], ["sonar sx200", SONAR], ["SX-200", SONAR], ["  Sonar   SX 200 ", SONAR], ["Sonar SX-200 headphones", SONAR],
    ["Halo H3", HALO], ["halo h3 wireless headphones", HALO], ["Echo Mini", ECHO], ["echo-mini", ECHO], ["Echo Mini speaker", ECHO],
    ["over-ear headphones", SONAR], ["Sonar over-ear headphones", SONAR], ["noise-cancelling headphones", SONAR],
    // The request names the full id or the full title, with more words around it.
    ["the Echo Mini please", ECHO], ["Sonar SX 200 black", SONAR], ["Halo H3, second hand", HALO],
    // General words name no model, so each item of the shop can match.
    ["wireless headphones", SONAR], ["!!!", SONAR],
  ];
  for (const [product, item] of cases) assert.equal(requestMismatch({ item, city: "Kyiv" }, { product, city: "Kyiv" }), null, product);
  for (const item of ITEMS) assert.equal(requestMismatch({ item, city: "Kyiv" }, { product: item.title, city: "Kyiv" }), null, item.title);
});

test("an offer for another item is an item_mismatch", () => {
  const cases = [
    ["Sonar SX-200", HALO], ["Halo H3", SONAR], ["Pulse Mini", ECHO], ["Echo Mini", { id: "pulse-mini", title: "Pulse Mini Speaker" }],
    ["Drift Buds 3", { id: "drift-buds-2", title: "Drift Buds 2" }], ["Pulse Max", { id: "pulse-mini", title: "Pulse Mini Speaker" }],
    // A part of a model number is another model.
    ["Sonar SX-20", SONAR], ["SX-2", SONAR], ["Sonar 00", SONAR], ["SX-2000", SONAR], ["Halo H3XL", HALO], ["Halo H3 Pro", HALO], ["Nova Pro Max", { id: "nova-pro", title: "Nova Pro" }], ["Sonar SX-200B black", SONAR],
  ];
  for (const [product, item] of cases) assert.equal(requestMismatch({ item, city: "Kyiv" }, { product, city: "Kyiv" }), "item_mismatch", product);
});

test("a plus sign right after a name is the word plus, so H3+ is another model than H3", () => {
  const plus = { id: "halo-h3-plus", title: "Halo H3+" };
  for (const product of ["Halo H3+", "halo h3+ headphones", "H3+"]) {
    assert.equal(requestMismatch({ item: HALO, city: "Kyiv" }, { product, city: "Kyiv" }), "item_mismatch", product);
    assert.equal(requestMismatch({ item: plus, city: "Kyiv" }, { product, city: "Kyiv" }), null, product);
  }
  assert.equal(requestMismatch({ item: plus, city: "Kyiv" }, { product: "Halo H3 Plus", city: "Kyiv" }), null);
  assert.equal(requestMismatch({ item: HALO, city: "Kyiv" }, { product: "Halo H3\uFF0B", city: "Kyiv" }), "item_mismatch");
  // A trade mark sign is no part of a name.
  assert.equal(requestMismatch({ item: { id: "item-7", title: "Halo\u2122 H3" }, city: "Kyiv" }, { product: "Halo H3", city: "Kyiv" }), null);
  // A plus sign with a space before it, or a letter after it, joins two things.
  assert.equal(requestMismatch({ item: HALO, city: "Kyiv" }, { product: "Halo H3+case", city: "Kyiv" }), null);
  assert.equal(requestMismatch({ item: HALO, city: "Kyiv" }, { product: "wireless+bluetooth headphones", city: "Kyiv" }), null);
  assert.equal(requestMismatch({ item: HALO, city: "Kyiv" }, { product: "Halo H3 + case", city: "Kyiv" }), null);
  assert.equal(sameName("Halo H3", "Halo H3+"), false);
  assert.equal(sameName("Halo H3 Plus", "halo-h3+"), true);
  assert.equal(catalogLacks([HALO], "Halo H3+"), true);
});

test("a title with one more model word is another model when the request already has a model word", () => {
  const max = { id: "nova-pro-max", title: "Nova Pro Max" };
  for (const product of ["Nova Pro", "Nova Pro headphones"]) {
    assert.equal(requestMismatch({ item: max, city: "Kyiv" }, { product, city: "Kyiv" }), "item_mismatch", product);
  }
  // A request without a model word, or with the full id, still finds the item.
  for (const [product, item] of [["Echo", ECHO], ["wireless headphones", ECHO], ["Nova", max], ["Nova Pro Max", max], ["nova-pro-max", max], ["Nova Pro", { id: "nova-pro", title: "Nova (Pro Max sound)" }]]) {
    assert.equal(requestMismatch({ item, city: "Kyiv" }, { product, city: "Kyiv" }), null, product);
  }
});

test("a part of the request that the page does not know is not compared", () => {
  assert.equal(requestMismatch({ item: SONAR, city: "Warsaw" }, { product: null, city: null }), null);
  assert.equal(requestMismatch({ item: SONAR, city: "Warsaw" }, { product: null, city: "Kyiv" }), "city_mismatch");
});

test("cityInText finds the one city that a chat message names", () => {
  const find = (text) => cityInText(text, CITIES);
  assert.equal(find("Find a firm offer for Halo H3 delivered to Warsaw."), "Warsaw");
  assert.equal(find("halo h3, KYIV please, to Kyiv"), "Kyiv");
  for (const text of ["Find a firm offer for Halo H3.", "Kyiv or Lviv?", "Warsaws", "", null]) assert.equal(find(text), null, String(text));
});

test("a very long title from a shop does not slow the page", () => {
  const words = Array.from({ length: 200_000 }, (_, n) => `w${n}`).join(" ");
  // NFKC makes 18 characters with spaces from one U+FDFA.
  for (const title of [words, "(".repeat(200_000), "a ".repeat(500_000), "\uFDFA".repeat(200)]) {
    const started = performance.now();
    assert.equal(requestMismatch({ item: { id: title, title }, city: "Kyiv" }, { product: "Halo H3", city: "Kyiv" }), "item_mismatch");
    assert.ok(performance.now() - started < 100);
  }
});

test("catalogLacks is true only when no item of the shop's answer is the product", () => {
  const cases = [
    ["Echo Mini", [], true], ["Echo Mini", [{ id: "pulse-mini", title: "Pulse Mini Speaker" }], true], ["Halo H3 Pro", [HALO], true],
    ["Echo Mini", [{ id: "pulse-mini", title: "Pulse Mini Speaker" }, ECHO], false], ["sonar sx200 black", [HALO, SONAR], false],
    // No word names a model, or the catalog search cannot use the word: the page does not know.
    ["wireless headphones", [], false], ["H 3", [], false], ["!!!", [], false], ["", [], false], [null, [], false],
  ];
  for (const [product, items, expected] of cases) assert.equal(catalogLacks(items, product), expected, `${product} ${JSON.stringify(items)}`);
});

test("catalogLacks is false for an answer that is not a list of items", () => {
  for (const items of [undefined, null, {}, "none", [null], [{ id: "x" }], [{ id: 1, title: "X" }]]) {
    assert.equal(catalogLacks(items, "Echo Mini"), false, JSON.stringify(items));
  }
});

test("catalogLacks never says that a shop does not sell an item of its answer", () => {
  fc.assert(
    fc.property(fc.constantFrom(...ITEMS), fc.subarray(ITEMS), (item, others) => {
      assert.equal(catalogLacks([...others, item], item.title), false);
    }),
  );
});
