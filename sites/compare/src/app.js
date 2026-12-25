// The Firm Offer page: the request form, the runtime chat and the result table.
//
// The form sends its request through the runtime chat, so the buyer sees each consent
// card and the work of the agents there. The deadline and the maximum price stay on this
// page. They go only into engine.slyData (private data that no agent prompt and no shop
// request gets), never into the message text. When the buyer writes a limit in the product
// field or in the chat, the page stops that text (limit-notice.js). The page code uses the
// private limits to order the rows (rankRows). The explanation under the table is the main
// agent's answer, after guardExplanation refused a number that the page did not check, or a
// state of a shop that the table does not show. When the guard replaced the answer, the chat
// bubble of the answer gets the same checked text.

import { installAskingShops } from "./asking-shops.js";
import { installAssistantWindow } from "./assistant-window.js";
import { asksForOptions, namesShop, sameOffers } from "./chat-request.js";
import { installConsentGate } from "./consent-gate.js";
import { deliveryLink } from "./delivery-link.js";
import { installLedgerPanel } from "./ledger-panel.js";
import { installLimitNotices } from "./limit-notice.js";
import { installModelNotice } from "./model-notice.js";
import { installNoModelBadge } from "./no-model-badge.js";
import { setOfferCheck } from "./offer-check.js";
import { resolveRefs } from "./offer-resolver.js";
import { installOptionsNetworks } from "./options-networks.js";
import { NOT_ASKED, addUnaskedShops, askedRows, withAskedLater } from "./unasked-shops.js";
import { fillFromAddress, limitDeadline } from "./request-link.js";
import { installResultsLayout } from "./results-layout.js";
import { installReserveWindow, reserveOffer } from "./reserve.js";
import { installRogueDemo, rogueDemoRequested } from "./rogue-demo.js";
import { rankResults, renderResults, rowsForModel, showExplanation, updateReserveCells } from "./results-table.js";
import { mergeOptionRows, refusalKey, usableLimits, withRefusals } from "./shared/compare.js";
import { reservationState } from "./shared/reservation-result.js";
import { showLedger } from "./story-live.js";
import { guardExplanation } from "./shared/explain-guard.js";
import { cityInText } from "./shared/request-match.js";
import { linkParts } from "./shared/explain-links.js";
import { SCRIPT_NOTICE, isAllowanceMessage, isScriptHelp, splitScriptNotice } from "./shared/model-allowance.js";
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
// The text in the place of an answer that asked no shop and did not pass the guard.
const REMOVED_ANSWER = "The page removed this answer, because it has a number, a date or a shop state that the page did not check.";
// The products that the form suggests. Longer names first, so a short name does not cut a long one.
const PRODUCTS = [...document.querySelectorAll("#demo-products option")].map((option) => option.value).sort((a, b) => b.length - a.length);

// With one of these in the answer, the last number of a product name can be a price or a date:
// "Ember ANC 700 €", "Drift Buds 2 January". Then the names stay, and the guard reads each number.
const MONEY_OR_DATE = /\p{Sc}|\b(?:eur|euros?|usd|dollars?|gbp|pounds?|cents?|bucks|quid|uah|hryvnias?|pln|zloty|chf|jpy|yen|k|grand|hundred|thousand|million|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/iu;

// What can follow a product name: marks, then the end of the text, a space after a punctuation
// mark, or a known word. After anything else the name stays: "Ember ANC 700 kr".
const NAME_END = "(?=[*_`\"\u201D\u2019')]*(?:[?!.,:;]?$|[?!.,:;]\\s|\\s(?:to|in|for|from|and|or|is|are|at|by|on|with|be|delivered|headphones|earbuds|speaker|costs|now|please)\\b))";

/** Put the word "item" in the place of each suggested product that the text names in full. */
function withoutProducts(text) {
  // MONEY_OR_DATE has only English words.
  if (/[^\p{Script=Latin}\P{L}]/u.test(text) || MONEY_OR_DATE.test(text.normalize("NFKC").replace(/[\p{Cf}\p{M}*_`~]/gu, ""))) return text;
  // A number right after the name can belong to its last number: "Drift Buds 2.50".
  return PRODUCTS.reduce((rest, name) => rest.replace(new RegExp(`(?<![\\p{L}\\p{N}])${name}(?![^\\p{L}\\p{N}]{1,3}\\p{N})${NAME_END}`, "giu"), "item"), text);
}

// What the status line says about a limit that the comparison rule cannot use.
const DROPPED_LIMITS = {
  deadline: "The page did not use your date, because it is not a real date.",
  maxPriceMinor: "The page did not use your maximum price, because the number is too large.",
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;
// The shops that sign offers, so they can sign a set of delivery options (shops.js ids).
const SIGNING_SHOPS = new Set(["volta", "northbeam"]);

const GREETING = "What are you looking for? Name a product and a delivery city. I ask each shop only after you agree.";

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
  const assistantWindow = installAssistantWindow({
    panel: document.querySelector("#assistant"),
    button: document.querySelector("#assistant-open"),
    closeButton: document.querySelector("#assistant-close"),
  });
  fillFromAddress(form, location.search);
  limitDeadline(form);

  let booted;
  try {
    const { boot } = await import("./runtime/index.js");
    booted = await boot("#agent-app", {
      originUrl: siteBase,
      sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", siteBase).href,
    });
  } catch (error) {
    status.textContent = "The assistant could not load. Reload the page to try again.";
    // The window of the assistant can be closed, so the form says it too.
    const notice = document.querySelector("#model-notice");
    notice.hidden = false;
    notice.textContent = status.textContent;
    console.error("Assistant startup failed", error);
    return;
  }
  const { engine, trace } = booted;
  // With ?rogue=1 the page asks the rogue demo network of Corner Gadget. All checks stay.
  const rogue = rogueDemoRequested(location.search)
    ? installRogueDemo({ network: engine.top.network, frontAgent: FRONT_AGENT, shops: SHOPS, results })
    : null;
  const shops = rogue?.shops ?? SHOPS;
  const setAgentRound = installOptionsNetworks({ network: engine.top.network, frontAgent: FRONT_AGENT, shops });
  // boot() mounted the runtime chat, so its consent card is in engine.onConsent now.
  const gate = installConsentGate(engine);
  installNoModelBadge(trace);
  installModelNotice(trace, document.querySelector("#model-notice"), document.querySelector("#ns-newchat"));
  // Mounting the chat set the runtime's window prompt. The Reserve button needs its own.
  installReserveWindow();

  // The request of the current message, as the buyer typed it in the form. A message
  // typed in the chat has no form data.
  let request = null;
  let pendingRequest = null;
  // The text that the page sends with pendingRequest and pendingRound. When the runtime did not
  // take that message, the next message has another text and must not get them.
  let pendingText = null;
  // A limit in the product field or in the chat would go to the model (limit-notice.js).
  const productHasLimit = installLimitNotices({
    trace,
    form,
    formElement: document.querySelector("#limit-notice"),
    chatElement: document.querySelector("#chat-limit-notice"),
    isPageMessage: (text) => pendingText !== null && text === pendingText.trim(),
  });
  // The text of the current message.
  let messageText = "";
  // What the page compares with each signed offer. For a message typed in the chat the page
  // knows only a city that the message names.
  let compared = { product: null, city: null };
  // The round of the current message: 1 for a form or chat request, 2 for the delivery
  // options that the "Ask for delivery options" button or a chat message asks for.
  let round = 1;
  let pendingRound = 1;
  // The rows of the table when round 2 started. Round 2 merges its options into them.
  let roundBase = null;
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
  // The names of the limits of that table that the comparison rule cannot use.
  let droppedLimits = [];
  // The text of the main agent's answer in this message.
  let answer = null;
  // True when an agent of this page got the message about the free allowance in this message.
  let limited = false;
  // Stops a wait for the answer bubble of the last message (replaceAnswerBubble).
  let stopBubbleWait = () => {};
  // The reservations of this page, by offer ref. A new table keeps them, so a row that the
  // buyer reserved still shows the reservation. One reservation is open at a time.
  const reservations = new Map();
  let reserving = false;
  // The offers that the shop refused with a signed answer (withRefusals in compare.js). A
  // later check of the same offer must not show it as a good offer again.
  const refusals = new Map();
  // The refs of reserved or pending rows whose offer expired (expireRow).
  const expiredKept = new Set();
  const resultRows = results.querySelector("#results-rows");
  const redrawReserve = () => updateReserveCells(resultRows, reservations, reserving);
  // The "In ledger" column and the button that records the confirmed promises.
  const ledger = installLedgerPanel(results, { currentRows: () => shownRows });
  const messages = document.querySelector("#ns-msgs");
  assistantWindow.watch(messages);
  // The cards of the shops, then the results (results-layout.js).
  const asking = document.querySelector("#asking");
  const layout = installResultsLayout({
    layout: document.querySelector("main"),
    results,
    asking,
    assistant: assistantWindow,
    askingShops: installAskingShops({ section: asking, shops, gate, messages }),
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
    const rows = withRefusals(await resolveRefs(refs, shops, gate, { options: round === 2, request: compared }), refusals);
    if (rows.size > 0 && started === message && round === 2 && !request && !sameOffers(roundBase, rows)) {
      // The buyer typed the request for delivery options, and the table shows other offers or
      // none. So these rows make a new table, with one option for each shop that has a set.
      const fresh = new Map([...rows].map(([origin, { options, ...row }]) => [origin, row]));
      shownRequest = { product: "Your request", city: compared.city, deadline: null, maxPriceMinor: null };
      shownLimits = { deadline: null, maxPriceMinor: null };
      droppedLimits = [];
      const merged = mergeOptionRows(fresh, rows, shownLimits, new Set());
      shownKey = key;
      showTable(merged.rows);
      return shownRows;
    }
    if (rows.size > 0 && started === message && round === 2) {
      // Round 2 keeps the request and the limits of the shown table. A shop row changes only
      // to a checked option of its set (mergeOptionRows in compare.js). A "not asked" row takes
      // any row of round 2 (withAskedLater in unasked-shops.js).
      // A row that the buyer reserved or recorded during this round (an option row already
      // shown) is locked too, and it stays as it is shown now.
      const lockedNow = lockedShops(shownRows);
      const base = withAskedLater(roundBase, rows);
      for (const origin of lockedNow) if (base.has(origin)) base.set(origin, shownRows.get(origin));
      const locked = new Set([...lockedShops(roundBase), ...lockedNow]);
      const merged = mergeOptionRows(base, rows, shownLimits, locked);
      shownKey = key;
      showTable(merged.rows);
      showRoundNote(
        merged.kept.filter((origin) => rows.has(origin)),
        [...locked].filter((origin) => rows.has(origin)),
      );
      return shownRows;
    }
    if (rows.size > 0 && started === message) {
      shownRequest = request ?? { product: "Your request", city: compared.city, deadline: null, maxPriceMinor: null };
      shownLimits = { deadline: shownRequest.deadline, maxPriceMinor: shownRequest.maxPriceMinor };
      droppedLimits = [];
      shownKey = key;
      showTable(rows);
    }
    return rows;
  }

  // The shops whose row round 2 must not replace: a reservation is open or done, the promise
  // is recorded, or a signed answer to its reservation waits for the record.
  function lockedShops(rows) {
    const locked = new Set();
    for (const [origin, row] of rows) {
      if (!row.ref) continue;
      const status = reservations.get(row.ref)?.status;
      if (status === "pending" || status === "reserved" || ledger.locked(origin, row.ref)) locked.add(origin);
    }
    return locked;
  }

  const shopName = (origin) => shops.find((shop) => shop.origin === origin)?.name ?? origin;

  // Add to the status line under the heading which shops round 2 did not change, and why.
  function showRoundNote(noOptions, kept) {
    const status = results.querySelector("#results-status");
    const parts = [status.textContent];
    if (kept.length > 0) parts.push(`Your reserved or recorded offer stays for ${kept.map(shopName).join(", ")}.`);
    const missing = noOptions.filter((origin) => !kept.includes(origin));
    if (missing.length > 0) parts.push(`No checked delivery options from ${missing.map(shopName).join(", ")}.`);
    status.textContent = parts.join(" ");
  }

  // The "Ask for delivery options" button shows after a table from the form with a row of a
  // signing shop that round 2 can still change: a confirmed row, or a row whose offer
  // expired. Round 2 can replace an expired row only with a new signed option.
  const optionsButton = document.querySelector("#options-button");
  function updateOptionsButton() {
    if (!optionsButton) return;
    const locked = lockedShops(shownRows);
    const candidate = [...shownRows].some(
      ([origin, row]) =>
        (row.state === "confirmed" || row.reason === "expired") && SIGNING_SHOPS.has(row.shop?.id) && !locked.has(origin),
    );
    optionsButton.hidden = !(shownRequest?.fromForm && candidate);
    optionsButton.disabled = document.querySelector("#ns-send")?.textContent !== "Send";
  }

  // Order and draw these rows with the limits of the shown request.
  function showTable(newRows) {
    // The options round can put another offer of a shop into its row: set the marks again.
    const rows = withRefusals(newRows, refusals);
    // The form accepts no limit that the rule refuses. If one comes here, the other limit stays.
    const { limits, dropped } = usableLimits(shownLimits);
    shownLimits = limits;
    if (dropped.length > 0) droppedLimits = dropped;
    shownRanked = rankResults(rows, shownLimits);
    shownRows = rows;
    renderResults(results, shownRanked, shownRequest, { onExpire: expireRow });
    for (const name of droppedLimits) results.querySelector("#results-status").append(` ${DROPPED_LIMITS[name]}`);
    redrawReserve();
    ledger.tableChanged();
    updateOptionsButton();
  }

  function isExpired(row) {
    return Date.parse(row?.statement?.expires_at) <= Date.now();
  }

  // Show the main agent's answer under the table. The text must pass the guard twice:
  // as the page shows it (Markdown links become their labels, explain-links.js) and as the
  // runtime chat shows it (the raw answer, with the runtime's own Markdown rules). Else
  // the code's summary of the rows replaces it. The summary replaces it also when an
  // offer of the table expired or the shop refused to reserve it, because the answer can still
  // call that offer firm.
  function explain(answered) {
    // The notice of the fixed script is not a claim about a shop. It stays under the text.
    const { text, scripted } = splitScriptNotice(answered);
    const withNotice = (value) => (scripted ? `${value} ${SCRIPT_NOTICE}` : value);
    const origins = shownRanked.map((row) => row.shop);
    const shown = linkParts(text, origins).map((part) => part.text).join("");
    const stale = shownRanked.some((row) => row.reason === "expired" || row.refused);
    // A shop that the assistant did not ask does not count for the numbers in its answer.
    const asked = askedRows(shownRanked);
    // But "Corner Gadget is confirmed" is false for it too, so the guard also gets all rows.
    const passes = !stale && [shown, text].every((value) => !guardExplanation(value, asked, shownRanked).replaced);
    const guarded = passes ? { text, replaced: false } : guardExplanation(null, shownRanked);
    // After the limit message, the answer does not explain the offers: show no explanation.
    showExplanation(results, limited ? null : { ...guarded, text: withNotice(guarded.text) });
    // The chat must not show numbers that the table does not show. The limit message has no
    // numbers, and the buyer must see it.
    if (guarded.replaced && !isAllowanceMessage(text)) replaceAnswer(answered, withNotice(guarded.text));
  }

  // Check the answer to a message that asked no shop, with the rows of the table that the page
  // shows. Before the first table, no shop has an offer. The table stays.
  // The model can ask for the city of "Drift Buds 2" before a shop signed an item with this
  // name. So the products that the form suggests are names here, not numbers.
  function checkFollowUp(answered) {
    // The help text of the script names a product and a city as an example. It is fixed.
    if (isAllowanceMessage(answered) || isScriptHelp(answered)) return;
    const { text } = splitScriptNotice(answered);
    const table = shownRanked.length > 0;
    const unasked = shops.filter((shop) => shop.expected !== false).map((shop) => [shop.origin, { shop, state: "unconfirmed", reason: NOT_ASKED }]);
    const rows = table ? shownRanked : rankResults(new Map(unasked), { deadline: null, maxPriceMinor: null });
    const shown = linkParts(text, rows.map((row) => row.shop)).map((part) => part.text).join("");
    if ([shown, text].every((value) => !guardExplanation(withoutProducts(value), rows).replaced)) return;
    replaceAnswer(answered, `${REMOVED_ANSWER} ${table ? "The table shows the checked offers." : "Use the form to ask the shops for offers."}`);
  }

  // Put the checked text in the place of the answer: in the chat, and in the history that the
  // model reads with the next message. The runtime wrote the raw answer into the history.
  function replaceAnswer(text, checked) {
    const last = engine.history.at(-1);
    if (last?.role === "assistant" && last.content.startsWith(text)) last.content = checked;
    stopBubbleWait = replaceAnswerBubble(checked);
  }

  // The offer of a confirmed row expired: the row becomes "unconfirmed" with the reason
  // "expired", so it has no Reserve button and "Record" skips it. A row with an open or a
  // finished reservation stays: the shop holds the item for that reservation.
  function expireRow(shop) {
    const row = shownRows.get(shop);
    if (row?.state !== "confirmed" || !isExpired(row)) return;
    const reservationStatus = reservations.get(row.ref)?.status;
    if (reservationStatus === "pending" || reservationStatus === "reserved") {
      // The row stays, but the ledger takes an expired offer only with the shop's signed answer
      // (ledger-panel.js): let "Record" follow that once.
      if (!expiredKept.has(row.ref)) {
        expiredKept.add(row.ref);
        ledger.tableChanged();
      }
      return;
    }
    // The same shape as an "unconfirmed" row of resolveRefs, with the ref of the offer:
    // no statement, so no price.
    // The item and the city of the old offer stay, so round 2 can replace the row only with
    // an option for the same item and city (mergeOptionRows in compare.js).
    showTable(new Map(shownRows).set(shop, {
      shop: row.shop, state: "unconfirmed", reason: "expired", ref: row.ref, item: row.statement.item, city: row.statement.city,
    }));
    summarizeAgain();
  }

  // An explanation that the model wrote for the old table can call an offer firm that expired or
  // that the shop refused. Show the code's summary of the rows instead (a text that is not a
  // string gives it).
  function summarizeAgain() {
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
    // The message about the free allowance is not an answer about the offers. The chat and the
    // notice under the form show it (model-notice.js). When offer_explainer gets it, the main
    // agent can repeat it in other words, so explain() then shows no explanation.
    if (detail?.kind === "agent_result" && detail.origin === location.host && isAllowanceMessage(detail.text)) limited = true;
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
      answer = null;
      limited = false;
      stopBubbleWait();
      showExplanation(results, null);
      messageText = String(detail.input ?? "");
      const fromPage = pendingText !== null && messageText.trim() === pendingText.trim();
      request = fromPage ? pendingRequest : null;
      round = fromPage ? pendingRound : asksForOptions(messageText) ? 2 : 1;
      pendingRequest = null;
      pendingText = null;
      pendingRound = 1;
      compared = request
        ? { product: request.product, city: request.city }
        : { product: null, city: cityInText(detail.input, [...form.elements.city.options].map((option) => option.value)) };
      // The runtime sends this event before it reads the tools of the front agent.
      setAgentRound(round);
      layout.working({ request: request !== null && round === 1 });
      roundBase = round === 2 ? shownRows : null;
      updateOptionsButton();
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
            if (answer) checkFollowUp(answer);
            if (results.hidden) layout.ended();
            else layout.answered({ scroll: false });
            return;
          }
          // Wait for the end of the message, because a model can ask the shops one at a time. The
          // end can also be an error or a limit: the assistant did not ask the other shops then
          // too. The form asks all shops, and so does a chat message that names no shop. Round 2
          // asks only the signing shops.
          if (round === 1 && (request || !namesShop(messageText, shops))) {
            const full = addUnaskedShops(shownRows, shops);
            if (full.size > shownRows.size) showTable(full);
          }
          layout.answered();
          if (answer) explain(answer);
          rogue?.showReplies(gate);
        })
        .catch((error) => {
          console.warn("The offer check failed", error);
          if (ended === message) layout.ended();
        });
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
    reservation.then(async (result) => {
      // The signed answer decides, not the plain words of the shop's window.
      const state = await reservationState(result, { shop: row.shop.origin, ref, keys: row.keys });
      reservations.set(ref, state.status === "reserved" ? { ...state, deliveryLink: deliveryLink(row.shop, row.envelope?.statement) } : state);
      if (state.refused) {
        refusals.set(refusalKey(row.shop.origin, ref), state.refused);
        if (shownRows.get(row.shop.origin)?.ref === ref) {
          showTable(shownRows);
          summarizeAgain();
        }
      }
      // The shop's signed answer goes to the ledger with the promise (ledger-panel.js).
      if (result.answer) ledger.answered(row, result.answer);
    }).finally(() => {
      reserving = false;
      redrawReserve();
      updateOptionsButton();
    });
  });

  // Round 2. The text names only the product and the city of the shown table. The limits of
  // that table go back into engine.slyData, never into the text, so no shop and no model
  // prompt gets them. The text and the shops that it asks do not depend on the limits.
  optionsButton?.addEventListener("click", () => {
    const input = document.querySelector("#ns-input");
    const send = document.querySelector("#ns-send");
    if (!input || !send || send.textContent !== "Send" || !shownRequest?.fromForm) return;
    optionsButton.disabled = true;
    pendingRequest = shownRequest;
    pendingRound = 2;
    engine.slyData.deadline = shownLimits.deadline;
    engine.slyData.max_price_eur = shownLimits.maxPriceMinor === null ? null : shownLimits.maxPriceMinor / 100;
    input.value = `Ask the shops for delivery options for ${shownRequest.product} delivered to ${shownRequest.city}.`;
    pendingText = input.value;
    send.click();
  });
  // The button is usable only while the runtime waits for a message (its Send button).
  const sendButton = document.querySelector("#ns-send");
  if (sendButton) {
    new MutationObserver(() => updateOptionsButton()).observe(sendButton, { childList: true, characterData: true, subtree: true });
  }

  // Return the input and the Send button of the chat, or null while a request runs.
  function readyChat() {
    const input = document.querySelector("#ns-input");
    const send = document.querySelector("#ns-send");
    if (input && send?.textContent === "Send") return { input, send };
    status.textContent = "Wait until the assistant finishes the current request.";
    delete status.dataset.ready;
    assistantWindow.show();
    return null;
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const chat = readyChat();
    if (!chat) return;
    const { input, send } = chat;
    const values = readForm(form);
    if (!values.product || productHasLimit(values.product)) return;
    pendingRequest = {
      product: values.product,
      city: values.city,
      deadline: values.deadline,
      maxPriceMinor: values.maxPriceEur === null ? null : Math.round(values.maxPriceEur * 100),
      fromForm: true,
    };
    pendingRound = 1;
    // Private limits of the buyer. No agent prompt and no shop request gets them.
    engine.slyData.deadline = values.deadline;
    engine.slyData.max_price_eur = values.maxPriceEur;
    input.value = `Find firm offers for ${values.product} delivered to ${values.city}.`;
    pendingText = input.value;
    send.click();
  });

  status.textContent = "Assistant connected to this page.";
  // The stylesheet shows the line again only when it says something else.
  status.dataset.ready = "true";
  form.querySelector("button[type=submit]").disabled = false;
  const first = document.querySelector("#ns-msgs .ns-msg.bot");
  if (first) first.textContent = GREETING;
}

start();
showLedger(document.querySelector("#story-live"), document.querySelector("#record-shops"));
