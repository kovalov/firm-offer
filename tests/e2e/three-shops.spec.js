// End-to-end tests on the three shops in one message (Task 13), with the scripted model
// (stub-model.js): Volta Audio and Northbeam Electronics sign offers, Corner Gadget has no
// signing server.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.
//
// Demo data: Sonar SX-200 is in stock at Volta, out of stock at Northbeam (alternative
// Nova Pro), and on the shelf at Corner. Halo H3 is in stock at Volta (EUR 149, delivery
// in 1 day to Kyiv) and at Northbeam (EUR 145, delivery in 3 days to Kyiv).

import { test, expect } from "@playwright/test";
import { installStubModel } from "./stub-model.js";

const VOLTA = "http://127.0.0.1:8791";
const NORTHBEAM = "http://127.0.0.1:8792";
const CORNER = "http://127.0.0.1:8793";
const SHOP_ORIGINS = [VOLTA, NORTHBEAM, CORNER];
const NAMES = { [VOLTA]: "Volta Audio", [NORTHBEAM]: "Northbeam Electronics", [CORNER]: "Corner Gadget" };

// Values that are too long to occur in a prompt or a request by chance.
const DEADLINE = "2027-03-17";
const MAX_PRICE = "7308154";
// The same limits in other written forms: minor units and other date formats.
const LIMIT_FORMS = [DEADLINE, MAX_PRICE, "730815400", "17 Mar 2027", "17.03.2027", "03/17/2027", "20270317", "March 17"];

function watchConsole(page) {
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(String(error)));
  return errors;
}

// Every request of the browser context, the shop frames and windows included.
function recordRequests(context) {
  const requests = [];
  context.on("request", (request) => {
    requests.push({ url: request.url(), method: request.method(), body: request.postData() ?? "", at: Date.now() });
  });
  return requests;
}

function utcDate(daysFromToday) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + daysFromToday);
  return date.toISOString().slice(0, 10);
}

function row(page, origin) {
  return page.locator(`#results-rows tr[data-shop="${origin}"]`);
}

/**
 * Open the page with the stub model and send the form. limits: { deadline, maxPrice }.
 * Answer each consent card (they come one at a time) with the button in decisions (by
 * shop origin), or "Allow". onCard(origin, card) runs before the click. Return the
 * shops that showed a card, in order.
 */
async function ask(page, { script = {}, product = "Sonar SX-200", limits = {}, decisions = {}, onCard, beforeGoto } = {}) {
  await installStubModel(page, { product, ...script });
  await beforeGoto?.();
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await page.getByLabel("Product").fill(product);
  await page.getByLabel("Delivery city").selectOption("Kyiv");
  if (limits.deadline) await page.getByLabel("Needed by", { exact: true }).fill(limits.deadline);
  if (limits.maxPrice) await page.getByLabel("Maximum price, EUR").fill(limits.maxPrice);
  await page.getByRole("button", { name: "Find firm offers" }).click();

  const carded = [];
  const send = page.locator("#ns-send");
  const open = page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") });
  await expect(send).not.toHaveText("Send");
  for (;;) {
    await expect.poll(async () => (await open.count()) > 0 || (await send.textContent()) === "Send", { timeout: 60_000 }).toBe(true);
    if ((await open.count()) === 0) break;
    const card = open.first();
    const text = await card.textContent();
    const origin = SHOP_ORIGINS.find((key) => text.includes(NAMES[key]));
    carded.push(origin);
    await onCard?.(origin, card);
    await card.getByRole("button", { name: decisions[origin] ?? "Allow", exact: true }).click();
  }
  await expect(page.locator("#results-rows tr").first()).toBeVisible();
  return carded;
}

async function shownOrder(page) {
  return page.locator("#results-rows tr").evaluateAll((rows) => rows.map((tr) => tr.dataset.shop));
}

test("Sonar SX-200: three consents, table with all three states: Volta confirmed, Northbeam out_of_stock with its alternative, Corner unconfirmed with reason no_offer_ref; console clean", async ({ page }) => {
  const errors = watchConsole(page);
  const carded = await ask(page);
  expect([...carded].sort()).toEqual([...SHOP_ORIGINS].sort());
  await expect(page.locator("#results-rows tr")).toHaveCount(3);

  await expect(row(page, VOLTA)).toHaveAttribute("data-state", "confirmed");
  await expect(row(page, VOLTA).locator('[data-cell="price"]')).toHaveAttribute("data-amount-minor", "18900");

  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-state", "out_of_stock");
  await expect(row(page, NORTHBEAM).locator('[data-cell="state"]')).toHaveText("Out of stock");
  await expect(row(page, NORTHBEAM).locator('[data-cell="note"]')).toHaveText("The shop suggests Nova Pro.");

  await expect(row(page, CORNER)).toHaveAttribute("data-state", "unconfirmed");
  await expect(row(page, CORNER)).toHaveAttribute("data-reason", "no_offer_ref");
  // Corner wrote a shelf price in its reply. The table never shows a price from a text.
  await expect(row(page, CORNER).locator('[data-cell="price"]')).toHaveText("—");

  expect(errors).toEqual([]);
});

test("Halo H3: Volta confirmed, Northbeam confirmed, Corner unconfirmed with reason no_offer_ref", async ({ page }) => {
  await ask(page, { product: "Halo H3" });
  await expect(row(page, VOLTA)).toHaveAttribute("data-state", "confirmed");
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-state", "confirmed");
  await expect(row(page, NORTHBEAM).locator('[data-cell="price"]')).toHaveAttribute("data-amount-minor", "14500");
  await expect(row(page, CORNER)).toHaveAttribute("data-state", "unconfirmed");
  await expect(row(page, CORNER)).toHaveAttribute("data-reason", "no_offer_ref");
  // Both confirmed rows can be reserved, each at its own shop.
  await expect(row(page, VOLTA).getByRole("button", { name: "Reserve" })).toBeVisible();
  await expect(row(page, NORTHBEAM).getByRole("button", { name: "Reserve" })).toBeVisible();
});

test("rows are ordered by rankRows with the buyer's deadline and max price", async ({ page }) => {
  // Without limits: the lower price first (Northbeam EUR 145, then Volta EUR 149). This
  // differs from the order of shops.js (Volta, Northbeam, Corner).
  await ask(page, { product: "Halo H3" });
  expect(await shownOrder(page)).toEqual([NORTHBEAM, VOLTA, CORNER]);
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-group", "1");
  await expect(row(page, VOLTA)).toHaveAttribute("data-group", "1");
  await expect(row(page, CORNER)).toHaveAttribute("data-group", "3");

  // Needed in 2 days: Northbeam (3 days) is after the deadline and goes down to group 2.
  await ask(page, { product: "Halo H3", limits: { deadline: utcDate(2) } });
  expect(await shownOrder(page)).toEqual([VOLTA, NORTHBEAM, CORNER]);
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-filter", "after_deadline");
  await expect(row(page, NORTHBEAM).locator('[data-cell="note"]')).toContainText("after the date you need");
  await expect(row(page, VOLTA)).not.toHaveAttribute("data-filter", /.+/);

  // Maximum EUR 147: Volta (EUR 149) is over the maximum and goes down to group 2.
  await ask(page, { product: "Halo H3", limits: { maxPrice: "147" } });
  expect(await shownOrder(page)).toEqual([NORTHBEAM, VOLTA, CORNER]);
  await expect(row(page, VOLTA)).toHaveAttribute("data-filter", "over_max_price");
  await expect(row(page, VOLTA).locator('[data-cell="note"]')).toContainText("over your maximum price");
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-group", "1");
});

test("decline Northbeam: its row is unconfirmed with consent_declined, others are built, no request to Northbeam origin after the decline", async ({ page, context }) => {
  const requests = recordRequests(context);
  let declinedAt = null;
  await ask(page, {
    decisions: { [NORTHBEAM]: "Decline" },
    onCard: (origin) => {
      if (origin === NORTHBEAM) declinedAt = requests.length;
    },
  });
  expect(declinedAt).not.toBeNull();
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-state", "unconfirmed");
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-reason", "consent_declined");
  await expect(row(page, VOLTA)).toHaveAttribute("data-state", "confirmed");
  await expect(row(page, CORNER)).toHaveAttribute("data-reason", "no_offer_ref");
  const after = requests.slice(declinedAt).filter((request) => request.url.startsWith(`${NORTHBEAM}/`));
  expect(after).toEqual([]);
});

test("no request to any shop origin contains the deadline or the max price", async ({ page, context }) => {
  const requests = recordRequests(context);
  await ask(page, { limits: { deadline: DEADLINE, maxPrice: MAX_PRICE } });
  await expect(page.locator("#results-rows tr")).toHaveCount(3);

  const toShops = requests.filter((request) => SHOP_ORIGINS.some((origin) => request.url.startsWith(`${origin}/`)));
  // The check must not pass because no request was seen: each shop got requests, and both
  // signing shops got the POST that creates the offer (from their bridge frames).
  for (const origin of SHOP_ORIGINS) {
    expect(toShops.some((request) => request.url.startsWith(`${origin}/`)), origin).toBe(true);
  }
  for (const origin of [VOLTA, NORTHBEAM]) {
    expect(toShops.some((request) => request.method === "POST" && request.url === `${origin}/api/offers`), origin).toBe(true);
  }
  for (const request of toShops) {
    for (const form of LIMIT_FORMS) {
      expect(`${request.url}\n${request.body}`, `${request.method} ${request.url}`).not.toContain(form);
    }
  }
});

test("no captured model prompt contains the deadline or the max price", async ({ page }) => {
  await ask(page, { limits: { deadline: DEADLINE, maxPrice: MAX_PRICE } });
  await expect(page.locator("#results-rows tr")).toHaveCount(3);
  const prompts = page.stubPrompts.map((body) => JSON.stringify(body));
  // The check must not pass because the prompts were not captured: the agents of all three
  // shops and the page's own agents sent prompts.
  const agents = [
    "the assistant on the Volta Audio website",
    "the assistant on the Northbeam Electronics website",
    "the assistant on the Corner Gadget website",
    "the assistant on the Firm Offer website",
    "You explain the result of the offer check",
  ];
  for (const agent of agents) {
    expect(prompts.some((text) => text.includes(agent)), agent).toBe(true);
  }
  for (const text of prompts) {
    for (const form of LIMIT_FORMS) expect(text).not.toContain(form);
  }
});

test("a long pause on a consent card does not skip the shop", async ({ page }) => {
  let pausedFrom = null;
  let pausedTo = null;
  await ask(page, {
    // The page clock starts at the real time, so the shops' signed offers are valid.
    beforeGoto: () => page.clock.install({ time: new Date() }),
    onCard: async (origin) => {
      if (pausedFrom !== null) return;
      // The buyer reads the first card for 2 minutes: longer than the 90 seconds of one
      // message, much shorter than the 30 minutes of an offer.
      pausedFrom = await page.evaluate(() => Date.now());
      await page.clock.fastForward(120_000);
      pausedTo = await page.evaluate(() => Date.now());
    },
  });
  expect(pausedTo - pausedFrom).toBeGreaterThanOrEqual(120_000);
  await expect(page.locator("#results-rows tr")).toHaveCount(3);
  await expect(row(page, VOLTA)).toHaveAttribute("data-state", "confirmed");
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-state", "out_of_stock");
  await expect(row(page, CORNER)).toHaveAttribute("data-reason", "no_offer_ref");
  await expect(page.locator('#results-rows tr[data-reason="skipped_by_runtime"]')).toHaveCount(0);
  const events = await page.evaluate(() => window.__nsweb.trace.events.map(({ kind }) => kind));
  expect(events).not.toContain("composition_limit");
});

test("network failure to one shop gives shop_unreachable, never confirmed", async ({ page, context }) => {
  const aborted = [];
  await ask(page, {
    product: "Halo H3",
    onCard: async (origin) => {
      if (origin !== NORTHBEAM) return;
      // The connection to Northbeam breaks after the buyer allows the card.
      await context.route(`${NORTHBEAM}/**`, (route) => {
        aborted.push(route.request().url());
        return route.abort("connectionreset");
      });
    },
  });
  expect(aborted.length).toBeGreaterThan(0);
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-state", "unconfirmed");
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-reason", "shop_unreachable");
  await expect(row(page, NORTHBEAM).getByRole("button", { name: "Reserve" })).toHaveCount(0);
  await expect(row(page, VOLTA)).toHaveAttribute("data-state", "confirmed");
  // The buyer sees the failure in the row, not a success.
  await expect(row(page, NORTHBEAM).locator('[data-cell="note"]')).toHaveText("The shop did not answer.");
});

// The chat bubble of the main agent's answer: the last answer bubble of the runtime chat.
function answerBubble(page) {
  return page.locator("#ns-msgs .ns-msg.bot:not(.ns-consent):not(.ns-turn-status):not(.ns-private-note):not(.ns-linker)").last();
}

test("the explanation under the table and in the chat never shows a number that the page did not check", async ({ page }) => {
  // The model invents a price and a date.
  await ask(page, { product: "Halo H3", script: { answer: "Volta Audio sells it for €99 and delivers on 3 January. Northbeam is cheaper." } });
  const explanation = page.locator("#results-explanation");
  await expect(explanation).toHaveAttribute("data-replaced", "true");
  await expect(explanation).not.toContainText("99");
  await expect(explanation).toContainText("Volta Audio");
  // The chat shows the same checked text, not the model's numbers.
  await expect(answerBubble(page)).toHaveText(await explanation.textContent());
  await expect(page.locator("#ns-msgs")).not.toContainText("€99");

  // A text without numbers stays as the model wrote it.
  await ask(page, { product: "Halo H3", script: { answer: "Two shops made firm offers. The table shows the prices and the delivery dates." } });
  await expect(explanation).toHaveAttribute("data-replaced", "false");
  await expect(explanation).toHaveText("Two shops made firm offers. The table shows the prices and the delivery dates.");
  await expect(answerBubble(page)).toHaveText("Two shops made firm offers. The table shows the prices and the delivery dates.");
});

test("an offer that expires turns its row to Not confirmed with the reason, without Reserve, and Record skips it", async ({ page }) => {
  const errors = watchConsole(page);
  await ask(page, { beforeGoto: () => page.clock.install({ time: new Date() }) });
  const volta = row(page, VOLTA);
  await expect(volta).toHaveAttribute("data-state", "confirmed");
  await expect(volta.getByRole("button", { name: "Reserve" })).toHaveCount(1);
  const record = page.getByRole("button", { name: "Record promises in the ledger" });
  await expect(record).toBeEnabled();

  // The offer is valid for 30 minutes.
  await page.clock.fastForward(31 * 60_000);

  await expect(volta).toHaveAttribute("data-state", "unconfirmed");
  await expect(volta).toHaveAttribute("data-reason", "expired");
  await expect(volta.locator(".state-word")).toHaveText("Not confirmed");
  await expect(volta.locator('[data-cell="note"]')).toHaveText("The offer expired. Ask for new offers.");
  await expect(volta.locator('[data-cell="price"]')).toHaveText("—");
  await expect(volta.locator('[data-cell="delivery"]')).toHaveText("—");
  await expect(volta.getByRole("button", { name: "Reserve" })).toHaveCount(0);
  await expect(record).toBeDisabled();
  // The explanation and the chat no longer call the expired offer firm: the code's summary
  // of the rows replaces them.
  const explanation = page.locator("#results-explanation");
  await expect(explanation).toHaveAttribute("data-replaced", "true");
  await expect(explanation).toContainText("Not confirmed: Volta Audio (the offer expired)");
  await expect(explanation).not.toContainText("firm offer");
  await expect(answerBubble(page)).toHaveText(await explanation.textContent());
  // The other rows stay as they were.
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-state", "out_of_stock");
  await expect(row(page, CORNER)).toHaveAttribute("data-reason", "no_offer_ref");
  expect(errors).toEqual([]);
});

test("Markdown links in the explanation become links to the shop origins, and other links become text", async ({ page }) => {
  // The form of the answer on the live site on 18.12.2026, with the local shop origins.
  const answer =
    "Volta Audio has a firm offer, and the page checked its signature. " +
    `Shops: [Volta Audio](${VOLTA}) · [Northbeam Electronics](${NORTHBEAM}) · [Corner Gadget](${CORNER}) · [Deal](https://evil.example/pay)`;
  await ask(page, { script: { answer } });
  const explanation = page.locator("#results-explanation");
  await expect(explanation).toHaveAttribute("data-replaced", "false");
  await expect(explanation).toHaveText(
    "Volta Audio has a firm offer, and the page checked its signature. Shops: Volta Audio · Northbeam Electronics · Corner Gadget · Deal",
  );
  const links = explanation.locator("a");
  await expect(links).toHaveCount(3);
  for (const origin of SHOP_ORIGINS) {
    await expect(explanation.getByRole("link", { name: NAMES[origin] })).toHaveAttribute("href", origin);
  }
  await expect(explanation.locator('a[href*="evil"]')).toHaveCount(0);
});

test("a Reserve click on an offer that expired while the timer was late opens no shop window", async ({ page }) => {
  await ask(page, { beforeGoto: () => page.clock.install({ time: new Date() }) });
  const volta = row(page, VOLTA);
  await expect(volta).toHaveAttribute("data-state", "confirmed");
  // A background tab runs its timers late: the time moves, the countdown does not run. So stop
  // the clock first. If it runs, the countdown can remove the button before the click.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 60_000);
  await page.clock.setSystemTime(Date.now() + 31 * 60_000);
  await expect(volta).toHaveAttribute("data-state", "confirmed");
  const popups = [];
  page.context().on("page", (popup) => popups.push(popup));
  await volta.getByRole("button", { name: "Reserve" }).click();
  await expect(volta).toHaveAttribute("data-reason", "expired");
  expect(popups).toEqual([]);
});

test("the guard checks the explanation as the page shows it, after the links become text", async ({ page }) => {
  // In Markdown the guard sees "2 of" (a count). The page would show "€2 of them".
  await ask(page, { script: { answer: `It costs €[2 of](${VOLTA}) them.` } });
  const explanation = page.locator("#results-explanation");
  await expect(explanation).toHaveAttribute("data-replaced", "true");
  await expect(explanation).not.toContainText("€2");

  // The runtime draws the chat bubble from the raw answer, with its own Markdown rules: a
  // link in bold stays raw there, address included. So the raw text is checked also.
  // 777 is no checked price (Volta's Sonar SX-200 costs 189, which the guard keeps).
  await ask(page, { script: { answer: `**[Volta Audio](${VOLTA}/offer/777)** is the best offer.` } });
  await expect(explanation).toHaveAttribute("data-replaced", "true");
  await expect(answerBubble(page)).toHaveText(await explanation.textContent());
  await expect(page.locator("#ns-msgs")).not.toContainText("777");
});
