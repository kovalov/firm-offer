// The last line of the example on the first screen: the counts of the public ledger now.
// Without an answer of the ledger, the line keeps its text from index.html.

import { countText } from "./count-text.js";
import { readEntries } from "./ledger-entries.js";
import { promiseRecords } from "./shared/promise-record.js";

/** Put the number of promises and their outcomes in front of the text of this element. */
export async function showLedgerCounts(element) {
  try {
    const records = promiseRecords(await readEntries());
    const all = records.flatMap((record) => record.promises);
    if (all.length === 0) return;
    const count = (outcome) => all.filter((promise) => promise.outcome === outcome).length;
    const link = document.createElement("a");
    link.href = "promises.html";
    link.textContent = `${countText(all.length, "promise")}, ${count("kept")} kept, ${count("broken")} broken`;
    const examples = all.filter((promise) => promise.origin === "example").length;
    // Most early records are examples of the operator. The line says so next to their counts.
    const note = examples > 0 ? ` (${examples} of them are unsigned examples)` : "";
    element.prepend("In the ledger now: ", link, `${note}. `);
  } catch (error) {
    console.warn("The ledger did not answer", error);
  }
}
