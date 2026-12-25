// Check if a shop is ready for firm offers. The page "Check your shop" (check-shop.js) shows
// the result to the owner of the shop.
//
// The check has five steps: the public key file, the action bridge, the actions of the bridge,
// a sample offer and the signature of this offer. It acts as the page of a buyer: it reads the
// key and calls only read actions. It asks for at most MAX_SAMPLES sample offers and makes no
// reservation.
//
// This module does not use the network itself. The caller gives readKeyFile(origin) and
// openBridge(origin). The signature check is verifyEnvelope from offer.js, the function that
// the comparison site and the ledger use. Each text from the shop is data: the page shows it
// as text and never follows it.
//
// This module runs in the browser and in Node. It uses only Web APIs.

import { canonicalJson } from "./canonical-json.js";
import { jwkThumbprint, keyForKid } from "./jwk-thumbprint.js";
import { CURRENCY } from "./compare.js";
import { decodeBase64url, deliveryBeforeOffer, verifyEnvelope } from "./offer.js";
import { KEY_PATH, shopOrigin } from "./offer-verify.js";
import { REF_PATTERN } from "./ref.js";
import { requestMismatch } from "./request-match.js";

export const STEPS = ["key", "bridge", "actions", "offer", "signature"];
export const BRIDGE_PATH = "/bridge/action-bridge.html";
// The ledger server reads at most this many bytes of a key file (worker/src/ledger.js).
export const MAX_KEY_BYTES = 16 * 1024;
// The size limit of an envelope in OFFER.md. The ledger takes a request of 8 KB, and the request
// can also have the shop's signed answer to a reservation.
export const MAX_ENVELOPE_BYTES = 6 * 1024;
const REQUIRED_ACTIONS = ["request_offer", "get_offer"];
const OPTION_ACTIONS = ["request_options", "get_offer_options"];
// The first item of a catalog can be out of stock. The check then tries the next items.
const MAX_SAMPLES = 3;
const MAX_NAME_LENGTH = 200;
const MAX_QUOTE_LENGTH = 300;
const PUBLIC_KEY_BYTES = 32;
// Characters that the URL parser removes or that hide part of an address in the text field.
const HIDDEN_CHARACTERS = /[\s\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isName(value) {
  return typeof value === "string" && value.trim() !== "" && value.length <= MAX_NAME_LENGTH;
}

/**
 * Return a text of the shop as a short quote in one line.
 */
function quote(value) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return `"${text.length > MAX_QUOTE_LENGTH ? `${text.slice(0, MAX_QUOTE_LENGTH)}…` : text}"`;
}

/**
 * Read the shop address that a person typed, such as "shop.example" or a link to a page of the
 * shop. Return the origin, or null when the text is not the address of a shop on https.
 * With allowLocalHttp, http is allowed for a shop on this computer.
 */
export function parseShopAddress(text, { allowLocalHttp = false } = {}) {
  const value = typeof text === "string" ? text.trim() : "";
  if (value === "" || HIDDEN_CHARACTERS.test(value)) return null;
  const address = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
  let url;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  // The origin must be the text that the visitor sees. The URL parser changes some hosts.
  const rest = address.toLowerCase().slice(url.origin.length);
  if (!address.toLowerCase().startsWith(url.origin) || (rest !== "" && !/^[/?#]/.test(rest))) return null;
  return shopOrigin(url.origin, { allowLocalHttp });
}

/**
 * Check the answer of the key address. file is { status, redirected, text }, or
 * { failure: "blocked" | "unreachable" }. Return { step, keys }. keys is the JWK Set when the
 * signature check can use it, or null.
 */
async function checkKeyFile(file, origin) {
  const fail = (code, text) => ({ step: { state: "fail", code, text }, keys: null });
  if (file.failure === "unreachable") return fail("key_unreachable", `${origin} did not answer.`);
  if (file.failure === "blocked") {
    return fail(
      "key_blocked",
      `The site answered, but the browser did not let this page read the key file. Make sure that ${KEY_PATH} exists and that its answer has the header "Access-Control-Allow-Origin: *".`,
    );
  }
  if (file.status !== 200) return fail("key_status", `The key address answered with the status ${file.status}. It must answer 200 with the public key.`);
  if (new TextEncoder().encode(file.text).length > MAX_KEY_BYTES) return fail("key_too_large", "The key file is larger than 16 KB. The ledger does not read it.");
  let keys;
  try {
    keys = JSON.parse(file.text);
  } catch {
    return fail("key_not_json", "The key address does not give JSON. Some sites answer each unknown address with a web page, so make sure that the file exists.");
  }
  const entries = isPlainObject(keys) && Array.isArray(keys.keys) ? keys.keys.filter(isPlainObject) : [];
  if (entries.some((entry) => Object.hasOwn(entry, "d"))) {
    return fail("key_private", 'The key file has a private key: the field "d". Everybody can sign offers as your shop. Make a new key now and publish only its public part.');
  }
  const usable = entries.filter(
    (entry) => typeof entry.kid === "string" && entry.kid !== "" && entry.kty === "OKP" && entry.crv === "Ed25519" && decodeBase64url(entry.x)?.length === PUBLIC_KEY_BYTES,
  );
  if (!usable.length) {
    return fail("key_not_usable", 'The key file has no usable key. It must have the form {"keys": [{"kid": "k1", "kty": "OKP", "crv": "Ed25519", "x": "…"}]}.');
  }
  if (file.redirected) {
    // This check follows the redirect only to name the reason. The other pages and the ledger do not.
    return { step: { state: "fail", code: "key_redirect", text: "The key address redirects to another address. The Firm Offer pages and the ledger follow no redirect, so they cannot check the offers of your shop." }, keys };
  }
  const names = await Promise.all(usable.map(async (entry) => `${quote(entry.kid)} (thumbprint ${await jwkThumbprint(entry)})`));
  return { step: { state: "pass", code: "key_ok", text: `The shop publishes ${usable.length === 1 ? "the public key" : "the public keys"} ${names.join(", ")}.` }, keys };
}

/**
 * Check the catalog of the bridge. Return { step, actions }, where actions is a map
 * name -> definition of the read actions that a hidden frame can call.
 */
function checkActions(catalog) {
  const definitions = (Array.isArray(catalog) ? catalog : []).filter((entry) => isPlainObject(entry) && typeof entry.name === "string");
  const actions = new Map(definitions.filter((entry) => entry.effect === "read" && entry.availability !== "top-level").map((entry) => [entry.name, entry]));
  const missing = REQUIRED_ACTIONS.filter((name) => !actions.has(name));
  if (missing.length) {
    const wrong = missing.filter((name) => definitions.some((entry) => entry.name === name));
    const absent = missing.filter((name) => !wrong.includes(name));
    const parts = [];
    if (absent.length) parts.push(`The bridge does not share ${absent.join(" and ")} with this page. Register the action with callerOrigins: ["*"].`);
    if (wrong.length) parts.push(`${wrong.join(" and ")} must be a read action that works without its own window.`);
    return { step: { state: "fail", code: "actions_missing", text: parts.join(" ") }, actions };
  }
  const notes = [];
  if (!actions.has("find_items")) notes.push("It does not share find_items, so other sites cannot search your catalog.");
  notes.push(
    OPTION_ACTIONS.every((name) => actions.has(name))
      ? "It also shares signed delivery options."
      : "It does not share signed delivery options (request_options and get_offer_options). They are optional.",
  );
  return {
    step: { state: actions.has("find_items") ? "pass" : "warn", code: "actions_ok", text: `The bridge shares request_offer and get_offer. ${notes.join(" ")}` },
    actions,
  };
}

/**
 * Return the names of the items that the check asks for, the first one first.
 */
async function sampleProducts(bridge, actions, product) {
  if (product) return [product];
  if (!actions.has("find_items")) return [];
  // The offer contract of SHOP-KIT.md: an empty query gives the full catalog.
  const answer = await bridge.call("find_items", { query: "" });
  const items = Array.isArray(answer?.items) ? answer.items : [];
  return items.map((item) => item?.title).filter(isName).slice(0, MAX_SAMPLES);
}

/**
 * Return the first delivery city that the action request_offer names, or null.
 */
function firstCity(definition) {
  const cities = definition?.inputSchema?.properties?.city?.enum;
  return Array.isArray(cities) ? cities.find(isName) ?? null : null;
}

/**
 * Ask for one offer. Return { ref, product } or { step } for a failure.
 */
async function requestSample(bridge, product, city) {
  const fail = (code, text) => ({ step: { state: "fail", code, text } });
  let asked = product;
  let answer = await bridge.call("request_offer", { product: asked, city });
  if (answer?.kind === "near_items") {
    const near = Array.isArray(answer.items) ? answer.items.map((item) => item?.title).find(isName) : undefined;
    if (!near) return fail("offer_no_item", `The shop found no item with the name ${quote(asked)}.`);
    asked = near;
    answer = await bridge.call("request_offer", { product: asked, city });
  }
  if (answer?.ok === false) return fail("offer_refused", `The shop gave no offer for ${quote(asked)} to ${quote(city)}. Its answer: ${quote(answer.reason)}.`);
  if (typeof answer?.ref !== "string" || !REF_PATTERN.test(answer.ref)) {
    return fail("offer_no_ref", `request_offer for ${quote(asked)} gave no offer code. It must return { ref, kind }, and ref must be 8 characters of the alphabet in OFFER.md.`);
  }
  return { ref: answer.ref, product: asked };
}

/**
 * Return true when the key signed the canonical JSON of the statement, whatever it says.
 */
async function signatureMatches(envelope, keys) {
  try {
    const { x } = keyForKid(keys, envelope.kid);
    const key = await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x }, { name: "Ed25519" }, false, ["verify"]);
    const data = new TextEncoder().encode(canonicalJson(envelope.statement));
    return await crypto.subtle.verify({ name: "Ed25519" }, key, decodeBase64url(envelope.signature), data);
  } catch {
    return false;
  }
}

/**
 * Check the signature of the sample offer. Return { step, statement? }.
 */
async function checkSignature(sample, { origin, keys, now }) {
  const fail = (code, text) => ({ step: { state: "fail", code, text } });
  const { envelope, ref, product, city } = sample;
  const result = await verifyEnvelope(envelope, { expectedShop: origin, keys, now });
  if (result.state === "unconfirmed") {
    if (result.reason === "key_unavailable") return fail("signature_kid", `The offer names the key ${quote(envelope.kid)}, but the key file has no usable key with this name.`);
    if (result.reason === "wrong_shop") return fail("signature_shop", `The offer is signed for ${quote(envelope.statement.shop)}, not for ${origin}. Set the shop field to the address of your site, without a path.`);
    if (result.reason === "expired") return fail("signature_expired", `The new offer already expired at ${quote(envelope.statement.expires_at)}. Check the clock of your server and the time limit of your offers.`);
    if (result.reason === "not_yet_valid") return fail("signature_future", `The time of the signature is ${quote(envelope.statement.issued_at)}, which is in the future. Check the clock of your server.`);
    if (await signatureMatches(envelope, keys)) {
      return fail("signature_statement", "The signature is correct, but the statement does not follow the offer format. Compare its fields with OFFER.md, section 1.");
    }
    return fail("signature_wrong", "The signature does not match the offer. Sign the canonical JSON of the statement with the private part of the published key.");
  }
  const { statement } = result;
  if (statement.ref !== ref) return fail("signature_ref", `The shop gave the offer ${statement.ref} for the code ${ref}.`);
  const mismatch = requestMismatch(statement, { product, city });
  if (mismatch === "city_mismatch") return fail("signature_city", `The page asked for delivery to ${quote(city)}, but the offer is signed for ${quote(statement.city)}.`);
  if (mismatch === "item_mismatch") return fail("signature_item", `The page asked for ${quote(product)}, but the offer is signed for ${quote(statement.item.title)}.`);
  if (deliveryBeforeOffer(statement)) return fail("signature_delivery", `The offer promises delivery on ${statement.delivery_date}, before the day of the offer (${quote(statement.issued_at)}). Check the year of the date.`);
  const bytes = new TextEncoder().encode(JSON.stringify(envelope)).length;
  if (bytes > MAX_ENVELOPE_BYTES) return fail("signature_too_large", `The signed offer has ${bytes} bytes. The limit is ${MAX_ENVELOPE_BYTES}: the ledger does not record a larger one. Move long texts, such as your terms, out of the statement.`);
  if (result.state === "out_of_stock") {
    return {
      step: { state: "warn", code: "signature_out_of_stock", text: "The signature is correct. The shop signed that the item is out of stock, so this check saw no signed price and no delivery date. Type the name of an item that you have in stock and check again." },
      statement,
    };
  }
  if (statement.price.currency !== CURRENCY) {
    return { step: { state: "warn", code: "signature_currency", text: `The signature is correct. The price is in ${statement.price.currency}. The Firm Offer comparison page shows only prices in ${CURRENCY}, so it does not confirm this offer.` }, statement };
  }
  return { step: { state: "pass", code: "signature_ok", text: "The signature is correct. A comparison page shows this offer as Confirmed." }, statement };
}

/**
 * Ask for an offer for one product and read it. Return { step, sample? }.
 */
async function sampleOf(bridge, name, city) {
  const fail = (code, text) => ({ step: { state: "fail", code, text } });
  const requested = await requestSample(bridge, name, city);
  if (requested.step) return requested;
  const { ref, product } = requested;
  const envelope = await bridge.call("get_offer", { ref });
  if (!isPlainObject(envelope) || envelope.found === false) return fail("offer_not_found", `The shop gave the offer code ${ref}, but get_offer did not find this offer.`);
  if (!isPlainObject(envelope.statement)) return fail("offer_not_envelope", "get_offer did not return a signed offer. It must return { statement, signature, kid }.");
  return {
    step: { state: "pass", code: "offer_ok", text: `The shop gave the offer ${ref} for ${quote(product)} to ${quote(city)}.` },
    sample: { ref, product, city, envelope },
  };
}

/**
 * Ask for a sample offer and read it. Return { step, sample? }, where sample is
 * { ref, product, city, envelope }.
 */
async function getSample(bridge, actions, { product, city }) {
  const products = await sampleProducts(bridge, actions, product);
  if (!products.length) return { step: { state: "skipped", code: "offer_needs_product", text: "The page found no item in your catalog. Type a product above and check again." } };
  if (!city) return { step: { state: "skipped", code: "offer_needs_city", text: "The bridge does not say which cities you deliver to. Type a delivery city above and check again." } };
  let last;
  for (const name of products) {
    let next;
    try {
      next = await sampleOf(bridge, name, city);
    } catch (error) {
      if (!last) throw error;
    }
    // A later item can fail after a signed "out of stock" answer. The signed answer counts.
    if (!next?.sample) return last ?? next;
    last = next;
    if (last.sample.envelope.statement.kind !== "out_of_stock") break;
  }
  return last;
}

/**
 * Check one shop.
 *
 * origin is a bare shop origin (parseShopAddress). product and city are optional.
 * readKeyFile(origin) returns { status, redirected, text } or { failure }.
 * openBridge(origin) returns { catalog(), call(name, args), close() } and throws when the
 * bridge does not answer. onStep(id, step) gets each step when it ends.
 *
 * Return { ready, steps, statement?, ref? }. steps has one entry { state, code, text } for each
 * id of STEPS. state is "pass", "warn", "fail" or "skipped". ready is true when no step
 * failed and no step was skipped. statement is given only when its signature is correct.
 * This function never throws.
 */
export async function checkShop(origin, { product = "", city = "", readKeyFile, openBridge, now = () => new Date(), onStep = () => {} }) {
  const steps = {};
  const done = (id, step) => {
    steps[id] = step;
    onStep(id, step);
  };
  const skip = (id, text) => done(id, { state: "skipped", code: "not_checked", text });
  let checked = {};

  const keyCheck = (async () => {
    let file;
    try {
      file = await readKeyFile(origin);
    } catch {
      file = { failure: "unreachable" };
    }
    const { step, keys } = await checkKeyFile(file, origin);
    done("key", step);
    return keys;
  })();

  const sampleCheck = (async () => {
    let bridge;
    try {
      bridge = await openBridge(origin);
    } catch {
      done("bridge", {
        state: "fail",
        code: "bridge_unavailable",
        text: `The action bridge ${BRIDGE_PATH} did not answer. Make sure that the page exists, works without sign-in and may load in a frame of another site (no X-Frame-Options, no frame-ancestors rule).`,
      });
      skip("actions", "This step needs the action bridge.");
      skip("offer", "This step needs the action bridge.");
      return null;
    }
    try {
      done("bridge", { state: "pass", code: "bridge_ok", text: "The action bridge answers calls from another site." });
      const { step, actions } = checkActions(await bridge.catalog());
      done("actions", step);
      if (step.state === "fail") {
        skip("offer", "This step needs the actions request_offer and get_offer.");
        return null;
      }
      const result = await getSample(bridge, actions, { product: product.trim(), city: city.trim() || firstCity(actions.get("request_offer")) });
      done("offer", result.step);
      return result.sample ?? null;
    } catch (error) {
      const step = { state: "fail", code: "action_error", text: `The bridge gave an error: ${quote(error?.message ?? error)}.` };
      if (steps.actions) done("offer", step);
      else {
        done("actions", step);
        skip("offer", "This step needs the actions request_offer and get_offer.");
      }
      return null;
    } finally {
      bridge.close();
    }
  })();

  const [keys, sample] = await Promise.all([keyCheck, sampleCheck]);
  if (!sample) skip("signature", "This step needs a sample offer.");
  else if (!keys) skip("signature", "This step needs the public key of the shop.");
  else {
    try {
      const { step, statement } = await checkSignature(sample, { origin, keys, now: now() });
      done("signature", step);
      if (statement) checked = { statement, ref: sample.ref };
    } catch {
      done("signature", { state: "fail", code: "signature_wrong", text: "The page could not check the signature of this offer." });
    }
  }
  const ready = STEPS.every((id) => steps[id].state === "pass" || steps[id].state === "warn");
  return { ready, steps, ...checked };
}
