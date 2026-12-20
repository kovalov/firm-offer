// "Shop owner (demo)" on the page of Volta Audio: three buttons that set the stock of the demo
// item on the shop's server (POST /api/demo/stock). The server keeps the stock, not this
// browser, so the next signed offer uses it on every site.

import { showCatalog } from "./shop.js";

const LEDGER_ENTRIES = "{{origin:compare}}/ledger/entries";
const ITEM_ID = "echo-mini";

const panel = document.querySelector("#shop-owner");
const status = panel.querySelector("#owner-status");
const buttons = [...panel.querySelectorAll("button[data-stock]")];

function ledgerNote(ledger) {
  if (!ledger?.recorded) return [" The public ledger did not confirm this change."];
  const link = document.createElement("a");
  link.href = `${LEDGER_ENTRIES}?after=${ledger.seq - 1}&limit=1`;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = `entry ${ledger.seq} of the public ledger`;
  return [" This change is ", link, "."];
}

async function setStock(stock) {
  for (const button of buttons) button.disabled = true;
  status.textContent = "Changing the stock…";
  try {
    const response = await fetch("/api/demo/stock", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ item_id: ITEM_ID, stock }),
    });
    if (response.status === 429) {
      const wait = response.headers.get("retry-after") === "60" ? "Wait one minute" : "Wait one day";
      status.textContent = `Too many changes. ${wait}, then try again.`;
      return;
    }
    if (!response.ok) throw new Error(`The shop server answered ${response.status}.`);
    const { ledger } = await response.json();
    status.replaceChildren(`Echo Mini now has ${stock} ${stock === 1 ? "unit" : "units"} that a buyer can reserve.`, ...ledgerNote(ledger));
    await showCatalog();
  } catch (error) {
    status.textContent = "The shop did not confirm the change. Look at the stock in the catalog, then try again.";
    console.warn("Stock change failed", error);
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}

for (const button of buttons) button.addEventListener("click", () => setStock(Number(button.dataset.stock)));
