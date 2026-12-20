// The Firm Offer page: the request form, the runtime chat and the result table.
//
// The form sends its request through the runtime chat, so the buyer sees each consent
// card and the work of the agents there. The deadline and the maximum price stay on this
// page. They go only into engine.slyData (private data that no agent prompt and no shop
// request gets), never into the message text. The page code uses them to order the rows
// (rankRows). The explanation under the table is the main agent's answer, after
// guardExplanation removed any number that the page did not check. When the guard
// replaced the answer, the chat bubble of the answer gets the same checked text.

import { installConsentGate } from "./consent-gate.js";
import { installLedgerPanel } from "./ledger-panel.js";
import { installModelNotice } from "./model-notice.js";
import { setOfferCheck } from "./offer-check.js";
import { resolveRefs } from "./offer-resolver.js";
import { fillFromAddress, fillQuickRequest } from "./request-link.js";
import { installResultsLayout } from "./results-layout.js";
import { installReserveWindow, reserveOffer } from "./reserve.js";
import { installRogueDemo, rogueDemoRequested } from "./rogue-demo.js";
import { rankResults, renderResults, rowsForModel, showExplanation, updateReserveCells } from "./results-table.js";
import { guardExplanation } from "./shared/explain-guard.js";
import { linkParts } from "./shared/explain-links.js";
import { SHOPS } from "./shops.js";

const FRONT_AGENT = "firm_offer_assistant";
// The runtime chat bubbles that are not an answer of the agent.
const ANSWER_BUBBLE = ".ns-msg.bot:not(.ns-consent):not(.ns-turn-status):not(.ns-private-note):not(.ns-linker)";

/**
 * Put the checked text into the chat bubble of the main agent's answer.
 *
 * The runtime draws the answer bubble itself, after the message ends. So wait until the
 * runtime gives its Send button back (the turn is over), then replace the text of the last
 * answer bubble after the last message of the buyer. Return a function that stops the wait,
 * for a new message that starts before the turn is over.
 */
function replaceAnswerBubble(text) {
  const msgs = document.querySelector("#ns-msgs");
  const send = document.querySelector("#ns-send");
  if (!msgs || !send) return () => {};
  const apply = () => {
    const users = msgs.querySelectorAll(".ns-msg.user");
    const lastUser = users[users.length - 1];
    const bubbles = [...msgs.querySelectorAll(ANSWER_BUBBLE)];
    const bubble = bubbles[bubbles.length - 1];
    if (!bubble) return;
    if (lastUser && !(lastUser.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
    bubble.textContent = text;
    bubble.dataset.guarded = "replaced";
  };
  if (send.textContent === "Send") {
    apply();
    return () => {};
  }
  const observer = new MutationObserver(() => {
    if (send.textContent !== "Send") return;
    observer.disconnect();
    apply();
  });
  observer.observe(send, { childList: true, characterData: true, subtree: true });
  return () => observer.disconnect();
}
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const GREETING = "Fill in the form, or name a product and a delivery city here. I ask each shop for a firm offer after you agree.";

function readForm(form) {
  const data = new FormData(form);
  const maxPrice = Number(data.get("max_price_eur"));
  const deadline = String(data.get("deadline") ?? "");
  return {
    product: String(data.get("product") ?? "").trim(),
    city: String(data.get("city") ?? ""),
    deadline: DATE.test(deadline) ? deadline : null,
    maxPriceEur: Number.isFinite(maxPrice) && maxPrice > 0 ? maxPrice : null,
  };
}

async function start() {
  const status = document.querySelector("#assistant-status");
  const form = document.querySelector("#request-form");
  const results = document.querySelector("#results");
  const siteBase = new URL("./", import.meta.url).href;
  fillFromAddress(form, location.search);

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
  // With ?rogue=1 the page asks the rogue demo network of Corner Gadget. All checks stay.
  const rogue = rogueDemoRequested(location.search)
    ? installRogueDemo({ network: engine.top.network, frontAgent: FRONT_AGENT, shops: SHOPS, results })
    : null;
  const shops = rogue?.shops ?? SHOPS;
  // boot() mounted the runtime chat, so its consent card is in engine.onConsent now.
  const gate = installConsentGate(engine);
  installModelNotice(trace, document.querySelector("#model-notice"), document.querySelector("#ns-newchat"));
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
  let shownRanked = [];
  // The request and the limits of the table that the page shows now.
  let shownRequest = null;
  let shownLimits = { deadline: null, maxPriceMinor: null };
  // The text of the main agent's answer in this message.
  let answer = null;
  // Stops a wait for the answer bubble of the last message (replaceAnswerBubble).
  let stopBubbleWait = () => {};
  // The reservations of this page, by offer ref. A new table keeps them, so a row that the
  // buyer reserved still shows the reservation. One reservation is open at a time.
  const reservations = new Map();
  let reserving = false;
  // The refs of reserved or pending rows whose offer expired (expireRow).
  const expiredKept = new Set();
  const resultRows = results.querySelector("#results-rows");
  const redrawReserve = () => updateReserveCells(resultRows, reservations, reserving);
  // The "In ledger" column and the button that records the confirmed promises.
  const ledger = installLedgerPanel(results, { currentRows: () => shownRows });
  // The results come first after the answer (results-layout.js).
  const layout = installResultsLayout({
    layout: document.querySelector(".layout"),
    results,
    assistant: document.querySelector("#assistant"),
    agentsPanel: document.querySelector("#agents-panel"),
  });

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
    const rows = await resolveRefs(refs, shops, gate);
    if (rows.size > 0 && started === message) {
      shownRequest = request ?? { product: "Your request", city: "the city you named", deadline: null, maxPriceMinor: null };
      shownLimits = { deadline: shownRequest.deadline, maxPriceMinor: shownRequest.maxPriceMinor };
      shownKey = key;
      showTable(rows);
    }
    return rows;
  }

  // Order and draw these rows with the limits of the shown request.
  function showTable(rows) {
    // A page limit that rankRows refuses is a fault of this page: show the rows without it.
    try {
      shownRanked = rankResults(rows, shownLimits);
    } catch (error) {
      console.warn("The comparison rule refused the limits", error);
      shownLimits = { deadline: null, maxPriceMinor: null };
      shownRanked = rankResults(rows, shownLimits);
    }
    shownRows = rows;
    renderResults(results, shownRanked, shownRequest, { onExpire: expireRow });
    redrawReserve();
    ledger.tableChanged();
  }

  function isExpired(row) {
    return Date.parse(row?.statement?.expires_at) <= Date.now();
  }

  // Show the main agent's answer under the table. The text must pass the guard twice:
  // as the page shows it (Markdown links become their labels, explain-links.js) and as the
  // runtime chat shows it (the raw answer, with the runtime's own Markdown rules). Else
  // the code's summary of the rows replaces it. The summary replaces it also when an
  // offer of the table expired, because the answer can still call that offer firm.
  function explain(text) {
    const origins = shownRanked.map((row) => row.shop);
    const shown = linkParts(text, origins).map((part) => part.text).join("");
    const expired = shownRanked.some((row) => row.reason === "expired");
    const passes = !expired && !guardExplanation(shown, shownRanked).replaced && !guardExplanation(text, shownRanked).replaced;
    const guarded = passes ? { text, replaced: false } : guardExplanation(null, shownRanked);
    showExplanation(results, guarded);
    // The chat must not show numbers that the table does not show.
    if (guarded.replaced) stopBubbleWait = replaceAnswerBubble(guarded.text);
  }

  // The offer of a confirmed row expired: the row becomes "unconfirmed" with the reason
  // "expired", so it has no Reserve button and "Record" skips it. A row with an open or a
  // finished reservation stays: the shop holds the item for that reservation.
  function expireRow(shop) {
    const row = shownRows.get(shop);
    if (row?.state !== "confirmed" || !isExpired(row)) return;
    const reservationStatus = reservations.get(row.ref)?.status;
    if (reservationStatus === "pending" || reservationStatus === "reserved") {
      // The row stays, but the ledger refuses the expired offer: turn "Record" off once.
      if (!expiredKept.has(row.ref)) {
        expiredKept.add(row.ref);
        ledger.tableChanged();
      }
      return;
    }
    // The same shape as an "unconfirmed" row of resolveRefs, with the ref of the offer:
    // no statement, so no price.
    showTable(new Map(shownRows).set(shop, { shop: row.shop, state: "unconfirmed", reason: "expired", ref: row.ref }));
    // An explanation that the model wrote for the old table can call the offer firm. Show
    // the code's summary of the rows instead (a text that is not a string gives it).
    const explanation = results.querySelector("#results-explanation");
    if (!explanation.hidden) {
      const summary = guardExplanation(null, shownRanked);
      showExplanation(results, summary);
      stopBubbleWait();
      stopBubbleWait = replaceAnswerBubble(summary.text);
    }
  }

  async function check(refs) {
    runRefs.push(...refs);
    return rowsForModel(await resolveAndShow(runRefs));
  }
  setOfferCheck(check);

  trace.addEventListener("event", (event) => {
    const detail = event.detail;
    if (detail?.kind === "agent_result" && detail.origin === location.host && detail.agent === FRONT_AGENT) {
      answer = String(detail.text ?? "");
      return;
    }
    if (detail?.kind !== "run") return;
    if (detail.phase === "start") {
      runRefs = [];
      message += 1;
      shownKey = null;
      ledger.newMessage();
      layout.working();
      answer = null;
      stopBubbleWait();
      showExplanation(results, null);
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
      const ended = message;
      resolveAndShow(runRefs)
        .then((rows) => {
          // Explain only a message that asked shops, under the table of that message.
          if (ended !== message) return;
          // A message without rows keeps the shown table, and the table comes first again.
          if (rows.size === 0) {
            if (!results.hidden) layout.answered({ scroll: false });
            return;
          }
          layout.answered();
          if (answer) explain(answer);
          rogue?.showReplies(gate);
        })
        .catch((error) => console.warn("The offer check failed", error));
    }
  });

  resultRows.addEventListener("click", (event) => {
    const button = event.target.closest?.('button[data-action="reserve"]');
    if (!button || reserving) return;
    const tr = button.closest("tr");
    const row = shownRows.get(tr?.dataset.shop);
    if (row?.state !== "confirmed" || row.ref !== tr.dataset.ref) return;
    // A background tab can run the countdown late: check the time on each click.
    if (isExpired(row)) {
      expireRow(tr.dataset.shop);
      return;
    }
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
      // The shop's signed answer goes to the ledger with the promise (ledger-panel.js).
      if (result.answer) ledger.answered(row.shop.origin, ref, result.answer);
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
    pendingRequest = {
      product: values.product,
      city: values.city,
      deadline: values.deadline,
      maxPriceMinor: values.maxPriceEur === null ? null : Math.round(values.maxPriceEur * 100),
    };
    // Private limits of the buyer. No agent prompt and no shop request gets them.
    engine.slyData.deadline = values.deadline;
    engine.slyData.max_price_eur = values.maxPriceEur;
    input.value = `Find firm offers for ${values.product} delivered to ${values.city}.`;
    send.click();
  });

  const quick = form.querySelector("#try-demo");
  quick.addEventListener("click", () => {
    fillQuickRequest(form);
    form.requestSubmit();
  });

  status.textContent = "Assistant connected to this page.";
  for (const button of [form.querySelector("button[type=submit]"), quick]) button.disabled = false;
  const first = document.querySelector("#ns-msgs .ns-msg.bot");
  if (first) first.textContent = GREETING;
}

start();
