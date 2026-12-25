// The check of a shop for its owner (shared/shop-check.js), with a shop in memory.

import assert from "node:assert/strict";
import { before, test } from "node:test";
import { signStatement } from "../../shared/offer.js";
import { canonicalJson } from "../../shared/canonical-json.js";
import { MAX_ENVELOPE_BYTES, STEPS, checkShop, parseShopAddress } from "../../shared/shop-check.js";

const SHOP = "https://shop.example";
const NOW = new Date("2026-12-22T10:05:00.000Z");
const REFS = ["7KQ2MXRA", "8KQ2MXRA", "9KQ2MXRA", "2KQ2MXRA"];

let pair;
let otherPair;

async function makeKeyPair() {
  const { privateKey, publicKey } = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const { x } = await crypto.subtle.exportKey("jwk", publicKey);
  return { privateKey, privateJwk: await crypto.subtle.exportKey("jwk", privateKey), publicJwk: { kid: "k1", kty: "OKP", crv: "Ed25519", x } };
}

before(async () => {
  [pair, otherPair] = await Promise.all([makeKeyPair(), makeKeyPair()]);
});

const read = (name, extra = {}) => ({ name, effect: "read", availability: "bridge", ...extra });

function defaultCatalog() {
  return [
    read("find_items"),
    read("request_offer", { inputSchema: { properties: { city: { enum: ["Lviv", "Kyiv"] } } } }),
    read("get_offer"),
    { name: "reserve_offer", effect: "write", availability: "top-level" },
  ];
}

/**
 * A shop in memory. change edits the statement before the signature. Each action can be replaced.
 */
function shop({ items = [{ id: "sx-200", title: "Sonar SX-200", stock: 3 }], catalog = defaultCatalog(), change = {}, actions = {}, privateJwk, file, bridgeDown = false } = {}) {
  const calls = [];
  const offers = new Map();
  let closed = 0;
  const known = {
    find_items: async () => ({ items: items.map(({ id, title }) => ({ id, title })) }),
    request_offer: async ({ product, city }) => {
      const item = items.find((entry) => entry.title === product);
      if (!item) return items.length ? { kind: "near_items", items } : { ok: false, reason: "No item matches." };
      const ref = REFS[offers.size];
      const inStock = item.stock > 0;
      const statement = {
        v: 1, kind: inStock ? "offer" : "out_of_stock", ref, shop: SHOP, item: { id: item.id, title: item.title },
        price: inStock ? { amount_minor: 18900, currency: "EUR" } : null, city, delivery_date: inStock ? "2026-12-24" : null,
        issued_at: "2026-12-22T10:05:00.000Z", expires_at: "2026-12-22T10:35:00.000Z", alternative: null, ...change,
      };
      offers.set(ref, await signStatement(statement, privateJwk ?? pair.privateJwk, "k1"));
      return { ref, kind: statement.kind };
    },
    get_offer: async ({ ref }) => offers.get(ref) ?? { found: false },
    ...actions,
  };
  return {
    calls,
    offers,
    closed: () => closed,
    options: {
      now: () => NOW,
      readKeyFile: async () => file ?? { status: 200, redirected: false, text: JSON.stringify({ keys: [pair.publicJwk] }) },
      openBridge: async () => {
        if (bridgeDown) throw new Error("no answer");
        return {
          catalog: async () => catalog,
          call: async (name, args) => {
            calls.push([name, args]);
            return known[name](args);
          },
          close: () => { closed += 1; },
        };
      },
    },
  };
}

const states = (result) => Object.fromEntries(STEPS.map((id) => [id, result.steps[id].state]));
const keyFile = (value, extra = {}) => ({ status: 200, redirected: false, text: typeof value === "string" ? value : JSON.stringify(value), ...extra });

test("a shop address is read as an origin", () => {
  for (const text of ["https://shop.example", " https://shop.example/ ", "shop.example", "SHOP.example/catalog?x=1#y", "https://shop.example/a/b"]) {
    assert.equal(parseShopAddress(text), SHOP, text);
  }
  assert.equal(parseShopAddress("shop.example:8443"), "https://shop.example:8443");
});

test("a text that is not the address of an https shop is refused", () => {
  const bad = ["", "  ", "http://shop.example", "ftp://shop.example", "javascript:alert(1)", "https://user:pw@shop.example", "https://shop\n.evil.example", "https://shop\u3002example", "https://shop\u200b.example", "two words", null, 7];
  for (const text of bad) assert.equal(parseShopAddress(text), null, JSON.stringify(text));
  assert.equal(parseShopAddress("http://127.0.0.1:8791"), null);
  assert.equal(parseShopAddress("http://127.0.0.1:8791/", { allowLocalHttp: true }), "http://127.0.0.1:8791");
  assert.equal(parseShopAddress("http://shop.example", { allowLocalHttp: true }), null);
});

test("a shop that follows the kit is ready, and the check calls only read actions", async () => {
  const { calls, closed, options } = shop();
  const seen = [];
  const result = await checkShop(SHOP, { ...options, onStep: (id) => seen.push(id) });
  assert.equal(result.ready, true);
  assert.deepEqual(states(result), { key: "pass", bridge: "pass", actions: "pass", offer: "pass", signature: "pass" });
  assert.equal(result.statement.item.title, "Sonar SX-200");
  assert.equal(result.ref, REFS[0]);
  assert.deepEqual(calls, [["find_items", { query: "" }], ["request_offer", { product: "Sonar SX-200", city: "Lviv" }], ["get_offer", { ref: REFS[0] }]]);
  assert.equal(closed(), 1);
  assert.deepEqual([...seen].sort(), [...STEPS].sort());
});

test("the owner can name the item and the city, and a near name gives the shop's own item", async () => {
  const { calls, options } = shop();
  const result = await checkShop(SHOP, { ...options, product: " Sonar ", city: "Kyiv" });
  assert.equal(result.ready, true);
  assert.deepEqual(calls.map(([name, args]) => [name, args.product]), [["request_offer", "Sonar"], ["request_offer", "Sonar SX-200"], ["get_offer", undefined]]);
  assert.equal(result.statement.city, "Kyiv");
});

test("an item out of stock makes the check try the next items, at most three", async () => {
  const item = (n, stock) => ({ id: `item-${n}`, title: `Item ${n}`, stock });
  const second = shop({ items: [item(1, 0), item(2, 5), item(3, 5)] });
  const result = await checkShop(SHOP, second.options);
  assert.equal(result.steps.signature.code, "signature_ok");
  assert.equal(second.offers.size, 2);

  const none = shop({ items: [item(1, 0), item(2, 0), item(3, 0), item(4, 5)] });
  const empty = await checkShop(SHOP, none.options);
  assert.equal(none.offers.size, 3);
  assert.equal(empty.steps.signature.code, "signature_out_of_stock");
  assert.equal(empty.ready, true);
});

test("a fault after a signed out-of-stock answer keeps the signed answer", async () => {
  const world = shop({ items: [{ id: "a", title: "Alpha", stock: 0 }, { id: "b", title: "Beta", stock: 1 }] });
  const { openBridge } = world.options;
  world.options.openBridge = async () => {
    const bridge = await openBridge();
    return { ...bridge, call: (name, args) => (args.product === "Beta" ? Promise.reject(new Error("429")) : bridge.call(name, args)) };
  };
  assert.equal((await checkShop(SHOP, world.options)).steps.signature.code, "signature_out_of_stock");
});

test("each fault of the key file has its own reason, and the other steps still run", async () => {
  const cases = [
    [{ failure: "unreachable" }, "key_unreachable"],
    [{ failure: "blocked" }, "key_blocked"],
    [keyFile("", { status: 404 }), "key_status"],
    [keyFile(" ".repeat(20_000)), "key_too_large"],
    [keyFile("<html>"), "key_not_json"],
    [keyFile("null"), "key_not_usable"],
    [keyFile({ keys: [] }), "key_not_usable"],
    [keyFile({ keys: [{ ...pair.publicJwk, x: "AAAA" }] }), "key_not_usable"],
    [keyFile({ keys: [{ ...pair.publicJwk, kid: undefined }] }), "key_not_usable"],
    [keyFile({ keys: [{ ...pair.publicJwk, d: pair.privateJwk.d }] }), "key_private"],
  ];
  for (const [file, code] of cases) {
    const result = await checkShop(SHOP, shop({ file }).options);
    assert.equal(result.steps.key.code, code);
    assert.deepEqual(states(result), { key: "fail", bridge: "pass", actions: "pass", offer: "pass", signature: "skipped" }, code);
    assert.equal(result.ready, false);
    assert.equal(result.statement, undefined);
    assert.ok(!result.steps.key.text.includes(pair.privateJwk.d));
  }
});

test("a redirect of the key address fails the key step, but the signature is still checked", async () => {
  const result = await checkShop(SHOP, shop({ file: keyFile({ keys: [pair.publicJwk] }, { redirected: true }) }).options);
  assert.equal(result.steps.key.code, "key_redirect");
  assert.equal(result.steps.signature.state, "pass");
  assert.equal(result.ready, false);
});

test("without a bridge the check shows the key and skips the rest", async () => {
  const result = await checkShop(SHOP, shop({ bridgeDown: true }).options);
  assert.deepEqual(states(result), { key: "pass", bridge: "fail", actions: "skipped", offer: "skipped", signature: "skipped" });
});

test("missing or wrong actions are named", async () => {
  const find = await checkShop(SHOP, shop({ catalog: [read("find_items")] }).options);
  assert.match(find.steps.actions.text, /does not share request_offer and get_offer/);
  const write = await checkShop(SHOP, shop({ catalog: [{ name: "request_offer", effect: "write" }, read("get_offer")] }).options);
  assert.match(write.steps.actions.text, /^request_offer must be a read action/);
  for (const catalog of [null, "x", [null, 3]]) {
    assert.equal((await checkShop(SHOP, shop({ catalog }).options)).steps.actions.code, "actions_missing");
  }
});

test("without find_items the owner must name an item, and then the shop can be ready", async () => {
  const catalog = defaultCatalog().slice(1);
  const first = await checkShop(SHOP, shop({ catalog }).options);
  assert.equal(first.steps.actions.state, "warn");
  assert.equal(first.steps.offer.code, "offer_needs_product");
  assert.equal(first.ready, false);
  assert.equal((await checkShop(SHOP, { ...shop({ catalog }).options, product: "Sonar SX-200" })).ready, true);
});

test("a bridge that names no city asks the owner for one", async () => {
  const result = await checkShop(SHOP, shop({ catalog: [read("find_items"), read("request_offer"), read("get_offer")] }).options);
  assert.equal(result.steps.offer.code, "offer_needs_city");
});

test("each fault of the sample offer has its own reason", async () => {
  const cases = [
    [{ request_offer: async () => ({ ok: false, reason: "We deliver only to Rome." }) }, "offer_refused"],
    [{ request_offer: async () => ({ kind: "near_items", items: [] }) }, "offer_no_item"],
    [{ request_offer: async () => ({ ref: "short" }) }, "offer_no_ref"],
    [{ request_offer: async () => null }, "offer_no_ref"],
    [{ request_offer: async () => { throw new Error("The shop server answered 500."); } }, "action_error"],
    [{ get_offer: async () => ({ found: false }) }, "offer_not_found"],
    [{ get_offer: async () => ({ price: 1 }) }, "offer_not_envelope"],
  ];
  for (const [actions, code] of cases) {
    const world = shop({ actions });
    const result = await checkShop(SHOP, world.options);
    assert.equal(result.steps.offer.code, code);
    assert.equal(result.steps.signature.state, "skipped");
    assert.equal(result.ready, false);
    assert.equal(world.closed(), 1);
  }
});

test("each fault of the signature has its own reason", async () => {
  // Sign any statement with the shop's key, also one that signStatement refuses.
  const signRaw = async (statement) => {
    const bytes = await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, new TextEncoder().encode(canonicalJson(statement)));
    return { statement, signature: Buffer.from(bytes).toString("base64url"), kid: "k1" };
  };
  const answer = (edit) => {
    const world = shop();
    const { openBridge } = world.options;
    world.options.openBridge = async () => {
      const bridge = await openBridge();
      return { ...bridge, call: async (name, args) => (name === "get_offer" ? edit(structuredClone(await bridge.call(name, args))) : bridge.call(name, args)) };
    };
    return world;
  };
  const cases = [
    [shop({ privateJwk: otherPair.privateJwk }), "signature_wrong"],
    [answer((envelope) => ({ ...envelope, signature: "x" })), "signature_wrong"],
    [answer((envelope) => { envelope.statement.price.amount_minor = 1; return envelope; }), "signature_wrong"],
    [answer((envelope) => signRaw({ ...envelope.statement, price: "189.00" })), "signature_statement"],
    [answer((envelope) => ({ ...envelope, kid: "k9" })), "signature_kid"],
    [shop({ change: { shop: "https://other.example" } }), "signature_shop"],
    [shop({ change: { expires_at: "2026-12-22T10:05:00.000Z", issued_at: "2026-12-22T09:05:00.000Z" } }), "signature_expired"],
    [shop({ change: { issued_at: "2027-12-22T09:05:00.000Z", expires_at: "2027-12-22T09:35:00.000Z" } }), "signature_future"],
    [shop({ change: { ref: "ZZZZZZZZ" } }), "signature_ref"],
    [shop({ change: { city: "Warsaw" } }), "signature_city"],
    [shop({ change: { item: { id: "x", title: "Halo H3" } } }), "signature_item"],
  ];
  for (const [world, code] of cases) {
    const result = await checkShop(SHOP, world.options);
    assert.equal(result.steps.signature.code, code);
    assert.equal(result.steps.signature.state, "fail");
    assert.equal(result.ready, false);
    assert.equal(result.statement, undefined, code);
  }
});

test("a long text of the shop is cut to one short line", async () => {
  const actions = { request_offer: async () => ({ ok: false, reason: `a\n\nb${"x".repeat(5000)}` }) };
  const { text } = (await checkShop(SHOP, shop({ actions }).options)).steps.offer;
  assert.ok(text.length < 500);
  assert.match(text, /"a bx/);
});

test("an offer that promises a delivery before the offer is a fault", async () => {
  const result = await checkShop(SHOP, shop({ change: { delivery_date: "2026-01-12" } }).options);
  assert.equal(result.steps.signature.code, "signature_delivery");
  assert.equal(result.ready, false);
});

test("an offer in another currency is a warning: this site compares only prices in EUR", async () => {
  const result = await checkShop(SHOP, shop({ change: { price: { amount_minor: 18900, currency: "USD" } } }).options);
  assert.equal(result.steps.signature.state, "warn");
  assert.equal(result.steps.signature.code, "signature_currency");
  assert.doesNotMatch(result.steps.signature.text, /as Confirmed/);
  assert.equal(result.ready, true);
});

test("an offer over the size limit of OFFER.md is a fault, and the size counts bytes", async () => {
  const size = (envelope) => new TextEncoder().encode(JSON.stringify(envelope)).length;
  const base = shop({ change: { terms_text: "" } });
  await checkShop(SHOP, base.options);
  const room = MAX_ENVELOPE_BYTES - size([...base.offers.values()][0]);
  for (const [terms_text, code] of [["x".repeat(room), "signature_ok"], ["x".repeat(room + 1), "signature_too_large"], ["\u20ac".repeat(Math.ceil((room + 1) / 3)), "signature_too_large"]]) {
    const result = await checkShop(SHOP, shop({ change: { terms_text } }).options);
    assert.equal(result.steps.signature.code, code);
  }
  assert.equal(MAX_ENVELOPE_BYTES, 6 * 1024);
});
