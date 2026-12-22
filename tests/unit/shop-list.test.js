// The MCP tool list_shops must give the shops of the comparison site for its environment.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { listedShops } from "../../worker/src/shop-list.js";

const PRODUCTION = [
  { name: "Volta Audio", origin: "https://voltaudio-shop.pages.dev", signs_offers: true },
  { name: "Northbeam Electronics", origin: "https://northbeam-electronics.pages.dev", signs_offers: true },
  { name: "Corner Gadget", origin: "https://cornergadget-shop.pages.dev", signs_offers: false },
];

test("the PUBLIC_ORIGIN of wrangler.toml gives the production shops", () => {
  const toml = readFileSync(new URL("../../worker/wrangler.toml", import.meta.url), "utf8");
  const origin = toml.match(/^PUBLIC_ORIGIN\s*=\s*"(.*)"\s*$/m)?.[1];
  assert.equal(origin, "https://firm-offer.pages.dev");
  assert.deepEqual(listedShops({ PUBLIC_ORIGIN: origin }), PRODUCTION);
});

test("the local comparison site gives the local shops", () => {
  assert.deepEqual(
    listedShops({ PUBLIC_ORIGIN: "http://localhost:8788" }).map((shop) => shop.origin),
    ["http://127.0.0.1:8791", "http://127.0.0.1:8792", "http://127.0.0.1:8793"],
  );
});

test("an unknown or missing PUBLIC_ORIGIN gives the production shops", () => {
  assert.deepEqual(listedShops({ PUBLIC_ORIGIN: "https://preview.example" }), PRODUCTION);
  assert.deepEqual(listedShops({}), PRODUCTION);
});
