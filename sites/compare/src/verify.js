// The check page: check one signed offer from a link or from pasted JSON.
//
// The page uses the code of the comparison page: checkOffer calls verifyEnvelope
// (shared/offer.js), and the reads go through the shop's action bridge and the shop's
// public key file (offer-resolver.js). The page reads only from the shop in the offer.
//
// A link to this page with ?offer=<offer link> starts the check at once only for a shop of
// this site (shops.js). For another shop, the page fills the field and waits for a click:
// the visitor decides to contact that site.

import { readKeys, readOffers, requestOffer } from "./offer-resolver.js";
import { forgeries } from "./shared/forge-offer.js";
import { checkOffer, isLocalHost, offerLink, parseOfferInput, shopOrigin } from "./shared/offer-verify.js";
import { SHOPS } from "./shops.js";

const REASONS = {
  bad_json: "The text is not valid JSON.",
  not_an_envelope: "The JSON is not a signed offer. A signed offer has the fields statement, signature and kid.",
  not_an_offer_link: "This is not an offer link. An offer link has the form https://<shop>/api/offers/<code>.",
  offer_not_found: "The shop has no offer with this code.",
  shop_unreachable: "The shop did not answer.",
  key_unavailable: "The public key of the shop is not available.",
  bad_signature: "The signature does not match the offer. The offer was changed, or another key signed it.",
  wrong_shop: "The offer is signed for another shop, or it does not name a shop site.",
  expired: "The signature is valid, but the offer expired. The shop no longer promises these terms.",
  delivery_before_offer: "The signature is valid, but the shop signed a delivery date before the day of the offer. The promise cannot be true.",
  not_yet_valid: "The signature is valid, but the shop signed the offer with a time in the future. It is not a promise yet.",
};

const VERDICTS = {
  confirmed: (host) => `Confirmed: ${host} signed this offer`,
  out_of_stock: (host) => `Signed: ${host} says that the item is out of stock`,
  expired: () => "Signature valid: the offer expired",
  unconfirmed: () => "Not confirmed",
  invalid: () => "Not checked",
};
const CHECKING = "Checking…";
const FORGERIES = {
  price: { button: "Drop the price", field: "Price", format: formatPrice },
  delivery: { button: "Deliver one day earlier", field: "Delivery date", format: (date) => date },
  shop: { button: "Name another shop", field: "Shop", format: (origin) => new URL(origin).host },
  expiry: { button: "Extend the time limit", field: "Valid until", format: formatTime },
};
const KEY_TIMEOUT_MS = 15_000;
// The deployed page checks only shops on https. A page on this computer also checks local shops.
const allowLocalHttp = isLocalHost(location.hostname);

const form = document.querySelector("#verify-form");
const input = document.querySelector("#offer-input");
const button = form.querySelector("button[type=submit]");
const fresh = document.querySelector("#fresh-offer");
const section = document.querySelector("#verify-result");
const verdict = document.querySelector("#verify-verdict");
const reason = document.querySelector("#verify-reason");
const details = document.querySelector("#verify-details");
const share = document.querySelector("#verify-share");
const shareLink = document.querySelector("#verify-share-link");
const originNote = document.querySelector("#verify-origin-note");
const pending = document.querySelector("#verify-pending");
const forge = document.querySelector("#forge");
const forgeButtons = document.querySelector("#forge-buttons");
const forgeChange = document.querySelector("#forge-change");
const forgeOutcome = document.querySelector("#forge-outcome");
const forgeRestore = document.querySelector("#forge-restore");

// The signed offer that the forge block starts from, or null. Only a valid signature sets it.
let signedOffer = null;
let running = false;

function isSiteShop(origin) {
  return SHOPS.some((shop) => shop.origin === origin);
}

function shopName(origin) {
  return SHOPS.find((shop) => shop.origin === origin)?.name ?? new URL(origin).host;
}

async function readOffer(origin, ref) {
  const envelopes = await readOffers({ origin, name: shopName(origin) }, [ref]);
  return envelopes.get(ref);
}

function readShopKeys(origin) {
  // A key server that does not answer must not keep the page waiting.
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), KEY_TIMEOUT_MS);
  });
  return Promise.race([readKeys({ origin, name: shopName(origin) }), timeout]).finally(() => clearTimeout(timer));
}

function formatPrice(price) {
  const format = new Intl.NumberFormat("en", { style: "currency", currency: price.currency });
  const digits = format.resolvedOptions().maximumFractionDigits;
  return format.format(price.amount_minor / 10 ** digits);
}

function formatTime(iso) {
  return `${new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })} (${iso})`;
}

function addRow(term, value, { code = false, href } = {}) {
  const dt = document.createElement("dt");
  dt.textContent = term;
  const dd = document.createElement("dd");
  const inner = href ? document.createElement("a") : code ? document.createElement("code") : null;
  if (href) {
    inner.href = href;
    inner.rel = "noopener noreferrer";
    inner.target = "_blank";
  }
  (inner ?? dd).textContent = value;
  if (inner) dd.append(inner);
  details.append(dt, dd);
}

// The end of a shown offer changes the result while the page stays open. An interval, not one
// long timeout: a browser fires a timeout of more than 24.8 days at once.
let endWatch = null;

function watchEnd(result, checkedAt) {
  clearInterval(endWatch);
  if (result.state !== "confirmed" && result.state !== "out_of_stock") return;
  endWatch = setInterval(() => {
    if (Date.parse(result.statement.expires_at) > Date.now()) return;
    keepForgeInPlace(() => show({ ...result, state: "unconfirmed", reason: "expired" }, checkedAt));
  }, 1000);
}

function show(result, checkedAt) {
  watchEnd(result, checkedAt);
  const key = result.state === "unconfirmed" && result.reason === "expired" ? "expired" : result.state;
  section.hidden = false;
  section.dataset.state = key;
  verdict.textContent = VERDICTS[key](result.shop ? new URL(result.shop).host : "");
  // A valid signature proves only which site signed. Say so for a site that this page does not list.
  originNote.hidden = !(result.signatureValid && result.shop && !isSiteShop(result.shop));
  originNote.textContent = originNote.hidden
    ? ""
    : `${new URL(result.shop).host} is not one of the shops on Firm Offer. The check proves only that this site signed the offer. It does not tell you whether you can trust the site.`;
  reason.textContent = result.reason ? REASONS[result.reason] ?? result.reason : "";
  reason.hidden = !result.reason;
  details.replaceChildren();

  const statement = result.statement;
  if (result.shop) addRow("Shop", result.shop, { href: result.shop });
  if (statement) {
    addRow("Item", `${statement.item.title} (${statement.item.id})`);
    if (statement.price) addRow("Price", formatPrice(statement.price));
    if (statement.delivery_date) addRow("Delivery date", statement.delivery_date);
    addRow("Delivery city", statement.city);
    if (statement.alternative) addRow("Alternative", statement.alternative.title);
    addRow("Signed at", formatTime(statement.issued_at));
    addRow("Valid until", formatTime(statement.expires_at));
  }
  if (statement) addRow("Checked at", formatTime(checkedAt.toISOString()));
  if (result.ref) addRow("Offer code", result.ref, { code: true });
  if (result.key) addRow("Shop key", `${result.key.kid}: ${result.key.x}`, { code: true });
  if (result.keyUrl) addRow("Key address", result.keyUrl, { href: result.keyUrl });

  // A shop origin and a reference give a link that anybody can open to check again.
  if (result.signatureValid && result.shop && result.ref) {
    const link = new URL("verify.html", location.href);
    link.searchParams.set("offer", offerLink(result.shop, result.ref));
    shareLink.href = link.href;
    shareLink.textContent = link.href;
    share.hidden = false;
  } else {
    share.hidden = true;
  }
}

function showForge(change = "", outcome = "") {
  forge.hidden = !signedOffer;
  forgeChange.textContent = change;
  forgeOutcome.textContent = outcome;
  for (const element of [forgeChange, forgeOutcome, forgeRestore]) element.hidden = !change;
}

function startForge(envelope) {
  // A shop can send more than these parts, also a value that JSON cannot hold.
  signedOffer = { statement: envelope.statement, signature: envelope.signature, kid: envelope.kid };
  // The order of SHOPS keeps Corner Gadget, which has no key, out of the new shops.
  const list = forgeries(envelope, { shops: SHOPS.map((shop) => shop.origin) });
  forgeButtons.replaceChildren(...list.map(({ kind }) => {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = FORGERIES[kind].button;
    element.addEventListener("click", () => tryForgery(kind));
    return element;
  }));
  showForge();
}

function endForge() {
  signedOffer = null;
  showForge();
}

// The result above the forge block changes its height. When the visitor sees the block, scroll by
// the same distance, so that the buttons stay under the pointer. Near the top of the page there
// can be too little distance to scroll, and then the buttons move.
function keepForgeInPlace(change) {
  const { top, bottom } = forge.getBoundingClientRect();
  const inView = !forge.hidden && top < window.innerHeight && bottom > 0;
  change();
  if (inView) window.scrollBy({ top: forge.getBoundingClientRect().top - top, behavior: "instant" });
}

async function checkInput() {
  running = true;
  clearInterval(endWatch);
  button.disabled = true;
  section.setAttribute("aria-busy", "true");
  try {
    const parsed = parseOfferInput(input.value, { allowLocalHttp });
    const checkedAt = new Date();
    const result = await checkOffer(parsed, { readOffer, readKeys: readShopKeys, now: checkedAt, allowLocalHttp });
    keepForgeInPlace(() => show(result, checkedAt));
    return result;
  } finally {
    section.removeAttribute("aria-busy");
    button.disabled = false;
    running = false;
  }
}

async function run() {
  if (running) return;
  pending.hidden = true;
  section.hidden = true;
  endForge();
  const text = input.value;
  const result = await checkInput();
  // The visitor can change the text during the check. Then the block has no offer to forge.
  if (result.signatureValid && input.value === text) startForge(result.envelope);
}

// Check the text that the forge block put in the field. The buttons keep the focus, so they
// get aria-disabled and not disabled. The result must not say "Confirmed" for a forged offer,
// also not while the page waits for the key.
async function checkForged() {
  const buttons = forge.querySelectorAll("button");
  for (const element of buttons) element.setAttribute("aria-disabled", "true");
  forge.setAttribute("aria-busy", "true");
  keepForgeInPlace(() => {
    section.dataset.state = "checking";
    verdict.textContent = CHECKING;
    for (const element of [reason, originNote, share]) element.hidden = true;
    details.replaceChildren();
  });
  try {
    return await checkInput();
  } finally {
    forge.removeAttribute("aria-busy");
    for (const element of buttons) element.removeAttribute("aria-disabled");
  }
}

async function tryForgery(kind) {
  if (running || !signedOffer) return;
  // The page can stay open for a long time, so the new time limit starts from the time now.
  const forgery = forgeries(signedOffer, { shops: SHOPS.map((shop) => shop.origin) }).find((entry) => entry.kind === kind);
  input.value = JSON.stringify(forgery.envelope, null, 2);
  const { field, format } = FORGERIES[kind];
  const change = `${field}: ${format(forgery.from)} → ${format(forgery.to)}`;
  showForge(change, CHECKING);
  const result = await checkForged();
  // An edit of the text during the check ended the block.
  if (!signedOffer) return;
  showForge(change, `${VERDICTS[result.state](new URL(forgery.envelope.statement.shop).host)}. ${REASONS[result.reason] ?? ""}`.trim());
}

forgeRestore.addEventListener("click", async () => {
  if (running || !signedOffer) return;
  input.value = JSON.stringify(signedOffer, null, 2);
  await checkForged();
  if (!signedOffer) return;
  // The restore button goes away. Move the focus only if the visitor did not move it.
  if (document.activeElement === forgeRestore) forgeButtons.querySelector("button")?.focus({ preventScroll: true });
  showForge();
});

// The note names the site of the text that the page filled in, and the forge block belongs to
// the signed offer in the field. A change of the text ends both.
input.addEventListener("input", () => {
  pending.hidden = true;
  endForge();
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  run();
});

// A new signed offer to try the check and the forge block, without the comparison and its model.
fresh.addEventListener("click", async () => {
  if (running) return;
  const shop = SHOPS.find((entry) => entry.id === "volta");
  fresh.disabled = true;
  try {
    const { ref } = await requestOffer(shop, { product: "Halo H3", city: "Kyiv" });
    input.value = offerLink(shop.origin, ref);
    await run();
  } catch {
    pending.textContent = `${shop.name} gave no signed offer. Try again in a minute.`;
    pending.hidden = false;
  } finally {
    fresh.disabled = false;
  }
});

const fromLink = new URLSearchParams(location.search).get("offer");
if (fromLink) {
  input.value = fromLink;
  const parsed = parseOfferInput(fromLink, { allowLocalHttp });
  if (parsed.kind === "link" && isSiteShop(parsed.origin)) {
    run();
  } else {
    // Another site, or a signed offer in the link: the visitor sees which site the check
    // contacts and decides. For an offer, the site is the shop that JSON.parse keeps.
    const origin = parsed.kind === "link" ? parsed.origin : parsed.kind === "envelope" ? shopOrigin(parsed.envelope.statement.shop, { allowLocalHttp }) : null;
    if (origin) {
      const known = isSiteShop(origin) ? "" : ", which is not one of the shops on Firm Offer";
      pending.textContent = `This check contacts ${origin}${known}. Click "Check the offer" to start.`;
      pending.hidden = false;
    }
    button.focus();
  }
}
fresh.disabled = false;
document.documentElement.dataset.ready = "true";
