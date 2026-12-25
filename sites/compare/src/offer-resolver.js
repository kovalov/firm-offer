// Find and check the offer behind each reference that the model gave to check_offers.
//
// The model carries only a short reference. The code reads the signed offer itself, with
// the read action get_offer of the shop's own bridge, and checks the signature with the
// key that the shop publishes on its own origin. The code asks only the shops that the
// buyer allowed in this message (the consent gate). It finds the shop for a reference by
// the reference: a reference counts for a shop only when the reply of that shop's agent
// in this message holds it. The shop name in the model's text is never used.

import { ActionBridgeClient } from "./runtime/action-transport.js";
import { offerFault, setMembers } from "./shared/compare.js";
import { jwkThumbprint, keyForKid } from "./shared/jwk-thumbprint.js";
import { verifyEnvelope } from "./shared/offer.js";
import { normalizeRef } from "./shared/ref.js";
import { catalogLacks, requestMismatch } from "./shared/request-match.js";

const BRIDGE_PATH = "/bridge/action-bridge.html";
const KEY_PATH = "/.well-known/firm-offer-key.json";
const READ_TIMEOUT_MS = 15_000;
// The catalog search only makes a reason more exact, so the table waits less for it.
const CATALOG_TIMEOUT_MS = 5_000;
// The longest query that find_items of the shops takes.
const MAX_QUERY_LENGTH = 200;

// The codes of a refusal ({ ok: false, code }) that the page shows as the reason of the row.
// Each one needs a text in results-table.js and explain-guard.js.
const REFUSAL_REASONS = new Set(["too_many_requests"]);

class Unreachable extends Error {}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Unreachable(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Get each valid reference from a text, one line at a time.
 */
export function refsInText(text) {
  const found = new Set();
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const ref = normalizeRef(line);
    if (ref) found.add(ref);
  }
  return found;
}

/**
 * Read the offers with these references from the bridge of one shop. shop.bridge is the path
 * of another bridge page on the shop's origin (rogue-demo.js).
 * Return a map ref -> envelope or { found: false }.
 */
export async function readOffers(shop, refs) {
  const client = new ActionBridgeClient(new URL(shop.bridge ?? BRIDGE_PATH, shop.origin).href, shop.name);
  const envelopes = new Map();
  try {
    await withTimeout(client.connect(false), READ_TIMEOUT_MS, `The bridge of ${shop.name} did not answer.`);
    for (const ref of refs) {
      const envelope = await withTimeout(
        client.request("execute", { name: "get_offer", args: { ref }, requestId: crypto.randomUUID() }),
        READ_TIMEOUT_MS,
        `${shop.name} did not answer.`,
      );
      envelopes.set(ref, envelope);
    }
  } catch (error) {
    throw new Unreachable(String(error?.message ?? error));
  } finally {
    client.dispose();
  }
  return envelopes;
}

/**
 * Ask the shop for a new signed offer with the read action request_offer of its bridge. It
 * reserves nothing. Return { ref, kind }. Throw Unreachable when the shop gave no offer code.
 */
export async function requestOffer(shop, { product, city }) {
  const client = new ActionBridgeClient(new URL(BRIDGE_PATH, shop.origin).href, shop.name);
  const ask = async () => {
    await client.connect(false);
    return client.request("execute", { name: "request_offer", args: { product, city }, requestId: crypto.randomUUID() });
  };
  try {
    const answer = await withTimeout(ask(), READ_TIMEOUT_MS, `${shop.name} did not answer.`);
    const ref = normalizeRef(`OFFER: ${answer?.ref}`);
    if (!ref) throw new Error(`${shop.name} gave no offer code.`);
    return { ref, kind: answer.kind };
  } catch (error) {
    throw new Unreachable(String(error?.message ?? error));
  } finally {
    client.dispose();
  }
}

/**
 * Read the option set of a standard offer with the read action get_offer_options of the
 * shop's own bridge. Return the list of envelopes. Return null when the shop has no set
 * for this ref, gives a wrong answer or does not answer.
 */
async function readOptionSet(shop, ref) {
  const client = new ActionBridgeClient(new URL(BRIDGE_PATH, shop.origin).href, shop.name);
  try {
    await withTimeout(client.connect(false), READ_TIMEOUT_MS, `The bridge of ${shop.name} did not answer.`);
    const answer = await withTimeout(
      client.request("execute", { name: "get_offer_options", args: { ref }, requestId: crypto.randomUUID() }),
      READ_TIMEOUT_MS,
      `${shop.name} did not answer.`,
    );
    return Array.isArray(answer?.offers) && answer.offers.length > 0 ? answer.offers : null;
  } catch {
    return null;
  } finally {
    client.dispose();
  }
}

/**
 * Say why a shop gave no reference. Both answers come from the code of the shop: the code of a
 * refused action first, then the catalog search.
 */
async function noOfferReason(shop, host, gate, product) {
  const code = gate.refusalCode?.(host);
  if (REFUSAL_REASONS.has(code)) return code;
  return (await doesNotSell(shop, product)) ? "not_sold" : "no_offer_ref";
}

/**
 * Ask the shop's own catalog for the product, with the read action find_items of its bridge.
 * Return true only when the code of the shop answered that it has no such item (catalogLacks
 * in request-match.js). The text of the shop's agent does not count. A shop without this
 * action, a failed read or an unknown product gives false.
 */
async function doesNotSell(shop, product) {
  if (!product) return false;
  const client = new ActionBridgeClient(new URL(shop.bridge ?? BRIDGE_PATH, shop.origin).href, shop.name);
  const search = async () => {
    await client.connect(false);
    return client.request("execute", { name: "find_items", args: { query: product.slice(0, MAX_QUERY_LENGTH) }, requestId: crypto.randomUUID() });
  };
  try {
    const answer = await withTimeout(search(), CATALOG_TIMEOUT_MS, `${shop.name} did not answer.`);
    return catalogLacks(answer?.items, product);
  } catch {
    return false;
  } finally {
    client.dispose();
  }
}

/**
 * Check each envelope of an option set with the keys that verified the standard offer.
 * Return the options that belong to the set of the anchor (setMembers in compare.js).
 * A set that the page could not read gives no options, not even the anchor. Then the
 * page keeps the round 1 row of this shop.
 */
async function checkOptionSet(shop, anchor, envelopes, keys, now) {
  if (envelopes === null) return [];
  const checked = [];
  for (const envelope of envelopes.slice(0, 8)) {
    const checkedAt = now();
    const result = await verifyEnvelope(envelope, { expectedShop: shop.origin, keys, now: checkedAt });
    if (result.state !== "confirmed" || offerFault(result.statement)) continue;
    checked.push({
      shop,
      state: result.state,
      statement: result.statement,
      ref: result.statement.ref,
      envelope,
      key: await checkedKey(shop, keys, envelope.kid),
      verifiedAt: checkedAt.toISOString(),
    });
  }
  return setMembers(anchor, checked);
}

export async function readKeys(shop) {
  try {
    // The key file must not redirect (OFFER.md, section 4): a redirect could point the check
    // at the key of another site. The ledger Worker refuses a redirect in the same way.
    const response = await fetch(new URL(KEY_PATH, shop.origin).href, { cache: "no-store", credentials: "omit", redirect: "error" });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * Describe the key that verified an offer: { kid, thumbprint, url }.
 */
async function checkedKey(shop, keys, kid) {
  const jwk = keyForKid(keys, kid);
  return { kid, thumbprint: await jwkThumbprint(jwk), url: new URL(KEY_PATH, shop.origin).href };
}

async function resolveShop(shop, host, modelRefs, gate, now, options, request) {
  const unconfirmed = (reason) => ({ shop, state: "unconfirmed", reason });
  const replies = gate.replies(host);
  // The buyer allowed the shop, but its network gave no answer in this message.
  if (!replies.length) return unconfirmed("shop_unreachable");

  const shopRefs = new Set();
  for (const text of replies) for (const ref of refsInText(text)) shopRefs.add(ref);
  if (!shopRefs.size) return unconfirmed(await noOfferReason(shop, host, gate, request.product));

  // The model must carry the same reference that the shop wrote.
  const candidates = [...shopRefs].filter((ref) => modelRefs.has(ref));
  if (!candidates.length) return unconfirmed("offer_not_found");

  let envelopes;
  try {
    envelopes = await readOffers(shop, candidates);
  } catch {
    return unconfirmed("shop_unreachable");
  }

  let keys;
  let last = unconfirmed("offer_not_found");
  for (const ref of candidates) {
    const envelope = envelopes.get(ref);
    if (!envelope || envelope.found === false) continue;
    keys ??= await readKeys(shop);
    if (!keys) return unconfirmed("key_unavailable");
    const checkedAt = now();
    const result = await verifyEnvelope(envelope, { expectedShop: shop.origin, keys, now: checkedAt });
    if (result.state === "unconfirmed") {
      last = unconfirmed(result.reason);
      continue;
    }
    // verifyEnvelope does not compare the reference. An offer with another reference is
    // not the offer that the model gave.
    if (result.statement.ref !== ref) {
      last = unconfirmed("offer_not_found");
      continue;
    }
    // The shop agent can ask its shop for another city or item than the buyer. The signature
    // is correct then, but the offer is not for this request.
    // An offer can also have a price that the page cannot compare, or an impossible date.
    const fault = requestMismatch(result.statement, request) ?? offerFault(result.statement);
    if (fault) {
      last = unconfirmed(fault);
      continue;
    }
    // The page keeps the envelope as the shop signed it: the ledger server checks it again.
    // It also keeps the key that passed the check, so the page shows that key, not the
    // result of a second key request.
    const row = { shop, state: result.state, statement: result.statement, ref, envelope, key: await checkedKey(shop, keys, envelope.kid), keys, verifiedAt: checkedAt.toISOString() };
    // Round 2: read the whole option set, whatever the buyer's limits are. A failed read
    // gives no options, and the page keeps the round 1 row of this shop.
    if (options && row.state === "confirmed") row.options = await checkOptionSet(shop, row, await readOptionSet(shop, ref), keys, now);
    return row;
  }
  return last;
}

/**
 * Build one row for each shop that the buyer allowed or declined in this message, and for
 * each shop that the runtime skipped before its card.
 *
 * The state comes from the runtime trace (gate.runtimeEvents()) first, then from the
 * signed offer. A shop whose call failed or whose network the runtime stopped is never
 * confirmed, whatever its agent wrote.
 *
 * refs: the references that the model gave to check_offers, in any written form.
 * shops: [{ id, name, origin }] from shops.js.
 * gate: the consent gate of this page.
 * Return a Map shopOrigin -> RowResult. A RowResult is { shop, state, reason } for
 * "unconfirmed", or { shop, state, statement, ref, envelope, key, keys, verifiedAt } for
 * "confirmed" and "out_of_stock". envelope is the signed envelope of the shop, without a
 * change. key is { kid, thumbprint, url } of the key that passed the check, keys the key file
 * of the shop for the check of its later answer (reservation-result.js), and verifiedAt
 * the ISO time of the check.
 * Shops that this message did not ask get no row. After a request from the form, app.js adds
 * their rows (unasked-shops.js).
 * request: { product, city } of the buyer. A part that the page does not know is null.
 * An offer for another city or item is "unconfirmed" (shared/request-match.js), and so is an
 * offer that the page cannot compare (offerFault in compare.js). When a shop
 * gave no reference and its own catalog has no such product, the reason is "not_sold".
 * With options true (round 2), a confirmed row also has options: the checked offers of
 * its option set, the standard offer included (setMembers in compare.js).
 */
export async function resolveRefs(refs, shops, gate, { now = () => new Date(), options = false, request = { product: null, city: null } } = {}) {
  const modelRefs = new Set();
  for (const value of Array.isArray(refs) ? refs : []) {
    for (const ref of refsInText(typeof value === "string" ? value : "")) modelRefs.add(ref);
  }
  const allowed = gate.allowedHosts();
  const declined = gate.declinedHosts();
  const events = gate.runtimeEvents?.() ?? { skipped: new Set(), innerSkips: new Set(), failed: new Set(), failedTools: new Set() };
  const rows = new Map();
  const unconfirmed = (shop, reason) => rows.set(shop.origin, { shop, state: "unconfirmed", reason });
  await Promise.all(
    shops.map(async (shop) => {
      const host = new URL(shop.origin).host;
      if (declined.has(host)) {
        unconfirmed(shop, "consent_declined");
      } else if (allowed.has(host)) {
        if (events.failed.has(host) || events.failedTools.has(shop.network) || events.failedTools.has(shop.optionsNetwork)) {
          unconfirmed(shop, "shop_unreachable");
        } else if (events.innerSkips.has(host)) {
          unconfirmed(shop, "skipped_by_runtime");
        } else {
          rows.set(shop.origin, await resolveShop(shop, host, modelRefs, gate, now, options, request));
        }
      } else if (events.skipped.has(host)) {
        unconfirmed(shop, "skipped_by_runtime");
      }
    }),
  );
  // Keep the order of shops.js, whatever order the reads finished in.
  return new Map(shops.filter((shop) => rows.has(shop.origin)).map((shop) => [shop.origin, rows.get(shop.origin)]));
}
