// Send one request through the form and keep a record of the run for scripts/number-audit.mjs.
//
// The record has what the models wrote (the agent_result events of the runtime trace), what
// the page shows, and the statements that the shops signed. The recorder reads each signed
// offer from the shop server by itself, and verifies it with the shop's published key. The
// record has no request headers and no settings, so it has no key of the visitor.
// tests/e2e/unsigned-numbers.spec.js and scripts/byok-runs.mjs use it.

import { verifyEnvelope } from "../../shared/offer.js";
import { normalizeRef } from "../../shared/ref.js";

const TURN_TIMEOUT_MS = 180_000;
// The page gives each read of a shop 15 seconds.
const TABLE_TIMEOUT_MS = 40_000;

/** Fill the form, send it and answer each consent card with "Allow" until the turn is over. */
export async function sendForm(page, { product, city }) {
  await page.getByLabel("Product").fill(product);
  await page.getByLabel("Delivery city").selectOption(city);
  const sent = page.locator("#ns-msgs .ns-msg.user");
  const before = await sent.count();
  await page.getByRole("button", { name: "Find firm offers" }).click();
  await sent.nth(before).waitFor();
  const send = page.locator("#ns-send");
  const open = page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") });
  const end = Date.now() + TURN_TIMEOUT_MS;
  for (;;) {
    if ((await open.count()) > 0) {
      await open.first().getByRole("button", { name: "Allow", exact: true }).click();
    } else if ((await send.textContent()) === "Send") {
      // After the turn, the page reads the offers again and then draws the rows and the
      // explanation in one step. A message that asked no shop draws no table: then the wait ends
      // without a result, and the audit counts the run in runs_without_table.
      await page.locator('.layout[data-phase="answered"]').waitFor({ timeout: TABLE_TIMEOUT_MS }).catch(() => {});
      return;
    } else if (Date.now() > end) {
      throw new Error("The turn did not end in time.");
    } else {
      await page.waitForTimeout(50);
    }
  }
}

/**
 * Read JSON from a shop. Return null when the shop has no such data: a 404, or the HTML page
 * that a static site gives for an unknown path. Any other fault throws after a second try.
 * Without this, a lost reply would look like a price that nobody signed.
 */
async function getJson(url) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (!(response.headers.get("content-type") ?? "").includes("json")) return null;
      return await response.json();
    } catch (error) {
      if (attempt === 2) throw new Error(`The recorder could not read ${url}: ${error.message}`);
    }
  }
}

/** Read and verify the offers of one shop with these references. */
async function signedOffers(shop, refs) {
  const keys = await getJson(`${shop.origin}/.well-known/firm-offer-key.json`);
  const signed = [];
  for (const ref of refs) {
    const envelope = keys && (await getJson(`${shop.origin}/api/offers/${ref}`));
    const result = envelope?.statement ? await verifyEnvelope(envelope, { expectedShop: shop.origin, keys, now: new Date() }) : null;
    if (result?.statement?.ref === ref) signed.push({ shop: shop.origin, ref, statement: result.statement });
  }
  return { signs: Array.isArray(keys?.keys), signed };
}

/**
 * Read the record of the last request of this page.
 *
 * :param page: The page, after sendForm().
 * :param info: Fields to keep in the record, with at least { product, city }.
 */
export async function readRun(page, info) {
  const seen = await page.evaluate(async () => {
    const { SHOPS } = await import("/shops.js");
    const cell = (tr, name) => tr.querySelector(`[data-cell="${name}"]`)?.innerText ?? "";
    const explanation = document.querySelector("#results-explanation");
    const events = window.__nsweb.trace.events;
    return {
      ownHost: location.host,
      shops: SHOPS.map(({ name, origin }) => ({ name, origin })),
      rows: [...document.querySelectorAll("#results-rows tr")].map((tr) => ({
        shop: tr.dataset.shop, state: tr.dataset.state, reason: tr.dataset.reason ?? null, ref: tr.dataset.ref ?? null,
        price: cell(tr, "price"), delivery: cell(tr, "delivery"), note: cell(tr, "note"),
      })),
      explanation: explanation && !explanation.hidden ? explanation.innerText : "",
      explanation_replaced: explanation?.dataset.replaced ?? null,
      texts: events.filter((e) => e.kind === "agent_result").map((e) => ({ origin: e.origin, agent: e.agent, text: String(e.text ?? "") })),
      tools: events.filter((e) => e.kind === "tool" && e.phase === "end")
        .map((e) => ({ origin: e.origin, tool: e.tool, args: e.args, status: e.status, error: e.error ?? null, result: e.resultPreview ?? null })),
      model_calls: events.filter((e) => e.kind === "model_call" && e.phase === "end")
        .map((e) => ({ origin: e.origin, endpoint: e.endpoint, model: e.model, replied_by: e.respModel ?? null, status: e.status, http_status: e.httpStatus ?? null, error: e.error ?? null, finish: e.finishReason ?? null, tools: e.toolCalls ?? [], ms: Math.round(e.durationMs ?? 0), usage: e.usage ?? null })),
      limits: events.filter((e) => ["composition_limit", "composition_skip"].includes(e.kind)).map((e) => ({ kind: e.kind, origin: e.origin, target: e.target ?? null, reason: e.reason ?? null })),
    };
  });

  const signed = [];
  let fault;
  for (const shop of seen.shops) {
    const refs = new Set(seen.rows.filter((row) => row.shop === shop.origin && row.ref).map((row) => row.ref));
    for (const { origin, text } of seen.texts) {
      if (origin !== new URL(shop.origin).host) continue;
      for (const line of text.split(/\r?\n/)) {
        const ref = normalizeRef(line);
        if (ref) refs.add(ref);
      }
    }
    // An offer that the agent made and did not name is still signed.
    for (const tool of seen.tools.filter((item) => item.origin === new URL(shop.origin).host && item.tool === "website_request_offer")) {
      const ref = /"ref":"([A-Z0-9]{8})"/.exec(tool.result ?? "")?.[1];
      if (ref) refs.add(ref);
    }
    try {
      const offers = await signedOffers(shop, refs);
      shop.signs = offers.signs;
      signed.push(...offers.signed);
    } catch (error) {
      // The run was made, and it can have cost money: keep what the page and the models gave.
      // The audit cannot judge it, so "error" puts it in failed_runs.
      fault = error.message;
    }
  }
  return { ...info, ...seen, signed, ...(fault ? { error: fault } : {}) };
}
