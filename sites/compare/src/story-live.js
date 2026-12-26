// The promise record on the first page: one line for each shop, and the counts of the public ledger
// now. Without an answer of the ledger, the line keeps its text from index.html.

import { countText } from "./count-text.js";
import { readEntries } from "./ledger-entries.js";
import { promiseRecords } from "./shared/promise-record.js";
import { SHOPS } from "./shops.js";

const count = (promises, outcome) => promises.filter((promise) => promise.outcome === outcome).length;
const outcomes = (promises) => `${count(promises, "kept")} kept, ${count(promises, "broken")} broken`;

/** One line of the list: the shop, and the outcomes of the promises that it signed. */
function shopLine(shop, promises) {
  const item = document.createElement("li");
  const name = document.createElement("strong");
  name.textContent = shop.name;
  const signed = promises.filter((promise) => promise.origin !== "example");
  if (signed.length === 0) {
    const none = document.createElement("span");
    none.textContent = "No signed promises";
    item.append(name, none);
    return item;
  }
  const link = document.createElement("a");
  link.href = `promises.html?shop=${encodeURIComponent(shop.origin)}`;
  link.textContent = outcomes(signed);
  item.append(name, link);
  return item;
}

/**
 * Put the number of promises and their outcomes in front of the text of this element, and one
 * line for each shop of the page into the list.
 */
export async function showLedger(element, list) {
  try {
    const records = promiseRecords(await readEntries());
    const all = records.flatMap((record) => record.promises);
    if (all.length === 0) return;
    const link = document.createElement("a");
    link.href = "promises.html";
    link.textContent = `${countText(all.length, "promise")}, ${outcomes(all)}`;
    const examples = all.filter((promise) => promise.origin === "example").length;
    // Most early records are examples of the operator. The line says so next to their counts.
    const note = examples > 0 ? ` (${examples} of them are unsigned examples)` : "";
    element.prepend("In the ledger now: ", link, `${note}. `);
    const usual = SHOPS.filter((shop) => shop.expected !== false);
    list.replaceChildren(...usual.map((shop) => shopLine(shop, records.find((record) => record.shop === shop.origin)?.promises ?? [])));
    list.hidden = false;
  } catch (error) {
    console.warn("The ledger did not answer", error);
  }
}
