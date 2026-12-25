// Draw the result table from the checked rows (offer-resolver.js).
// Prices and dates come only from the statement that the code checked. Text from a shop
// goes into the page as text, never as HTML. The order of the rows comes from the
// comparison rule (shared/compare.js, rankRows) with the buyer's private limits.

import { countText } from "./count-text.js";
import { rankRows } from "./shared/compare.js";
import { linkParts } from "./shared/explain-links.js";
import { sameName } from "./shared/request-match.js";
import { formatDate, formatPrice, formatTime } from "./format.js";
import { NOT_ASKED, askedRows } from "./unasked-shops.js";
import { markBadgeExpiry, trustBadge } from "./trust-badge.js";

const REASONS = {
  no_offer_ref: "The shop gave no signed offer.",
  not_sold: "The shop does not sell this product. Its catalog has no item with this name.",
  too_many_requests: "The shop got too many requests from you. Try again later.",
  offer_not_found: "The page found no offer for the code of this shop.",
  bad_signature: "The signed offer of the shop did not pass the check.",
  expired: "The offer expired. Ask for new offers.",
  not_yet_valid: "The shop signed the offer with a time in the future.",
  wrong_shop: "The offer is signed for another shop.",
  city_mismatch: "The shop's signed offer is for another delivery city.",
  item_mismatch: "The shop's signed offer is for an item that does not match your product.",
  currency_mismatch: "The shop signed a price in another currency. This page compares only prices in EUR.",
  delivery_before_offer: "The shop signed a delivery date before the day of the offer, so the promise cannot be true.",
  key_unavailable: "The shop sent a signed offer, but the page found no public key of the shop to check it.",
  shop_unreachable: "The shop did not answer.",
  [NOT_ASKED]: "The assistant did not ask this shop.",
  consent_declined: "You declined to contact this shop.",
  skipped_by_runtime: "The assistant runtime stopped the call to this shop: a limit for one request, or a call that loops back.",
};

// What the reserve cell says after the buyer used the Reserve button.
const RESERVE_NOTES = {
  pending: "Confirm or cancel in the shop's window.",
  cancelled: "You cancelled. Nothing was reserved.",
  not_found: "The shop has no offer with this code.",
  expired: "The offer expired. Ask for new offers.",
  out_of_stock: "The item is out of stock now. Nothing was reserved.",
  duplicate: "This offer is already reserved.",
  too_many_reservations: "You already hold several units at this shop. Each hold ends after 15 minutes. Try again then.",
  unavailable: "The shop could not make the reservation. Nothing was reserved.",
  popup_blocked: "Your browser blocked the shop's window. Allow pop-ups for this page, then try again.",
  window_closed: "The shop's window closed. Check with the shop before you try again.",
  failed: "The reservation did not work. Check with the shop before you try again.",
};

// Why a confirmed offer is outside the buyer's limits (rankRows, group 2).
const FILTERS = {
  after_deadline: "The delivery is after the date you need.",
  over_max_price: "The price is over your maximum price.",
};

// A confirmed offer that the shop then refused to reserve. Both statements have a signature.
const REFUSED_STATE = "Confirmed, then refused";
const REFUSED_NOTE = "The shop signed this offer. Then it signed that it does not hold the item for you.";
const UNSIGNED_NOTE = "The shop gave no signed answer that proves this reservation.";

const STATES = {
  confirmed: "Confirmed",
  unconfirmed: "Not confirmed",
  out_of_stock: "Out of stock",
};

export function reasonText(reason) {
  return REASONS[reason] ?? "The offer could not be checked.";
}

// The formatters live in format.js. The page modules import them from there; this module
// gives them again for the code that imports them from here.
export { formatDate, formatPrice, formatTime } from "./format.js";

// The column names. On a narrow screen each row becomes a card, and each cell shows its
// column name from data-label (compare.css).
const LABELS = {
  state: "State",
  price: "Price",
  delivery: "Delivery",
  note: "Note",
  ledger: "In ledger",
  reserve: "Reserve",
};

function cell(text, attributes = {}) {
  const td = document.createElement("td");
  td.textContent = text;
  td.setAttribute("role", "cell");
  for (const [name, value] of Object.entries(attributes)) td.setAttribute(name, value);
  const label = LABELS[attributes["data-cell"]];
  if (label) td.dataset.label = label;
  return td;
}

// The time that is left on each confirmed offer. One timer for the page: each new table
// stops the timer of the table before it. The countdown changes the text. When an offer
// expires, the timer calls onExpire with the shop origin of the row on each tick. The page
// then changes the row to "unconfirmed" with the reason "expired", except a row with an
// open or finished reservation.
let countdownTimer = null;

export function expiryText(expiresAt, now = Date.now()) {
  const until = formatTime(expiresAt);
  const left = Math.floor((Date.parse(expiresAt) - now) / 1000);
  if (left <= 0) return `Expired at ${until}. Ask for new offers.`;
  const minutes = Math.floor(left / 60);
  const seconds = left % 60;
  return `Valid for ${minutes > 0 ? `${minutes} min ` : ""}${seconds} s, until ${until}.`;
}

function updateCountdowns(root, onExpire) {
  for (const details of root.querySelectorAll("details.trust-badge")) markBadgeExpiry(details);
  const spans = [...root.querySelectorAll(".expiry[data-expires-at]")];
  const expired = [];
  for (const span of spans) {
    span.textContent = expiryText(span.dataset.expiresAt);
    const isExpired = Date.parse(span.dataset.expiresAt) <= Date.now();
    span.dataset.expired = String(isExpired);
    const shop = span.closest("tr[data-shop]")?.dataset.shop;
    if (isExpired && shop) expired.push(shop);
  }
  // onExpire can draw a new table, so call it after the loop.
  for (const shop of expired) onExpire?.(shop);
  // onExpire can draw a new table: count the countdowns that are on the page now.
  return root.querySelectorAll(".expiry[data-expires-at]").length;
}

function startCountdowns(root, onExpire) {
  clearInterval(countdownTimer);
  countdownTimer = null;
  if (updateCountdowns(root, onExpire) > 0 && countdownTimer === null) {
    countdownTimer = setInterval(() => updateCountdowns(root, onExpire), 1000);
  }
}

// The note of a confirmed row: why it is outside the buyer's limits, if it is, and the
// time that is left on the offer.
function noteWithExpiry(filterText, expiresAt) {
  const td = cell(filterText ? `${filterText} ` : "", { "data-cell": "note" });
  const expiry = document.createElement("span");
  expiry.className = "expiry";
  expiry.dataset.expiresAt = expiresAt;
  expiry.textContent = expiryText(expiresAt);
  td.append(expiry);
  return td;
}

// The note for each label of optionLabel (compare.js), for a set of 2 or more checked
// options. The code sets the label from the checked prices and dates, never from the
// shop's terms word. A set with one checked option gets no label: there is no choice.
const OPTION_LABELS = {
  cheapest: (count) => `Cheapest of ${count} signed options.`,
  fastest: (count) => `Fastest of ${count} signed options.`,
  chosen: (count) => `Chosen from ${count} signed options.`,
};

/**
 * The note of a row that round 2 chose from an option set: why the page chose this offer,
 * and the price and date of each other signed option of the set.
 */
function optionNote(row) {
  const wrap = document.createElement("span");
  wrap.className = "option-choice";
  if (row.optionCount < 2) return wrap;
  wrap.append(document.createTextNode(`${(OPTION_LABELS[row.optionLabel] ?? OPTION_LABELS.chosen)(row.optionCount)} `));
  const others = (row.options ?? []).filter((option) => option.ref !== row.ref);
  if (others.length > 0) {
    const details = document.createElement("details");
    details.className = "option-list";
    const summary = document.createElement("summary");
    summary.textContent = "Other options";
    const list = document.createElement("ul");
    for (const option of others) {
      const item = document.createElement("li");
      item.textContent = `${formatPrice(option.statement.price)}, delivery by ${formatDate(option.statement.delivery_date)}`;
      list.append(item);
    }
    details.append(summary, list);
    wrap.append(details);
  }
  return wrap;
}

// What the shop signed, when the heading does not say it: the item, when its title is not the
// product of the request, and the city, when the page does not know the city of the request.
function signedFor(statement, request) {
  const parts = [];
  if (!request.city || !sameName(statement.item.title, request.product)) parts.push(statement.item.title);
  if (!request.city) parts.push(`delivery to ${statement.city}`);
  if (parts.length === 0) return null;
  const span = document.createElement("span");
  span.className = "signed-for";
  span.textContent = `Signed for ${parts.join(", ")}.`;
  return span;
}

// How long before the date of the buyer the item arrives, such as "2 days early".
function daysEarly(date, deadline) {
  const days = Math.round((Date.parse(deadline) - Date.parse(date)) / 86_400_000);
  if (!(days > 0)) return null;
  const span = document.createElement("span");
  span.className = "days-early";
  span.textContent = `${countText(days, "day")} early`;
  return span;
}

/**
 * The answer to the question of the buyer, above the table. A shop counts when its checked offer is
 * inside the limits of the buyer and the shop did not refuse it later (group 1 of rankRows).
 */
export function answerText(rows, deadline) {
  const good = rows.filter((row) => row.group === 1);
  const until = deadline ? ` by ${formatDate(deadline)}` : "";
  if (good.length === 0) return `No signed offer${until || " for this request"}`;
  // "1 of 3" is true only when the assistant asked all three.
  const everyShop = rows.every((row) => row.reason !== NOT_ASKED && row.reason !== "consent_declined");
  const shops = everyShop ? `${good.length} of ${countText(rows.length, "shop")}` : countText(good.length, "shop");
  return deadline ? `${shops} can deliver${until}` : `${shops} signed an offer`;
}

// A price or delivery cell of a row without an offer. It holds "—" for screen readers
// that read the table by column. The card hides it (data-empty), so the card has no empty line.
function emptyCell(name) {
  return cell("—", { "data-cell": name, "data-empty": "true" });
}

// openBadges: the refs of the rows whose "Signature verified" disclosure is open.
// request: the request of the heading, for signedFor.
function rowElement(row, request, openBadges = new Set()) {
  const tr = document.createElement("tr");
  // The stylesheet draws each row as a card, so the roles say what the table elements are.
  tr.setAttribute("role", "row");
  tr.dataset.shop = row.shop;
  tr.dataset.state = row.state;
  tr.dataset.group = String(row.group);
  if (row.filterReason) tr.dataset.filter = row.filterReason;
  const name = document.createElement("th");
  name.scope = "row";
  name.setAttribute("role", "rowheader");
  name.textContent = row.shopName;
  name.dataset.label = "Shop";
  // The word goes in its own span, so the stylesheet can put the state mark before it.
  const state = cell("", { "data-cell": "state" });
  const word = document.createElement("span");
  word.className = "state-word";
  word.textContent = row.refused ? REFUSED_STATE : STATES[row.state] ?? STATES.unconfirmed;
  if (row.refused) tr.dataset.refused = row.refused;
  state.append(word);
  tr.append(name, state);

  if (row.state === "confirmed") {
    const { statement } = row;
    tr.dataset.ref = row.ref;
    // "Signature verified" goes in the note, under the countdown: the state, price and date
    // cells stay one line, also in the phone card.
    // The time that is left on a refused offer does not help the buyer.
    const note = row.refused ? cell(REFUSED_NOTE, { "data-cell": "note" }) : noteWithExpiry(FILTERS[row.filterReason], statement.expires_at);
    if (row.key) note.append(trustBadge(row, { open: openBadges.has(row.ref) }));
    if (row.optionCount) {
      tr.dataset.options = String(row.optionCount);
      tr.dataset.optionLabel = row.optionLabel;
      note.prepend(optionNote(row));
    }
    const signed = signedFor(statement, request);
    if (signed) note.prepend(signed);
    const early = row.group === 1 ? daysEarly(statement.delivery_date, request.deadline) : null;
    if (early) note.prepend(early);
    tr.append(
      cell(formatPrice(statement.price), { "data-cell": "price", "data-amount-minor": String(statement.price.amount_minor) }),
      cell(formatDate(statement.delivery_date), { "data-cell": "delivery", "data-date": statement.delivery_date }),
      note,
    );
  } else if (row.state === "out_of_stock") {
    tr.dataset.ref = row.ref;
    const alternative = row.statement.alternative;
    const note = cell(alternative ? `The shop suggests ${alternative.title}.` : "The shop has no alternative.", { "data-cell": "note" });
    const signed = signedFor(row.statement, request);
    if (signed) note.prepend(signed);
    tr.append(emptyCell("price"), emptyCell("delivery"), note);
  } else {
    // An offer that expired on the page keeps its ref, so the ledger column can still mark it.
    if (row.ref) tr.dataset.ref = row.ref;
    tr.dataset.reason = row.reason;
    tr.append(emptyCell("price"), emptyCell("delivery"), cell(reasonText(row.reason), { "data-cell": "note" }));
  }
  tr.append(cell("", { "data-cell": "ledger" }), cell("", { "data-cell": "reserve" }));
  return tr;
}

function reserveNote(status, text) {
  const note = document.createElement("span");
  note.className = "reserve-note";
  note.dataset.status = status;
  note.textContent = text;
  return note;
}

/**
 * Fill the reserve cell of each confirmed row.
 *
 * body: the tbody of the result table.
 * reservations: Map ref -> { status, reservation_id?, signed?, deliveryLink? }. signed says that
 *   the shop's signed answer proves the reservation (reservation-result.js). status is "pending",
 *   "reserved" or a reason from RESERVE_NOTES. deliveryLink is the address where the buyer of a
 *   demo item can report its delivery (delivery-link.js).
 * busy: true while one reservation is open. Then every Reserve button is disabled, so
 *   one click opens one shop window at most.
 */
export function updateReserveCells(body, reservations, busy) {
  for (const tr of body.querySelectorAll("tr[data-state]")) {
    const target = tr.querySelector('[data-cell="reserve"]');
    if (!target) continue;
    delete tr.dataset.reserved;
    if (tr.dataset.state !== "confirmed") {
      target.replaceChildren();
      continue;
    }
    const reservation = reservations.get(tr.dataset.ref);
    if (reservation?.status === "reserved") {
      tr.dataset.reserved = reservation.reservation_id;
      target.replaceChildren(document.createTextNode(`Reserved: ${reservation.reservation_id}`));
      if (!reservation.signed) target.append(reserveNote("unsigned", UNSIGNED_NOTE));
      if (reservation.deliveryLink) {
        const link = document.createElement("a");
        link.className = "delivery-link";
        link.href = reservation.deliveryLink;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = "Report the delivery (demo)";
        target.append(link);
      }
      continue;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Reserve";
    button.dataset.action = "reserve";
    button.disabled = busy;
    // The shop signed that it does not hold this offer: the buyer needs a new one.
    const parts = tr.dataset.refused ? [] : [button];
    if (reservation) parts.push(reserveNote(reservation.status, RESERVE_NOTES[reservation.status] ?? RESERVE_NOTES.failed));
    target.replaceChildren(...parts);
  }
}

/**
 * Order the rows with the comparison rule.
 *
 * rows: Map shopOrigin -> RowResult from offer-resolver.js, where row.shop is the shop
 *   entry of shops.js.
 * limits: { deadline: "YYYY-MM-DD" | null, maxPriceMinor: integer | null }.
 * Return the RankedRow list of rankRows: row.shop is the shop origin, row.shopName its
 * name, and each row has group (1 to 4) and maybe filterReason.
 */
export function rankResults(rows, limits) {
  const input = [...rows.values()].map((row) => ({ ...row, shop: row.shop.origin, shopName: row.shop.name }));
  return rankRows(input, limits);
}

/**
 * Show the rows in the results section.
 *
 * section: the results section. It holds #results-heading, #results-status, #results-rows
 * (the tbody of #results-table) and #results-explanation.
 * rows: the ranked rows (rankResults), in the order to show.
 * request: { product, city, deadline } as the buyer typed them. city is null when the page does
 * not know it (a message typed in the chat). Then each row says what the shop signed.
 * onExpire: optional, called with a shop origin when the offer of a confirmed row expired.
 */
export function renderResults(section, rows, request, { onExpire } = {}) {
  const heading = section.querySelector("#results-heading");
  const status = section.querySelector("#results-status");
  const table = section.querySelector("#results-table");
  const body = section.querySelector("#results-rows");
  const parts = [request.product];
  if (request.city) parts.push(`delivery to ${request.city}`);
  if (request.deadline) parts.push(`needed by ${formatDate(request.deadline)}`);
  heading.textContent = parts.join(", ");
  // A new table keeps each "Signature verified" disclosure open that was open before.
  const openBadges = new Set([...body.querySelectorAll("details.trust-badge[open]")].map((details) => details.dataset.ref));
  body.replaceChildren(...rows.map((row) => rowElement(row, request, openBadges)));
  // The first row is the best one when it is inside the limits of the buyer (rankRows).
  if (rows[0]?.group === 1) body.firstElementChild.dataset.best = "true";
  const answer = section.querySelector("#results-answer");
  if (answer) answer.textContent = rows.length === 0 ? "No shop was asked" : answerText(rows, request.deadline);
  startCountdowns(body, onExpire);
  table.hidden = rows.length === 0;
  const checked = askedRows(rows).length;
  const notAsked = rows.length - checked;
  const counts = [`${countText(checked, "shop")} checked.`];
  if (notAsked > 0) counts.push(`${countText(notAsked, "shop")} not asked.`);
  status.textContent = rows.length === 0 ? "No shop was asked in this request." : counts.join(" ");
  section.hidden = false;
}

/**
 * Show the explanation of the result under the table.
 * guarded: { text, replaced } from guardExplanation, or null to clear it.
 */
export function showExplanation(section, guarded) {
  const target = section.querySelector("#results-explanation");
  // A Markdown link of the model becomes a link only to a shop origin of this table
  // (explain-links.js). Every part goes into the page as text, never as HTML.
  const origins = [...section.querySelectorAll("#results-rows tr[data-shop]")].map((tr) => tr.dataset.shop);
  target.replaceChildren(
    ...linkParts(guarded?.text ?? "", origins).map((part) => {
      if (!part.href) return document.createTextNode(part.text);
      const link = document.createElement("a");
      link.href = part.href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = part.text;
      return link;
    }),
  );
  target.dataset.replaced = String(guarded?.replaced ?? false);
  target.hidden = !guarded?.text;
}

/**
 * The rows that the model gets back from check_offers: no prices and no dates. The link
 * is the shop's origin from shops.js, never an address from the model's text. A shop that the
 * assistant did not ask is a finding of the page, so the model does not get its row.
 */
export function rowsForModel(rows) {
  return {
    rows: askedRows([...rows.values()]).map((row) => ({
      shop_name: row.shop.name,
      link: row.shop.origin,
      // The model knows three states. A refused offer is not one to count on.
      state: row.refused ? "unconfirmed" : row.state,
      reason: row.refused ? "refused" : row.state === "unconfirmed" ? row.reason : null,
    })),
  };
}
