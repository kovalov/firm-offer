// The reservation write that a signing shop shares with the Firm Offer page.
//
// The Firm Offer page opens the bridge of this shop in a window of its own (a popup on
// this origin). The bridge runs reserve_offer only in such a window
// (runtime/action-transport.js, serveActionBridge). This module shows the offer from the
// shop's own server in that window. The buyer confirms or cancels there. The request asks
// for no personal data. The calling page gets back the reservation id or a reason, and the
// shop's signed answer when the shop server gave one. The page sends that answer to the
// promise ledger, which sets the stock outcome of the promise from it.

import { BRAND, SHOP_NAME } from "../shop-config.js";

const HOLD_MINUTES = 15;

const REASONS = {
  not_found: `${SHOP_NAME} has no offer with this code.`,
  expired: "This offer expired. Ask for a new offer on the comparison page.",
  out_of_stock: "This item is out of stock now. Nothing was reserved.",
  duplicate: "This offer is already reserved. One offer gives one reservation.",
  too_many_reservations: `You already hold several units at ${SHOP_NAME}. Nothing was reserved. Each hold ends after ${HOLD_MINUTES} minutes. Try again then.`,
  unavailable: `${SHOP_NAME} could not make the reservation now. Nothing was reserved. Try again later.`,
};

function api(path) {
  return new URL(path, import.meta.url).href;
}

function element(tag, text = "", className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function formatPrice({ amount_minor, currency }) {
  const format = new Intl.NumberFormat("en-IE", { style: "currency", currency });
  return format.format(amount_minor / 10 ** format.resolvedOptions().maximumFractionDigits);
}

function formatDate(isoDate) {
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    .format(new Date(Date.UTC(year, month - 1, day)));
}

function formatTime(isoTime) {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" }).format(new Date(isoTime));
}

function hostOf(origin) {
  try {
    return new URL(origin).host;
  } catch {
    return "another site";
  }
}

/**
 * Prepare the window: title, stylesheet, header and an empty main section.
 * Return the main section.
 */
function prepareWindow() {
  document.title = `${SHOP_NAME}: confirm your reservation`;
  document.documentElement.dataset.brand = BRAND;
  const sheet = document.createElement("link");
  sheet.rel = "stylesheet";
  sheet.href = new URL("../shop.css", import.meta.url).href;
  document.head.append(sheet);
  const header = element("header", "", "shop-header");
  header.append(element("h1", SHOP_NAME), element("p", "This is a demo shop. It sells nothing and takes no payments.", "demo-note"));
  const main = element("main", "", "reserve-window");
  document.body.replaceChildren(header, main);
  return main;
}

/**
 * Show why the shop did not reserve. Resolve with { ok: false, reason } when the buyer
 * clicks Close, so the buyer can read the reason before the window closes.
 */
function showRefusal(main, reason) {
  return new Promise((resolve) => {
    const box = element("section", "", "reserve-refusal");
    box.setAttribute("role", "alert");
    box.dataset.reason = reason;
    const close = element("button", "Close");
    close.type = "button";
    close.addEventListener("click", () => resolve({ ok: false, reason }), { once: true });
    box.append(element("h2", "Not reserved"), element("p", REASONS[reason] ?? REASONS.unavailable), close);
    main.replaceChildren(box);
    close.focus();
  });
}

async function readOffer(ref) {
  const response = await fetch(api(`/api/offers/${encodeURIComponent(ref)}`), { cache: "no-store" });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`The shop server answered ${response.status}.`);
  return response.json();
}

async function postReservation(ref) {
  const response = await fetch(api("/api/reservations"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ref }),
  });
  let body = null;
  try {
    body = await response.json();
  } catch {
    // Not JSON: the reason stays "unavailable".
  }
  const answer = body?.answer && typeof body.answer === "object" ? { answer: body.answer } : {};
  if (response.status === 201 && typeof body?.reservation_id === "string") return { reservationId: body.reservation_id, ...answer };
  if (response.status === 409 && typeof body?.reason === "string" && REASONS[body.reason]) return { reason: body.reason, ...answer };
  // Not a signed refusal: the limit of one visitor says nothing about the stock.
  if (response.status === 429 && body?.error === "too_many_reservations") return { reason: "too_many_reservations" };
  return { reason: "unavailable" };
}

/**
 * Show the offer and wait for the buyer. Resolve with the result of the action.
 */
function showOffer(main, statement, caller) {
  return new Promise((resolve) => {
    const intro = element("section", "", "reserve-intro");
    intro.append(
      element("h2", "Confirm your reservation"),
      element("p", `The page on ${caller} asked ${SHOP_NAME} to reserve this offer for you. ${SHOP_NAME} holds one unit for ${HOLD_MINUTES} minutes. We do not ask for your name, address or payment here.`),
    );
    const summary = element("dl", "", "reserve-summary");
    summary.setAttribute("aria-label", "The offer you reserve");
    const lines = [
      ["Item", statement.item.title],
      ["Price", formatPrice(statement.price)],
      ["Delivery to", statement.city],
      ["Delivery by", formatDate(statement.delivery_date)],
      ["Offer code", statement.ref],
      ["Offer valid until", formatTime(statement.expires_at)],
    ];
    for (const [term, value] of lines) summary.append(element("dt", term), element("dd", value));
    const confirm = element("button", "Confirm reservation");
    confirm.type = "button";
    const cancel = element("button", "Cancel", "secondary");
    cancel.type = "button";
    const buttons = element("div", "", "reserve-buttons");
    buttons.append(confirm, cancel);
    main.replaceChildren(intro, summary, buttons);
    confirm.focus();

    let done = false;
    cancel.addEventListener("click", () => {
      if (done) return;
      done = true;
      main.replaceChildren(element("p", "Cancelled. Nothing was reserved. This window closes now."));
      resolve({ ok: false, reason: "cancelled" });
    });
    confirm.addEventListener("click", async () => {
      if (done) return;
      done = true;
      confirm.disabled = true;
      cancel.disabled = true;
      let result;
      try {
        result = await postReservation(statement.ref);
      } catch {
        result = { reason: "unavailable" };
      }
      if (result.reservationId) {
        main.replaceChildren(
          element("h2", "Reserved"),
          element("p", `Your reservation is ${result.reservationId}. This window closes now.`),
        );
        resolve({ reserved: true, reservation_id: result.reservationId, ...(result.answer ? { answer: result.answer } : {}) });
      } else if (result.answer) {
        // The shop signed the refusal. Give it to the page at once: the buyer may close the
        // window without "Close", and the ledger needs the signed answer. The window still
        // shows the reason until it closes.
        showRefusal(main, result.reason);
        resolve({ ok: false, reason: result.reason, answer: result.answer });
      } else {
        resolve(await showRefusal(main, result.reason));
      }
    });
  });
}

/**
 * Run reserve_offer in the shop's window: check the offer, then ask the buyer.
 */
async function reserveOffer({ ref }, context) {
  const main = prepareWindow();
  main.append(element("p", "Reading the offer…"));
  let envelope;
  try {
    envelope = await readOffer(ref);
  } catch {
    return showRefusal(main, "unavailable");
  }
  if (!envelope?.statement) return showRefusal(main, "not_found");
  const { statement } = envelope;
  if (statement.kind !== "offer") return showRefusal(main, "out_of_stock");
  if (Date.parse(statement.expires_at) <= Date.now()) return showRefusal(main, "expired");
  return showOffer(main, statement, hostOf(context?.callerOrigin));
}

/**
 * The action definition. Only the Firm Offer page may call it, from its Reserve button.
 * It is not in the manifest's agentTools, so no agent can call it.
 */
export function reserveAction() {
  return {
    name: "reserve_offer",
    description:
      `Reserve one signed offer of ${SHOP_NAME} by its offer code. A window opens on the ${SHOP_NAME} site. ` +
      "The buyer checks the offer there and confirms or cancels. Asks for no personal data. " +
      "Returns reserved true and reservation_id, or ok false and a reason.",
    effect: "write",
    availability: "top-level",
    // A write is never shared with every site. Only the comparison page reserves.
    callerOrigins: ["{{origin:compare}}"],
    confirmsInWindow: true,
    inputSchema: {
      type: "object",
      properties: {
        ref: {
          type: "string",
          // The runtime schema has no "pattern". The shop server checks the format.
          minLength: 8,
          maxLength: 8,
          description: "The offer code from a website_request_offer result.",
        },
      },
      required: ["ref"],
      additionalProperties: false,
    },
    execute: reserveOffer,
  };
}
