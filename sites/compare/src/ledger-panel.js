// The public promise ledger on the Firm Offer page (Task 15).
//
// The "In ledger" column shows, for each shop in the table, the number of its promises in
// the ledger (GET /ledger/promises of the API Worker). The kept and broken outcomes are
// demo data, and the page says so.
//
// The buyer records promises with the page's own button, never through an agent: so no
// model carries the numbers of a record. The button opens a dialog that lists each record
// as the ledger keeps it: shop, item, price, delivery date and the times of the promise.
// The record has no data of the buyer. Only after "Record" in the dialog does the page send
// one POST for each confirmed row. The POST carries the shop's signed envelope without a
// change, because the ledger server checks the signature itself (ledger-api.js). "Cancel"
// sends nothing. Text from a shop goes into the page as text, never as HTML.

import { countText } from "./count-text.js";
import { readShopPromises, recordEnvelope } from "./ledger-api.js";
import { formatDate, formatPrice, formatTime } from "./results-table.js";

// What the page says when the ledger refuses a record.
const REFUSALS = {
  bad_signature: "the signature did not pass the check of the ledger",
  expired: "the offer expired",
  key_unavailable: "the ledger could not get the key of the shop",
  wrong_shop: "the offer is signed for another shop",
  out_of_stock: "the offer is not a promise of stock",
  ledger_unreachable: "the ledger did not answer",
};

function recordKey(shop, ref) {
  return `${shop} ${ref}`;
}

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

function ledgerText(summary) {
  if (!summary || summary.status === "loading") return "…";
  if (summary.status === "error") return "Not available";
  const text = countText(summary.count, "promise");
  if (summary.kept + summary.broken === 0) return text;
  return `${text}: ${summary.kept} kept, ${summary.broken} broken`;
}

/**
 * Add the ledger to the results section.
 *
 * section: the results section, with #results-rows, #ledger-record, #ledger-status,
 *   #ledger-dialog, #ledger-dialog-list, #ledger-confirm and #ledger-cancel.
 * currentRows: a function that returns the rows that the table shows now: Map
 *   shopOrigin -> RowResult of offer-resolver.js.
 * Return { newMessage, tableChanged }. Call newMessage() when a new message starts, so the
 * next table reads the counts again. Call tableChanged() after each new table.
 */
export function installLedgerPanel(section, { currentRows }) {
  const body = section.querySelector("#results-rows");
  const button = section.querySelector("#ledger-record");
  const status = section.querySelector("#ledger-status");
  const dialog = section.querySelector("#ledger-dialog");
  const list = section.querySelector("#ledger-dialog-list");
  const confirm = section.querySelector("#ledger-confirm");
  const cancel = section.querySelector("#ledger-cancel");

  // shopOrigin -> { status: "loading" | "error" } or { status: "ok", count, kept, broken }.
  const summaries = new Map();
  // The promises that this page recorded, by recordKey(shop, ref).
  const recorded = new Set();
  // The records that the open dialog shows. "Record" sends exactly these.
  let shown = [];
  let busy = false;

  function recordable() {
    const records = [];
    for (const row of currentRows().values()) {
      if (row.state !== "confirmed" || !row.envelope) continue;
      // The ledger refuses an offer that expired. A reserved row stays confirmed after that.
      if (Date.parse(row.envelope.statement?.expires_at) <= Date.now()) continue;
      if (recorded.has(recordKey(row.shop.origin, row.ref))) continue;
      records.push({ shopName: row.shop.name, envelope: row.envelope });
    }
    return records;
  }

  function redraw() {
    for (const tr of body.querySelectorAll("tr[data-shop]")) {
      const target = tr.querySelector('[data-cell="ledger"]');
      if (!target) continue;
      const summary = summaries.get(tr.dataset.shop);
      target.textContent = ledgerText(summary);
      if (summary?.status === "ok") target.dataset.count = String(summary.count);
      else delete target.dataset.count;
      if (tr.dataset.ref && recorded.has(recordKey(tr.dataset.shop, tr.dataset.ref))) tr.dataset.recorded = "true";
      else delete tr.dataset.recorded;
    }
    button.disabled = busy || recordable().length === 0;
  }

  async function load(shop) {
    summaries.set(shop, { status: "loading" });
    redraw();
    try {
      const { count, kept, broken } = await readShopPromises(shop);
      summaries.set(shop, { status: "ok", count, kept, broken });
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
    status.textContent = "";
  }

  button.addEventListener("click", () => {
    shown = recordable();
    if (shown.length === 0) return;
    list.replaceChildren(...shown.map(recordItem));
    dialog.showModal();
  });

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
    status.textContent = "Recording the promises…";
    redraw();
    const refused = [];
    let done = 0;
    for (const record of records) {
      const { statement } = record.envelope;
      const result = await recordEnvelope(record.envelope);
      if (result.recorded) {
        done += 1;
        recorded.add(recordKey(statement.shop, statement.ref));
      } else {
        refused.push(`${record.shopName}: ${REFUSALS[result.reason] ?? "the ledger refused the record"}`);
      }
    }
    const parts = [];
    if (done > 0) parts.push(`${countText(done, "promise")} recorded in the public ledger.`);
    if (refused.length > 0) parts.push(`Not recorded: ${refused.join(", ")}.`);
    status.textContent = parts.join(" ");
    busy = false;
    await Promise.all([...new Set(records.map((record) => record.envelope.statement.shop))].map(load));
  });

  return { newMessage, tableChanged };
}
