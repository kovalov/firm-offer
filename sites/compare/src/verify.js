// The check page: check one signed offer from a link or from pasted JSON.
//
// The page uses the code of the comparison page: checkOffer calls verifyEnvelope
// (shared/offer.js), and the reads go through the shop's action bridge and the shop's
// public key file (offer-resolver.js). The page reads only from the shop in the offer.
//
// A link to this page with ?offer=<offer link> starts the check at once only for a shop of
// this site (shops.js). For another shop, the page fills the field and waits for a click:
// the visitor decides to contact that site.

import { readKeys, readOffers } from "./offer-resolver.js";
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
};

const VERDICTS = {
  confirmed: (host) => `Confirmed: ${host} signed this offer`,
  out_of_stock: (host) => `Signed: ${host} says that the item is out of stock`,
  expired: () => "Signature valid: the offer expired",
  unconfirmed: () => "Not confirmed",
  invalid: () => "Not checked",
};
const KEY_TIMEOUT_MS = 15_000;
// The deployed page checks only shops on https. A page on this computer also checks local shops.
const allowLocalHttp = isLocalHost(location.hostname);

const form = document.querySelector("#verify-form");
const input = document.querySelector("#offer-input");
const button = form.querySelector("button");
const section = document.querySelector("#verify-result");
const verdict = document.querySelector("#verify-verdict");
const reason = document.querySelector("#verify-reason");
const details = document.querySelector("#verify-details");
const share = document.querySelector("#verify-share");
const shareLink = document.querySelector("#verify-share-link");
const originNote = document.querySelector("#verify-origin-note");
const pending = document.querySelector("#verify-pending");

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

function show(result) {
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

async function run() {
  pending.hidden = true;
  section.hidden = true;
  button.disabled = true;
  section.setAttribute("aria-busy", "true");
  try {
    const parsed = parseOfferInput(input.value, { allowLocalHttp });
    show(await checkOffer(parsed, { readOffer, readKeys: readShopKeys, now: new Date(), allowLocalHttp }));
  } finally {
    section.removeAttribute("aria-busy");
    button.disabled = false;
  }
}

// The note names the site of the text that the page filled in. A change of the text ends it.
input.addEventListener("input", () => {
  pending.hidden = true;
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  run();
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
document.documentElement.dataset.ready = "true";
