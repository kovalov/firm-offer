// The promise record page: read the public ledger, check its hash chain here in the browser and
// show the promises of each shop with their outcomes. ?shop=<origin> shows one shop.
//
// The page never shows one score or a percentage: the numbers are small, and demo records are
// counted apart. All text of the ledger goes in as text, never as HTML.

import { countText } from "./count-text.js";
import { formatDate, formatPrice } from "./format.js";
import { bareOrigin } from "./ledger-api.js";
import { checkEntries, readEntries } from "./ledger-entries.js";
import { OUTCOMES, promiseRecords } from "./shared/promise-record.js";
import { SHOPS } from "./shops.js";

const OUTCOME_TEXT = { kept: "Kept", broken: "Broken", unknown: "No answer", open: "Open" };
const COUNT_TEXT = { kept: "kept", broken: "broken", unknown: "no answer", open: "open" };
const ORIGINS = [
  ["signed", "Signed by the shop"],
  ["demo-signed", "Signed by the shop, for a demo item that any visitor can order"],
  ["example", "Examples that the operator added, not signed"],
];
const ORIGIN_TEXT = { signed: "Signed", "demo-signed": "Signed, demo item", example: "Example, not signed" };

const status = document.querySelector("#record-status");
const list = document.querySelector("#records");
const filter = bareOrigin(new URLSearchParams(location.search).get("shop"));

function element(tag, text, attributes = {}) {
  const node = document.createElement(tag);
  if (text !== null) node.textContent = text;
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

function shopName(origin) {
  return SHOPS.find((shop) => shop.origin === origin)?.name ?? new URL(origin).host;
}

function showStatus(text, ok) {
  status.textContent = text;
  status.dataset.ok = String(ok);
}

function describe(promise) {
  return `${promise.item}, ${formatPrice(promise.price)}, delivery ${formatDate(promise.deliveryDate)}: ${OUTCOME_TEXT[promise.outcome].toLowerCase()}`;
}

/** One line of the record: the counts and one mark for each promise. */
function recordLine(label, promises, counts) {
  const line = element("div", null, { class: "record-line" });
  const text = element("p", `${label}: `);
  OUTCOMES.filter((outcome) => counts[outcome] > 0).forEach((outcome, index) => {
    if (index > 0) text.append(", ");
    text.append(element("strong", `${counts[outcome]} ${COUNT_TEXT[outcome]}`, { "data-outcome": outcome }));
  });
  text.append(".");
  const marks = element("ul", null, { class: "marks" });
  for (const promise of promises) {
    const item = element("li", null);
    item.append(element("span", null, { class: "mark", role: "img", "aria-label": describe(promise), title: describe(promise), "data-outcome": promise.outcome, "data-origin": promise.origin }));
    marks.append(item);
  }
  line.append(text, marks);
  return line;
}

function promiseRow(promise) {
  const row = element("tr", null, { "data-outcome": promise.outcome });
  const outcome = element("td", OUTCOME_TEXT[promise.outcome]);
  if (promise.delivery) {
    outcome.append(element("small", `Delivered ${promise.delivery.result === "late" ? "late" : "on time"}, ${formatDate(promise.delivery.on)} (the shop says so)`));
  }
  const item = element("th", promise.item, { scope: "row" });
  row.append(item, element("td", formatPrice(promise.price)), element("td", formatDate(promise.deliveryDate)), outcome, element("td", ORIGIN_TEXT[promise.origin]));
  return row;
}

function card({ shop, promises, counts }) {
  const section = element("section", null, { class: "verify-card record", "data-shop": shop });
  section.append(element("h2", shopName(shop)), element("p", shop, { class: "record-origin" }));
  for (const [origin, label] of ORIGINS) {
    if (counts[origin]) section.append(recordLine(label, promises.filter((promise) => promise.origin === origin), counts[origin]));
  }
  const details = element("details", null);
  details.open = Boolean(filter);
  const table = element("table", null);
  const head = element("tr", null);
  for (const title of ["Item", "Price", "Promised delivery", "Outcome", "Record"]) head.append(element("th", title, { scope: "col" }));
  const thead = element("thead", null);
  thead.append(head);
  const body = element("tbody", null);
  body.append(...promises.toReversed().map(promiseRow));
  table.append(thead, body);
  details.append(element("summary", `Show ${countText(promises.length, "promise")}`), table);
  section.append(details);
  return section;
}

async function start() {
  let entries;
  try {
    entries = await readEntries();
  } catch (error) {
    console.warn("The ledger did not answer", error);
    showStatus("The ledger did not answer. Reload the page to try again.", false);
    return;
  }
  const check = await checkEntries(entries);
  // Do not show counts from a ledger that failed the check.
  if (!check.ok) {
    showStatus(`This page checked the ledger, and it is not intact: ${check.reason}. The page does not show its records.`, false);
    return;
  }
  const signed = check.signed ? " and the ledger's signature" : "";
  showStatus(`Checked in your browser: ${countText(check.size, "entry", "entries")}${signed}. Every entry matches the hash chain. Head of the chain: ${check.head.slice(0, 16)}…`, true);
  const records = promiseRecords(entries).filter(({ shop }) => !filter || shop === filter);
  list.replaceChildren(...records.map(card));
  document.querySelector("#record-filter").hidden = !filter;
  if (records.length === 0) {
    list.append(element("p", filter ? `${filter} has no promises in the ledger yet.` : "The ledger has no promises yet.", { class: "verify-card", id: "record-empty" }));
  }
}

start().finally(() => {
  document.documentElement.dataset.ready = "true";
});
