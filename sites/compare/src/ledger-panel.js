// The public promise ledger on the Firm Offer page (Task 15).
//
// The "In ledger" column shows, for each shop in the table, the number of its signed
// promises in the ledger (GET /ledger/promises of the API Worker), how many the shop kept
// or broke by its signed answer to a reservation, and how many deliveries the shop reported on
// time or late. A second line has the demo records: promises for a demo item and records that
// the operator added.
//
// After a reservation, the shop's signed answer goes to the ledger (POST /ledger/answers),
// which sets the stock outcome of the promise. The answer belongs to a promise that the
// buyer recorded with the Record button. When the buyer reserves first, the page keeps the
// answer with the signed offer (waiting-answers.js), also after a reload of the tab, and sends
// both after "Record". The ledger takes such an offer also when it expired in the meantime.
// When no row of the table shows a waiting offer, #ledger-waiting offers to record it.
//
// The buyer records promises with the page's own button, never through an agent: so no
// model carries the numbers of a record. The button opens a dialog that lists each record
// as the ledger keeps it: shop, item, price, delivery date and the times of the promise.
// The record has no data of the buyer. Only after "Record" in the dialog does the page send
// one POST for each confirmed row. The POST carries the shop's signed envelope without a
// change, because the ledger server checks the signature itself (ledger-api.js). "Cancel"
// sends nothing. Text from a shop goes into the page as text, never as HTML.

import { countText } from "./count-text.js";
import { readShopPromises, recordAnswer, recordEnvelope } from "./ledger-api.js";
import { reputationLines } from "./reputation.js";
import { formatDate, formatPrice, formatTime } from "./format.js";
import { offerKey, openWaitingAnswers } from "./waiting-answers.js";

// What the page says when the ledger refuses a record.
const REFUSALS = {
  bad_answer_time: "the time of the answer does not fit the offer in the ledger",
  promise_not_found: "the ledger has no record of this offer",
  bad_signature: "the signature did not pass the check of the ledger",
  expired: "the offer expired",
  delivery_date_passed: "the delivery date of the offer is over",
  bad_offer_time: "the offer has a time in the future, so the ledger cannot count the shop's answers",
  key_unavailable: "the ledger could not get the key of the shop",
  wrong_shop: "the offer is signed for another shop",
  payload_too_large: "the signed offer is larger than the ledger takes",
  out_of_stock: "the offer is not a promise of stock",
  too_many_requests: "too many requests came from your network. The ledger takes new ones after one minute",
  too_many_requests_today: "too many requests came from your network today. The ledger takes new ones after 00:00 UTC",
  ledger_unreachable: "the ledger did not answer",
};

// What the page says about the outcome that a signed answer gave.
const OUTCOMES = {
  kept: "kept: the shop held the item for you",
  broken: "broken: the shop refused the reservation while its offer was valid",
};

// The refusals that do not change when the page sends the same data again. After any other
// one, such as no connection or a limit, the page keeps the signed answer for another try.
const FINAL_REFUSALS = new Set([
  "bad_signature", "wrong_shop", "out_of_stock", "expired", "delivery_date_passed", "promise_not_found", "bad_answer_time", "bad_request", "payload_too_large",
]);
const TRY_AGAIN = "The page keeps the shop's signed answer. Try again later.";

function field(name, text, value) {
  const dd = document.createElement("dd");
  dd.dataset.field = name;
  if (value !== undefined) dd.dataset.value = value;
  dd.textContent = text;
  return dd;
}

/**
 * Make the list item that shows one record as the ledger keeps it.
 */
function recordItem(record) {
  const { statement } = record.envelope;
  const li = document.createElement("li");
  li.dataset.shop = statement.shop;
  li.dataset.ref = statement.ref;
  const name = document.createElement("strong");
  name.dataset.field = "shop";
  name.textContent = record.shopName;
  const origin = document.createElement("span");
  origin.dataset.field = "shop_origin";
  origin.textContent = ` (${statement.shop})`;
  const list = document.createElement("dl");
  const pairs = [
    ["Item", field("item", statement.item.title, statement.item.id)],
    ["Price", field("price", formatPrice(statement.price), String(statement.price.amount_minor))],
    ["Delivery date", field("delivery_date", formatDate(statement.delivery_date), statement.delivery_date)],
    ["Promised at", field("issued_at", formatTime(statement.issued_at), statement.issued_at)],
    ["Valid until", field("expires_at", formatTime(statement.expires_at), statement.expires_at)],
  ];
  for (const [label, dd] of pairs) {
    const dt = document.createElement("dt");
    dt.textContent = label;
    list.append(dt, dd);
  }
  li.append(name, origin, list);
  return li;
}

/**
 * Make the count of one shop: a link to the shop's promise record (promises.html).
 */
function countLink(shop, text) {
  const link = document.createElement("a");
  link.className = "ledger-count";
  link.href = `promises.html?shop=${encodeURIComponent(shop)}`;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.title = "Promise record of this shop";
  link.textContent = text;
  return link;
}

/**
 * Add the ledger to the results section.
 *
 * section: the results section, with #results-rows, #ledger-record and #ledger-status. The
 *   page also has #ledger-waiting and #ledger-dialog with their parts.
 * currentRows: a function that returns the rows that the table shows now: Map
 *   shopOrigin -> RowResult of offer-resolver.js.
 * Return { newMessage, tableChanged, answered, locked }. Call newMessage() when a new message starts,
 * so the next table reads the counts again. Call tableChanged() after each new table. Call
 * answered(row, answer) with the reserved RowResult and the shop's signed answer.
 * locked(shopOrigin, ref) says if the promise is recorded or has an answer that waits.
 */
export function installLedgerPanel(section, { currentRows }) {
  const body = section.querySelector("#results-rows");
  const button = section.querySelector("#ledger-record");
  const status = section.querySelector("#ledger-status");
  const dialog = document.querySelector("#ledger-dialog");
  const list = dialog.querySelector("#ledger-dialog-list");
  const confirm = dialog.querySelector("#ledger-confirm");
  const cancel = dialog.querySelector("#ledger-cancel");
  const notice = document.querySelector("#ledger-waiting");
  const noticeText = notice.querySelector("#ledger-waiting-note");
  const noticeButton = notice.querySelector("#ledger-waiting-record");
  const noticeStatus = notice.querySelector("#ledger-waiting-status");

  // shopOrigin -> { status: "loading" | "error" } or { status: "ok", count, kept, broken, overdue, demo, delivery, waiting }.
  const summaries = new Map();
  // The promises that this page recorded, by offerKey(shop, ref).
  const recorded = new Set();
  // The promises that the ledger already has with other terms of the same shop, by offerKey.
  // They are not recorded, and the ledger never takes them.
  const conflicting = new Set();
  // The signed answers of reservations that the ledger does not have yet, by offerKey.
  const waiting = openWaitingAnswers();
  // The records that the open dialog shows. "Record" sends exactly these.
  let shown = [];
  let busy = false;

  function recordable() {
    const records = [];
    for (const row of currentRows().values()) {
      if (row.state !== "confirmed" || !row.envelope) continue;
      // The ledger refuses an offer that expired, except with a signed answer (below).
      if (Date.parse(row.envelope.statement?.expires_at) <= Date.now()) continue;
      const key = offerKey(row.shop.origin, row.ref);
      if (recorded.has(key) || conflicting.has(key)) continue;
      records.push({ shopName: row.shop.name, envelope: row.envelope });
    }
    const listed = new Set(records.map(keyOf));
    for (const entry of waiting.entries()) if (!listed.has(keyOf(entry))) records.push(entry);
    return records;
  }

  function keyOf({ envelope }) {
    return offerKey(envelope.statement.shop, envelope.statement.ref);
  }

  // Write to the status line that the buyer sees: the results are hidden after a reload.
  function say(text) {
    status.textContent = section.hidden ? "" : text;
    noticeStatus.textContent = section.hidden ? text : "";
  }

  // Show the notice when a waiting offer is not in the table.
  function redrawNotice() {
    const inTable = new Set([...currentRows().values()].map((row) => offerKey(row.shop.origin, row.ref)));
    const outside = waiting.entries().some((entry) => !inTable.has(keyOf(entry)));
    noticeText.hidden = !outside;
    noticeButton.hidden = !outside;
    noticeButton.disabled = busy;
    notice.hidden = !outside && noticeStatus.textContent === "";
  }

  function redraw() {
    for (const tr of body.querySelectorAll("tr[data-shop]")) {
      const target = tr.querySelector('[data-cell="ledger"]');
      if (!target) continue;
      const summary = summaries.get(tr.dataset.shop);
      const { signed, demo } = reputationLines(summary);
      if (summary?.status === "ok") target.replaceChildren(countLink(tr.dataset.shop, signed));
      else target.textContent = signed;
      if (demo) {
        const line = document.createElement("span");
        line.className = "ledger-demo";
        line.textContent = demo;
        target.append(line);
      }
      if (summary?.status === "ok") target.dataset.count = String(summary.count);
      else delete target.dataset.count;
      if (tr.dataset.ref && recorded.has(offerKey(tr.dataset.shop, tr.dataset.ref))) tr.dataset.recorded = "true";
      else delete tr.dataset.recorded;
    }
    button.disabled = busy || recordable().length === 0;
    redrawNotice();
  }

  async function load(shop) {
    summaries.set(shop, { status: "loading" });
    redraw();
    try {
      const { count, kept, broken, overdue, demo, delivery, watchdog } = await readShopPromises(shop);
      summaries.set(shop, { status: "ok", count, kept, broken, overdue, demo, delivery, waiting: watchdog?.waiting });
    } catch (error) {
      console.warn("The ledger did not answer for", shop, error);
      summaries.set(shop, { status: "error" });
    }
    redraw();
  }

  // True after a new message starts: the next table reads every count again. A message
  // that asks no shop keeps the last table, so the counts of that table stay shown.
  let stale = false;

  function tableChanged() {
    const reload = stale;
    stale = false;
    for (const shop of currentRows().keys()) {
      if (reload || !summaries.has(shop)) load(shop);
    }
    redraw();
  }

  function newMessage() {
    stale = true;
    say("");
    redrawNotice();
  }

  /**
   * Send the waiting answer of a recorded promise and return the sentence that says what it
   * did. The answer waits on when the ledger can still take it later.
   */
  async function sendAnswer(key) {
    const result = await recordAnswer(waiting.get(key).answer);
    if (!result.sent) {
      const refusal = `The ledger did not take the shop's signed answer: ${REFUSALS[result.reason] ?? result.reason}.`;
      if (!FINAL_REFUSALS.has(result.reason)) return `${refusal} ${TRY_AGAIN}`;
      waiting.remove(key);
      return refusal;
    }
    waiting.remove(key);
    return outcomeText(result, key);
  }

  function conflictText(name) {
    return `${name} also signed this offer code with other terms. The ledger keeps the terms that it recorded first, not the terms of your offer.`;
  }

  function outcomeText(result, key) {
    if (result.changed && OUTCOMES[result.outcome]) {
      const text = `The shop's signed answer set the stock outcome in the ledger: ${OUTCOMES[result.outcome]}.`;
      return conflicting.has(key) ? `${text} This outcome is for the terms in the ledger.` : text;
    }
    return "The shop's signed answer did not change the outcome in the ledger.";
  }

  /**
   * Take the shop's signed answer to a reservation of this row. Keep it first, so that a
   * reload does not lose it. Send it now when the promise is recorded, or after the buyer
   * records the promise.
   */
  async function answered(row, answer) {
    const key = offerKey(row.shop.origin, row.ref);
    waiting.add({ shopName: row.shop.name, envelope: row.envelope, answer });
    if (!recorded.has(key) && !conflicting.has(key)) {
      say("Record the promise to send the shop's signed answer to the ledger.");
      redraw();
      return;
    }
    // Send the answer also when the ledger has other terms for the code. The ledger decides by
    // the terms and the times that it recorded, so the answer can still give no outcome.
    const sent = await sendAnswer(key);
    say(conflicting.has(key) ? `${conflictText(row.shop.name)} ${sent}` : sent);
    await load(row.shop.origin);
  }

  // The buyer reports the delivery of a demo item on the page of the shop, in another tab
  // (delivery-link.js). When the buyer comes back to this tab, read the counts of that shop again.
  const reportedShops = new Set();
  body.addEventListener("click", (event) => {
    const link = event.target.closest?.("a.delivery-link");
    if (link) reportedShops.add(link.closest("tr").dataset.shop);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    for (const shop of reportedShops) load(shop);
  });

  function openDialog() {
    shown = recordable();
    if (shown.length === 0) {
      // The last waiting offer got too old after the page showed the button.
      redraw();
      return;
    }
    list.replaceChildren(...shown.map(recordItem));
    dialog.showModal();
  }
  button.addEventListener("click", openDialog);
  noticeButton.addEventListener("click", openDialog);

  cancel.addEventListener("click", () => {
    shown = [];
    dialog.close();
  });
  // Escape closes the dialog like "Cancel".
  dialog.addEventListener("cancel", () => {
    shown = [];
  });

  confirm.addEventListener("click", async () => {
    const records = shown;
    shown = [];
    dialog.close();
    if (records.length === 0) return;
    busy = true;
    say("Recording the promises…");
    redraw();
    const refused = [];
    const outcomes = [];
    const conflicts = [];
    let keeps = false;
    let done = 0;
    for (const record of records) {
      const key = keyOf(record);
      const result = await recordEnvelope(record.envelope, waiting.get(key)?.answer);
      if (result.recorded) {
        if (result.otherTerms) {
          conflicts.push(conflictText(record.shopName));
          conflicting.add(key);
        } else {
          done += 1;
          recorded.add(key);
        }
        if (result.outcome) {
          waiting.remove(key);
          outcomes.push(outcomeText(result, key));
        } else if (waiting.has(key)) {
          outcomes.push(await sendAnswer(key));
        }
      } else {
        refused.push(`${record.shopName}: ${REFUSALS[result.reason] ?? "the ledger refused the record"}`);
        if (FINAL_REFUSALS.has(result.reason)) waiting.remove(key);
        else if (waiting.has(key)) keeps = true;
      }
    }
    const parts = [];
    if (done > 0) parts.push(`${countText(done, "promise")} recorded in the public ledger.`);
    if (refused.length > 0) parts.push(`Not recorded: ${refused.join(", ")}.`);
    parts.push(...conflicts, ...outcomes);
    if (keeps) parts.push(TRY_AGAIN);
    say(parts.join(" "));
    busy = false;
    await Promise.all([...new Set(records.map((record) => record.envelope.statement.shop))].map(load));
  });

  /**
   * Return true when the promise shop + ref is recorded, or when a signed answer to its
   * reservation waits for the record. The delivery options round never replaces such a row.
   */
  function locked(shop, ref) {
    const key = offerKey(shop, ref);
    return recorded.has(key) || waiting.has(key);
  }

  redraw();
  return { newMessage, tableChanged, answered, locked };
}
