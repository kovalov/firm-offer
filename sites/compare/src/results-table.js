// Draw the result table from the checked rows (offer-resolver.js).
// Prices and dates come only from the statement that the code checked. Text from a shop
// goes into the page as text, never as HTML.

const REASONS = {
  no_offer_ref: "The shop gave no signed offer.",
  offer_not_found: "The page found no offer for the code of this shop.",
  bad_signature: "The signed offer of the shop did not pass the check.",
  expired: "The offer expired.",
  wrong_shop: "The offer is signed for another shop.",
  key_unavailable: "The public key of the shop is not available.",
  shop_unreachable: "The shop did not answer.",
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
  unavailable: "The shop could not make the reservation. Nothing was reserved.",
  popup_blocked: "Your browser blocked the shop's window. Allow pop-ups for this page, then try again.",
  window_closed: "The shop's window closed before it answered. Check with the shop before you try again.",
  failed: "The reservation did not work. Check with the shop before you try again.",
};

const STATES = {
  confirmed: "Confirmed",
  unconfirmed: "Not confirmed",
  out_of_stock: "Out of stock",
};

export function reasonText(reason) {
  return REASONS[reason] ?? "The offer could not be checked.";
}

/**
 * Format a price in minor units, such as 18900 EUR, as "€189.00".
 */
export function formatPrice({ amount_minor, currency }) {
  return new Intl.NumberFormat("en-IE", { style: "currency", currency }).format(amount_minor / 100);
}

function formatDate(isoDate) {
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    .format(new Date(Date.UTC(year, month - 1, day)));
}

function formatTime(isoTime) {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" }).format(new Date(isoTime));
}

function cell(text, attributes = {}) {
  const td = document.createElement("td");
  td.textContent = text;
  for (const [name, value] of Object.entries(attributes)) td.setAttribute(name, value);
  return td;
}

function rowElement(row) {
  const tr = document.createElement("tr");
  tr.dataset.shop = row.shop.origin;
  tr.dataset.state = row.state;
  const name = document.createElement("th");
  name.scope = "row";
  name.textContent = row.shop.name;
  tr.append(name, cell(STATES[row.state] ?? STATES.unconfirmed, { "data-cell": "state" }));

  if (row.state === "confirmed") {
    const { statement } = row;
    tr.dataset.ref = row.ref;
    tr.append(
      cell(formatPrice(statement.price), { "data-cell": "price", "data-amount-minor": String(statement.price.amount_minor) }),
      cell(formatDate(statement.delivery_date), { "data-cell": "delivery", "data-date": statement.delivery_date }),
      cell(`Valid until ${formatTime(statement.expires_at)}`, { "data-cell": "note" }),
    );
  } else if (row.state === "out_of_stock") {
    tr.dataset.ref = row.ref;
    const alternative = row.statement.alternative;
    const note = alternative ? `The shop suggests ${alternative.title}.` : "The shop has no alternative.";
    tr.append(cell("—", { "data-cell": "price" }), cell("—", { "data-cell": "delivery" }), cell(note, { "data-cell": "note" }));
  } else {
    tr.dataset.reason = row.reason;
    tr.append(cell("—", { "data-cell": "price" }), cell("—", { "data-cell": "delivery" }), cell(reasonText(row.reason), { "data-cell": "note" }));
  }
  tr.append(cell("", { "data-cell": "reserve" }));
  return tr;
}

/**
 * Fill the reserve cell of each confirmed row.
 *
 * body: the tbody of the result table.
 * reservations: Map ref -> { status, reservation_id? }. status is "pending", "reserved"
 *   or a reason from RESERVE_NOTES.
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
      continue;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Reserve";
    button.dataset.action = "reserve";
    button.disabled = busy;
    const parts = [button];
    if (reservation) {
      const note = document.createElement("span");
      note.className = "reserve-note";
      note.dataset.status = reservation.status;
      note.textContent = RESERVE_NOTES[reservation.status] ?? RESERVE_NOTES.failed;
      parts.push(note);
    }
    target.replaceChildren(...parts);
  }
}

/**
 * Show the rows in the results section.
 *
 * section: the results section. It holds #results-heading, #results-status and
 * #results-rows (the tbody of #results-table).
 * rows: Map shopOrigin -> RowResult.
 * request: { product, city, deadline } as the buyer typed them.
 */
export function renderResults(section, rows, request) {
  const heading = section.querySelector("#results-heading");
  const status = section.querySelector("#results-status");
  const table = section.querySelector("#results-table");
  const body = section.querySelector("#results-rows");
  const parts = [request.product, `delivery to ${request.city}`];
  if (request.deadline) parts.push(`needed by ${formatDate(request.deadline)}`);
  heading.textContent = parts.join(", ");
  body.replaceChildren(...[...rows.values()].map(rowElement));
  table.hidden = rows.size === 0;
  status.textContent = rows.size === 0 ? "No shop was asked in this request." : `${rows.size} shop(s) checked.`;
  section.hidden = false;
}

/**
 * The rows that the model gets back from check_offers: no prices and no dates. The link
 * is the shop's origin from shops.js, never an address from the model's text.
 */
export function rowsForModel(rows) {
  return {
    rows: [...rows.values()].map((row) => ({
      shop_name: row.shop.name,
      link: row.shop.origin,
      state: row.state,
      reason: row.state === "unconfirmed" ? row.reason : null,
    })),
  };
}
