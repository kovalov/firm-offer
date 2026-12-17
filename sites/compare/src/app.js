// The Firm Offer page: the request form, the runtime chat and the result table.
//
// The form sends its request through the runtime chat, so the buyer sees each consent
// card and the work of the agents there. The deadline and the maximum price stay on this
// page. They go only into engine.slyData (private data that no agent prompt and no shop
// request gets), never into the message text.

import { installConsentGate } from "./consent-gate.js";
import { setOfferCheck } from "./offer-check.js";
import { resolveRefs } from "./offer-resolver.js";
import { installReserveWindow, reserveOffer } from "./reserve.js";
import { renderResults, rowsForModel, updateReserveCells } from "./results-table.js";
import { SHOPS } from "./shops.js";

const GREETING = "Fill in the form, or name a product and a delivery city here. I ask each shop for a firm offer after you agree.";

function readForm(form) {
  const data = new FormData(form);
  const maxPrice = Number(data.get("max_price_eur"));
  return {
    product: String(data.get("product") ?? "").trim(),
    city: String(data.get("city") ?? ""),
    deadline: String(data.get("deadline") ?? "") || null,
    maxPriceEur: Number.isFinite(maxPrice) && maxPrice > 0 ? maxPrice : null,
  };
}

async function start() {
  const status = document.querySelector("#assistant-status");
  const form = document.querySelector("#request-form");
  const results = document.querySelector("#results");
  const siteBase = new URL("./", import.meta.url).href;

  let booted;
  try {
    const { boot } = await import("./runtime/index.js");
    booted = await boot("#agent-app", {
      originUrl: siteBase,
      sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", siteBase).href,
    });
  } catch (error) {
    status.textContent = "The assistant could not load. Reload the page to try again.";
    console.error("Assistant startup failed", error);
    return;
  }
  const { engine, trace } = booted;
  // boot() mounted the runtime chat, so its consent card is in engine.onConsent now.
  const gate = installConsentGate(engine);
  // Mounting the chat set the runtime's window prompt. The Reserve button needs its own.
  installReserveWindow();

  // The request of the current message, as the buyer typed it in the form. A message
  // typed in the chat has no form data.
  let request = null;
  let pendingRequest = null;
  // The references that the model gave to check_offers in this message, and the number
  // of the message, so a late result does not show under the next request.
  let runRefs = [];
  let message = 0;
  // The state that the table shows now, so the same result is not read twice.
  let shownKey = null;
  let shownRows = new Map();
  // The reservations of this page, by offer ref. A new table keeps them, so a row that the
  // buyer reserved still shows the reservation. One reservation is open at a time.
  const reservations = new Map();
  let reserving = false;
  const resultRows = results.querySelector("#results-rows");
  const redrawReserve = () => updateReserveCells(resultRows, reservations, reserving);

  function stateKey(refs) {
    const events = gate.runtimeEvents();
    return JSON.stringify([
      [...refs].sort(),
      [...gate.allowedHosts()].sort(),
      [...gate.declinedHosts()].sort(),
      ...["skipped", "innerSkips", "failed", "failedTools"].map((name) => [...events[name]].sort()),
    ]);
  }

  // Read and show the rows for these references. A result without rows does not replace
  // the table: a message that asked no shop keeps the last table.
  async function resolveAndShow(refs) {
    const key = stateKey(refs);
    if (key === shownKey) return shownRows;
    const started = message;
    const rows = await resolveRefs(refs, SHOPS, gate);
    if (rows.size > 0 && started === message) {
      renderResults(results, rows, request ?? { product: "Your request", city: "the city you named", deadline: null });
      redrawReserve();
      shownKey = key;
      shownRows = rows;
    }
    return rows;
  }

  async function check(refs) {
    runRefs.push(...refs);
    return rowsForModel(await resolveAndShow(runRefs));
  }
  setOfferCheck(check);

  trace.addEventListener("event", (event) => {
    const detail = event.detail;
    if (detail?.kind !== "run") return;
    if (detail.phase === "start") {
      runRefs = [];
      message += 1;
      shownKey = null;
      request = pendingRequest;
      pendingRequest = null;
      if (!request) {
        // A message typed in the chat has no form limits. Do not keep the old ones.
        delete engine.slyData.deadline;
        delete engine.slyData.max_price_eur;
      }
    } else if (detail.phase === "end") {
      // Check again when the message ends. A check_offers call can run before the buyer
      // answers a consent card, and the model can also skip check_offers. Each shop that
      // the buyer allowed or declined then still gets a row. Without a reference that the
      // model carried, no row is confirmed.
      resolveAndShow(runRefs)
        .catch((error) => console.warn("The offer check failed", error));
    }
  });

  resultRows.addEventListener("click", (event) => {
    const button = event.target.closest?.('button[data-action="reserve"]');
    if (!button || reserving) return;
    const tr = button.closest("tr");
    const row = shownRows.get(tr?.dataset.shop);
    if (row?.state !== "confirmed" || row.ref !== tr.dataset.ref) return;
    const ref = row.ref;
    reserving = true;
    reservations.set(ref, { status: "pending" });
    // No await before reserveOffer: the browser opens the shop's window only in the click.
    const reservation = reserveOffer(row.shop, ref);
    redrawReserve();
    reservation.then((result) => {
      reservations.set(ref, result.reserved
        ? { status: "reserved", reservation_id: result.reservation_id }
        : { status: result.reason === "cancelled" ? "cancelled" : result.reason });
    }).finally(() => {
      reserving = false;
      redrawReserve();
    });
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const input = document.querySelector("#ns-input");
    const send = document.querySelector("#ns-send");
    if (!input || !send || send.textContent !== "Send") {
      status.textContent = "Wait until the assistant finishes the current request.";
      return;
    }
    const values = readForm(form);
    if (!values.product) return;
    pendingRequest = { product: values.product, city: values.city, deadline: values.deadline };
    // Private limits of the buyer. The comparison rule (Task 12) reads them here.
    engine.slyData.deadline = values.deadline;
    engine.slyData.max_price_eur = values.maxPriceEur;
    input.value = `Find firm offers for ${values.product} delivered to ${values.city}.`;
    send.click();
  });

  status.textContent = "Assistant connected to this page.";
  form.querySelector("button[type=submit]").disabled = false;
  const first = document.querySelector("#ns-msgs .ns-msg.bot");
  if (first) first.textContent = GREETING;
}

start();
