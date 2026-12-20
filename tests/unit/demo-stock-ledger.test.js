// The shop server sends each stock change of a demo item to the public ledger, also when the
// visitor closes the connection before the answer (shop-server/handlers.js, handleDemoStock).
// On Cloudflare only work given to waitUntil goes on after that. No local server shows it,
// so this test gives the route a small context and looks at what it registers.

import assert from "node:assert/strict";
import { test } from "node:test";
import { newSigningJwk } from "../../scripts/gen-shop-key.mjs";
import { routeApi } from "../../shop-server/handlers.js";

function request() {
  return new Request("https://shop.example/api/demo/stock", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ item_id: "echo-mini", stock: 1 }),
  });
}

test("the ledger call of a stock change is registered with waitUntil before the ledger answers", async () => {
  const statement = { bind: () => statement };
  const registered = [];
  let answerLedger;
  let ledgerAsked;
  const asked = new Promise((resolve) => (ledgerAsked = resolve));
  const env = {
    SHOP_ORIGIN: "https://shop.example",
    OFFER_SIGNING_JWK: JSON.stringify(await newSigningJwk()),
    DB: { prepare: () => statement, batch: async () => [{ meta: { changes: 1 } }, { meta: { changes: 1 } }] },
    LEDGER: {
      fetch: () => {
        ledgerAsked();
        return new Promise((resolve) => (answerLedger = () => resolve(Response.json({ seq: 7 }, { status: 201 }))));
      },
    },
  };
  const response = routeApi(request(), env, { demoItems: ["echo-mini"], waitUntil: (promise) => registered.push(promise) });
  await asked;
  assert.equal(registered.length, 1);
  answerLedger();
  assert.deepEqual(await registered[0], { recorded: true, seq: 7 });
  assert.deepEqual((await (await response).json()).ledger, { recorded: true, seq: 7 });
});

test("a ledger Worker from before this route makes the change unrecorded, and the change still works", async () => {
  const statement = { bind: () => statement };
  const env = {
    SHOP_ORIGIN: "https://shop.example",
    OFFER_SIGNING_JWK: JSON.stringify(await newSigningJwk()),
    DB: { prepare: () => statement, batch: async () => [{ meta: { changes: 1 } }, { meta: { changes: 1 } }] },
    LEDGER: { fetch: async () => Response.json({ error: "not_found" }, { status: 404 }) },
  };
  const response = await routeApi(request(), env, { demoItems: ["echo-mini"], waitUntil: () => {} });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).ledger, { recorded: false, error: "not_found" });
});
