// The shop code finds the item for website_request_offer, so the agent does not need a catalog
// step first. It takes an item only when the name is exact. Else the agent gets the items.
import test from "node:test";
import assert from "node:assert/strict";
import { itemByName } from "../../shop-site/signing/item-name.js";

const ITEMS = [
  { id: "halo-h3", title: "Halo H3" },
  { id: "halo-earbuds-go", title: "Halo Earbuds Go" },
  { id: "sx-200", title: "Sonar SX-200" },
  { id: "echo-mini", title: "Echo Mini (demo: last unit)" },
];

test("an exact title or id finds the item, in any case and with any marks", () => {
  for (const [product, id] of [["Halo H3", "halo-h3"], ["halo  h3", "halo-h3"], ["Sonar SX200", "sx-200"], ["sx-200", "sx-200"]]) {
    assert.equal(itemByName(ITEMS, product)?.id, id, product);
  }
});

test("a title matches without its note in parentheses", () => {
  assert.equal(itemByName(ITEMS, "Echo Mini")?.id, "echo-mini");
  assert.equal(itemByName(ITEMS, "Echo Mini (demo: last unit)")?.id, "echo-mini");
});

test("another model, a part of a name and an empty name find no item", () => {
  for (const product of ["Halo H3 Pro", "Halo H3+", "Halo", "Halo H3 headphones", "H3", "", "()", "-"]) {
    assert.equal(itemByName(ITEMS, product), null, product);
  }
});

test("a name that two items have finds no item", () => {
  const twice = [{ id: "a", title: "Echo Mini (black)" }, { id: "b", title: "Echo Mini (white)" }];
  assert.equal(itemByName(twice, "Echo Mini"), null);
  assert.equal(itemByName(twice, "Echo Mini (white)")?.id, "b");
});
