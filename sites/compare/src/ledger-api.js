// Calls to the public promise ledger of the API Worker (Task 14).
// The page (ledger-panel.js) and the action bridge (bridge/bridge-actions.js) use this
// module. It has no page code, so the bridge frame can load it.
//
// GET /ledger/promises?shop=<origin> is open to every origin. It gives
// { shop, count, kept, broken, overdue, demo: { count, kept, broken },
// delivery: { on_time, late, demo: { on_time, late } }, watchdog: { last_run_at, waiting }, promises }. count, kept, broken and overdue count the signed promises that are not demo
// data; demo counts the demo records (promises for a demo item, and records that the operator
// added). overdue counts the promises that the ledger watchdog marked (the delivery date
// passed and nobody reported the outcome): it is not broken. delivery counts the deliveries that
// the shop reported, on time or late by the signed dates. A promise has no ref, no
// signature and no city.
// POST /ledger/answers { answer } is open to the comparison site only. It takes the shop's
// signed answer to a reservation and sets the stock outcome of the recorded promise.
// POST /ledger/promises { envelope } is open to the comparison site only. The Worker gets
// the shop's key from the shop's origin and checks the signature itself. The signed
// statement holds the buyer's delivery city, because the shop signed the offer for that
// city. The Worker does not keep the city and does not publish it. The body can also have
// "answer", the shop's signed answer to a reservation of this offer: the Worker then sets the
// outcome in the same request, and takes the offer also for 24 hours after it expired.

export const LEDGER_URL = new URL("/ledger/promises", "{{origin:api}}").href;
export const ANSWERS_URL = new URL("/ledger/answers", "{{origin:api}}").href;

/**
 * Return the origin in this text, or null when the text is not a bare origin such as
 * "https://voltaudio-shop.pages.dev".
 */
export function bareOrigin(text) {
  if (typeof text !== "string") return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return url.origin === text.replace(/\/$/, "") ? url.origin : null;
}

/**
 * Read the ledger summary of one shop.
 * Return { shop, count, kept, broken, overdue, demo, delivery, promises }. Throw an Error when the ledger
 * does not answer or answers with an error.
 */
export async function readShopPromises(shopOrigin) {
  const shop = bareOrigin(shopOrigin);
  if (!shop) throw new Error("shop_origin must be the origin of a shop, such as https://voltaudio-shop.pages.dev.");
  const url = `${LEDGER_URL}?shop=${encodeURIComponent(shop)}`;
  const response = await fetch(url, { cache: "no-store", credentials: "omit" });
  if (!response.ok) throw new Error(`The ledger answered ${response.status}.`);
  return response.json();
}

/**
 * Return the reason of a refusal: the error of the ledger, or the status. A visitor over the limit
 * of a day (429 with a long Retry-After) gets "too_many_requests_today".
 */
function refusalReason(response, body) {
  if (typeof body?.error !== "string") return `status_${response.status}`;
  const today = response.status === 429 && Number(response.headers.get("retry-after")) > 60;
  return today ? `${body.error}_today` : body.error;
}

/**
 * Send one signed envelope to the ledger, with the shop's signed answer when there is one.
 * Return { recorded: true, id, duplicate, otherTerms } for 201 and 200, or { recorded: false, reason }.
 * otherTerms is true when the ledger already has this offer code of the shop with other terms.
 * The result also has { outcome, changed } when the ledger took the answer.
 * The reason is the error of the ledger, such as "expired", or "ledger_unreachable".
 */
export async function recordEnvelope(envelope, answer) {
  const result = await postEnvelope(envelope, answer);
  // The offer alone can be small enough when the offer with the answer is not. The answer then
  // goes in its own request (ledger-panel.js).
  if (!answer || result.reason !== "payload_too_large") return result;
  const alone = await postEnvelope(envelope);
  // The ledger takes an expired offer only with the answer, so the size is the reason here.
  return alone.reason === "expired" ? result : alone;
}

async function postEnvelope(envelope, answer) {
  let response;
  try {
    response = await fetch(LEDGER_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(answer ? { envelope, answer } : { envelope }),
      cache: "no-store",
      credentials: "omit",
    });
  } catch {
    return { recorded: false, reason: "ledger_unreachable" };
  }
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (response.status === 201 || response.status === 200) {
    const set = typeof body?.outcome === "string" ? { outcome: body.outcome, changed: body.changed === true } : {};
    return { recorded: true, id: body?.id ?? null, duplicate: body?.duplicate === true, otherTerms: body?.other_terms === true, ...set };
  }
  return { recorded: false, reason: refusalReason(response, body) };
}

/**
 * Send the shop's signed answer to a reservation to the ledger.
 * Return { sent: true, outcome, changed } or { sent: false, reason }. The reason is the error
 * of the ledger, such as "promise_not_found", or "ledger_unreachable".
 */
export async function recordAnswer(answer) {
  let response;
  try {
    response = await fetch(ANSWERS_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answer }),
      cache: "no-store",
      credentials: "omit",
    });
  } catch {
    return { sent: false, reason: "ledger_unreachable" };
  }
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (response.status === 200) return { sent: true, outcome: body?.outcome ?? null, changed: body?.changed === true };
  return { sent: false, reason: refusalReason(response, body) };
}
