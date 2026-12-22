// The page "Check your shop": the owner of a shop types its address and sees which parts of
// SHOP-KIT.md work. The steps and their texts are in shared/shop-check.js. This module gives
// them the network: the key file with fetch, and the action bridge with the bridge client of
// the runtime, as on the comparison page.
//
// A link with ?shop=<address> only fills the field. The check starts after a click, because
// it contacts a site and the shop signs a sample offer.

import { ActionBridgeClient } from "./runtime/action-transport.js";
import { KEY_PATH, isLocalHost, offerLink } from "./shared/offer-verify.js";
import { BRIDGE_PATH, STEPS, checkShop, parseShopAddress } from "./shared/shop-check.js";

const TIMEOUT_MS = 15_000;
const KIT = "https://github.com/kovalov/firm-offer/blob/main/SHOP-KIT.md";
const STEP_NAMES = {
  key: "Public key",
  bridge: "Action bridge",
  actions: "Offer actions",
  offer: "Sample offer",
  signature: "Signature",
};
// The part of SHOP-KIT.md that explains how to make each step work.
const KIT_STEPS = {
  key: { title: "Step 3. Publish your public key", anchor: "step-3-publish-your-public-key" },
  bridge: { title: "Step 4. Let agents ask for offers", anchor: "step-4-let-agents-ask-for-offers" },
  actions: { title: "Step 4. Let agents ask for offers", anchor: "step-4-let-agents-ask-for-offers" },
  offer: { title: "Step 2. Sign offers from live stock", anchor: "step-2-sign-offers-from-live-stock" },
  signature: { title: "Step 2. Sign offers from live stock", anchor: "step-2-sign-offers-from-live-stock" },
};
const STATE_WORDS = { running: "Checking…", pass: "✓ Ready", warn: "! Note", fail: "✕ Fix this", skipped: "– Not checked" };
// The deployed page checks only shops on https. A page on this computer also checks local shops.
const allowLocalHttp = isLocalHost(location.hostname);

const form = document.querySelector("#shop-form");
const button = form.querySelector("button");
const error = document.querySelector("#shop-error");
const pending = document.querySelector("#shop-pending");
const section = document.querySelector("#shop-result");
const verdict = document.querySelector("#shop-verdict");
const list = document.querySelector("#shop-steps");
const offer = document.querySelector("#shop-offer");
const next = document.querySelector("#shop-next");
const share = document.querySelector("#shop-share");
const shareLink = document.querySelector("#shop-share-link");

function withTimeout(promise) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("The shop did not answer in 15 seconds.")), TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function readKeyFile(origin) {
  const url = `${origin}${KEY_PATH}`;
  const options = { cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(TIMEOUT_MS) };
  try {
    const response = await fetch(url, options);
    return { status: response.status, redirected: response.redirected, text: await response.text() };
  } catch {
    // The browser gives the same error for a site that does not answer and for an answer
    // without the CORS header. A request in the mode "no-cors" fails only for the first one.
    try {
      await fetch(url, { ...options, mode: "no-cors" });
      return { failure: "blocked" };
    } catch {
      return { failure: "unreachable" };
    }
  }
}

async function openBridge(origin) {
  const client = new ActionBridgeClient(`${origin}${BRIDGE_PATH}`, new URL(origin).host);
  try {
    await withTimeout(client.connect(false));
  } catch (failure) {
    client.dispose();
    throw failure;
  }
  return {
    catalog: () => withTimeout(client.request("catalog")),
    call: (name, args) => withTimeout(client.request("execute", { name, args, requestId: crypto.randomUUID() })),
    close: () => client.dispose(),
  };
}

function link(text, href) {
  const a = document.createElement("a");
  a.textContent = text;
  a.href = href;
  return a;
}

function showStep(id, { state, text = "" }) {
  const item = list.querySelector(`[data-step="${id}"]`);
  item.dataset.state = state;
  item.querySelector(".step-state").textContent = STATE_WORDS[state];
  const line = item.querySelector(".step-text");
  line.textContent = text;
  if (state === "fail") {
    const { title, anchor } = KIT_STEPS[id];
    line.append(" See ", link(title, `${KIT}#${anchor}`), ".");
  }
}

function resetSteps() {
  list.replaceChildren(
    ...STEPS.map((id) => {
      const item = document.createElement("li");
      item.dataset.step = id;
      for (const [tag, name] of [["span", "step-state"], ["span", "step-name"], ["p", "step-text"]]) {
        const part = document.createElement(tag);
        part.className = name;
        item.append(part);
      }
      item.querySelector(".step-name").textContent = STEP_NAMES[id];
      return item;
    }),
  );
  for (const id of STEPS) showStep(id, { state: "running" });
  for (const part of [offer, next, share]) part.hidden = true;
}

function formatPrice({ amount_minor: amount, currency }) {
  const format = new Intl.NumberFormat("en", { style: "currency", currency });
  return format.format(amount / 10 ** format.resolvedOptions().maximumFractionDigits);
}

function showOffer(origin, statement, ref) {
  const rows = [
    ["Signed item", statement.item.title],
    ["Price", statement.price && formatPrice(statement.price)],
    ["Delivery", statement.delivery_date ? `${statement.city}, ${statement.delivery_date}` : statement.city],
    ["Valid until", statement.expires_at],
  ].filter(([, value]) => value);
  offer.replaceChildren(
    ...rows.flatMap(([term, value]) => {
      const dt = document.createElement("dt");
      dt.textContent = term;
      const dd = document.createElement("dd");
      dd.textContent = value;
      return [dt, dd];
    }),
  );
  offer.hidden = false;
  const page = new URL("verify.html", location.href);
  page.searchParams.set("offer", offerLink(origin, ref));
  next.replaceChildren("Anybody can check this offer: ", link("open it on the check page", page.href), ".");
  next.hidden = false;
}

function showResult(origin, result) {
  const { host } = new URL(origin);
  const failed = STEPS.filter((id) => result.steps[id].state === "fail").length;
  section.dataset.state = result.ready ? "ready" : "not_ready";
  if (result.ready) verdict.textContent = `${host} is ready for firm offers`;
  else if (failed) verdict.textContent = `${host} is not ready yet: ${failed} ${failed === 1 ? "step" : "steps"} to fix`;
  else verdict.textContent = `${host}: the check is not complete`;
  if (result.statement) showOffer(origin, result.statement, result.ref);
  const page = new URL("check-shop.html", location.href);
  page.searchParams.set("shop", origin);
  shareLink.href = page.href;
  shareLink.textContent = page.href;
  share.hidden = false;
}

async function run() {
  pending.hidden = true;
  const { shop, product, city } = form.elements;
  const origin = parseShopAddress(shop.value, { allowLocalHttp });
  error.hidden = origin !== null;
  error.textContent = origin ? "" : "This is not the address of a shop site. Type an address on https, such as https://shop.example.";
  if (origin) shop.removeAttribute("aria-invalid");
  else {
    shop.setAttribute("aria-invalid", "true");
    section.hidden = true;
    shop.focus();
    return;
  }
  button.disabled = true;
  delete section.dataset.state;
  verdict.textContent = `Checking ${origin}`;
  resetSteps();
  section.hidden = false;
  try {
    showResult(origin, await checkShop(origin, { product: product.value, city: city.value, readKeyFile, openBridge, onStep: showStep }));
    // The owner needs these fields when the bridge does not name an item or a city.
    if (list.querySelector('[data-step="offer"][data-state="skipped"]') && list.querySelector('[data-step="actions"]:not([data-state="fail"], [data-state="skipped"])')) {
      document.querySelector("#shop-sample").open = true;
    }
  } finally {
    button.disabled = false;
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  run();
});
form.elements.shop.addEventListener("input", () => {
  pending.hidden = true;
});

const fromLink = new URLSearchParams(location.search).get("shop");
if (fromLink) {
  form.elements.shop.value = fromLink;
  const origin = parseShopAddress(fromLink, { allowLocalHttp });
  if (origin) {
    pending.textContent = `This check contacts ${origin}. Click "Check the shop" to start.`;
    pending.hidden = false;
  }
  button.focus();
}
document.documentElement.dataset.ready = "true";
