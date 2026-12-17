// The Firm Offer page: the request form, the runtime chat and the result table.
//
// The form sends its request through the runtime chat, so the buyer sees each consent
// card and the work of the agents there. The deadline and the maximum price stay on this
// page. They go only into engine.slyData (private data that no agent prompt and no shop
// request gets), never into the message text.

import { installConsentGate } from "./consent-gate.js";
import { setOfferCheck } from "./offer-check.js";
import { resolveRefs } from "./offer-resolver.js";
import { renderResults, rowsForModel } from "./results-table.js";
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

  // The request of the current message, as the buyer typed it in the form. A message
  // typed in the chat has no form data.
  let request = null;
  let pendingRequest = null;
  let checkedThisRun = false;

  async function check(refs) {
    const rows = await resolveRefs(refs, SHOPS, gate);
    checkedThisRun = true;
    renderResults(results, rows, request ?? { product: "Your request", city: "the city you named", deadline: null });
    return rowsForModel(rows);
  }
  setOfferCheck(check);

  trace.addEventListener("event", (event) => {
    const detail = event.detail;
    if (detail?.kind !== "run") return;
    if (detail.phase === "start") {
      checkedThisRun = false;
      request = pendingRequest;
      pendingRequest = null;
    } else if (detail.phase === "end" && !checkedThisRun) {
      // The model did not call check_offers. The shops that the buyer allowed or declined
      // still get a row: without a reference that the model carried, none is confirmed.
      check([]).catch((error) => console.warn("The offer check failed", error));
    }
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
