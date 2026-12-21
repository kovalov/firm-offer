// End-to-end tests of round 2: the buyer asks the signing shops for delivery options, and
// the page picks one signed option for each shop by the buyer's private limits.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first. The scripted
// model (stub-model.js) asks only Volta Audio and Northbeam Electronics in round 2.
//
// Demo data, Halo H3 to Kyiv. Round 1: Volta EUR 149 in 1 day, Northbeam EUR 145 in 3 days.
// Round 2 option sets (shop functions files): Volta has no express option (1 day is the
// fastest), so it signs standard EUR 149 (1 day) and economy EUR 134 (6 days). Northbeam
// signs express EUR 157 (2 days), standard EUR 145 (3 days) and economy EUR 135 (7 days).

import { test, expect } from "@playwright/test";
import { installStubModel } from "./stub-model.js";

const VOLTA = "http://127.0.0.1:8791";
const NORTHBEAM = "http://127.0.0.1:8792";
const CORNER = "http://127.0.0.1:8793";
const API_ORIGIN = "http://localhost:8788";
const SHOP_ORIGINS = [VOLTA, NORTHBEAM, CORNER];
const NAMES = { [VOLTA]: "Volta Audio", [NORTHBEAM]: "Northbeam Electronics", [CORNER]: "Corner Gadget" };
const PRODUCT = "Halo H3";

function utcDate(daysFromToday) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + daysFromToday);
  return date.toISOString().slice(0, 10);
}

function row(page, origin) {
  return page.locator(`#results-rows tr[data-shop="${origin}"]`);
}

function watchConsole(page) {
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(String(error)));
  return errors;
}

// Answer each consent card of the running message (they come one at a time) with the button
// in decisions (by shop origin), or "Allow". Return the shops that showed a card.
async function answerCards(page, decisions = {}) {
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
    await card.getByRole("button", { name: decisions[origin] ?? "Allow", exact: true }).click();
  }
  return carded;
}

/**
 * Round 1 from the form, with the limits { deadline, maxPrice }. Return when the table shows.
 */
async function roundOne(page, { script = {}, limits = {} } = {}) {
  await installStubModel(page, { product: PRODUCT, ...script });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await page.getByLabel("Product").fill(PRODUCT);
  await page.getByLabel("Delivery city").selectOption("Kyiv");
  if (limits.deadline) await page.getByLabel("Needed by", { exact: true }).fill(limits.deadline);
  if (limits.maxPrice) await page.getByLabel("Maximum price, EUR").fill(limits.maxPrice);
  await page.getByRole("button", { name: "Find firm offers" }).click();
  await answerCards(page);
  await expect(page.locator("#results-rows tr")).toHaveCount(3);
  await expect(page.locator("#ns-send")).toHaveText("Send");
}

// Round 2 with the button. Return the shops that showed a card.
async function roundTwo(page, decisions) {
  const button = page.getByRole("button", { name: "Ask for delivery options" });
  await expect(button).toBeEnabled();
  await button.click();
  const carded = await answerCards(page, decisions);
  await expect(page.locator("#ns-send")).toHaveText("Send");
  return carded;
}

test("round 2 moves both shops into the budget", async ({ page }) => {
  const errors = watchConsole(page);
  await roundOne(page, { limits: { maxPrice: "140" } });
  for (const origin of [VOLTA, NORTHBEAM]) {
    await expect(row(page, origin)).toHaveAttribute("data-group", "2");
    await expect(row(page, origin)).toHaveAttribute("data-filter", "over_max_price");
  }

  const carded = await roundTwo(page);
  expect([...carded].sort()).toEqual([VOLTA, NORTHBEAM].sort());
  await expect(row(page, VOLTA)).toHaveAttribute("data-group", "1");
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-group", "1");
  expect(await page.locator("#results-rows tr").evaluateAll((rows) => rows.map((tr) => tr.dataset.shop))).toEqual([VOLTA, NORTHBEAM, CORNER]);
  await expect(row(page, VOLTA).locator('[data-cell="price"]')).toHaveAttribute("data-amount-minor", "13400");
  await expect(row(page, VOLTA)).toHaveAttribute("data-option-label", "cheapest");
  await expect(row(page, VOLTA)).toHaveAttribute("data-options", "2");
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-options", "3");
  await expect(row(page, NORTHBEAM).locator('[data-cell="price"]')).toHaveAttribute("data-amount-minor", "13500");
  await expect(row(page, VOLTA).locator(".option-choice")).toContainText("Cheapest of 2 signed options.");
  // Corner Gadget was not asked in round 2: its row stays, and the status line does not name it.
  await expect(row(page, CORNER)).toHaveAttribute("data-reason", "no_offer_ref");
  await expect(page.locator("#results-status")).not.toContainText("Corner Gadget");
  expect(errors).toEqual([]);
});

test("round 2 with a deadline picks the express option of Northbeam", async ({ page }) => {
  await roundOne(page, { limits: { deadline: utcDate(2) } });
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-filter", "after_deadline");
  await roundTwo(page);
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-group", "1");
  await expect(row(page, NORTHBEAM).locator('[data-cell="delivery"]')).toHaveAttribute("data-date", utcDate(2));
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-option-label", "fastest");
  await expect(row(page, NORTHBEAM).locator('[data-cell="price"]')).toHaveAttribute("data-amount-minor", "15700");
});

// The stub calls optionsRef with the ref and the instructions of the shop agent. Change only the
// ref of Northbeam, so its set is not found.
const breakNorthbeam = (ref, instructions) => (instructions.includes("Northbeam Electronics") ? "AAAAAAAA" : ref);

// Replace the values that change from run to run: UUIDs, refs, call ids, invocation
// numbers and times. UUIDs
// go first: the first part of a UUID can look like a ref (8 digits from 2 to 9).
function normalize(text) {
  return text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
    .replace(/\b[A-HJ-NP-Z2-9]{8}\b/g, "<ref>")
    .replace(/stub_\d+/g, "<call>")
    // The runtime numbers the agent calls in the order they start. Shops run in parallel.
    .replace(/cruse-\d+/g, "<invocation>")
    .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, "<time>");
}

// One full run (round 1 and round 2) in a new browser context. Return the shop requests
// (method, full address with the query, and body), the model prompts, both normalized, and
// the prices that the page chose.
async function recordedRun(browser, limits) {
  const context = await browser.newContext({ baseURL: API_ORIGIN });
  const page = await context.newPage();
  const shopRequests = [];
  context.on("request", (request) => {
    if (!SHOP_ORIGINS.includes(new URL(request.url()).origin)) return;
    shopRequests.push(normalize(`${request.method()} ${request.url()} ${request.postData() ?? ""}`));
  });
  await roundOne(page, { limits });
  await roundTwo(page);
  const prices = Object.fromEntries(
    await Promise.all([VOLTA, NORTHBEAM].map(async (origin) => [origin, await row(page, origin).locator('[data-cell="price"]').getAttribute("data-amount-minor")])),
  );
  const prompts = page.stubPrompts.map((body) => normalize(JSON.stringify(body.messages)));
  await context.close();
  return { shopRequests: shopRequests.sort(), prompts: prompts.sort(), prices };
}

test("two runs with different limits send the same shop requests and the same model prompts", async ({ browser }) => {
  // The two runs choose different options, so a leak of the limits would change a request.
  // The max price 137 is a number that the page, the prompts and the shops never use.
  const deadline = utcDate(2);
  const a = await recordedRun(browser, { maxPrice: "137" });
  const b = await recordedRun(browser, { deadline });
  expect(a.prices[NORTHBEAM]).toBe("13500");
  expect(b.prices[NORTHBEAM]).toBe("15700");
  // The capture holds the round 2 requests: the set is made and read at both shops.
  for (const origin of [VOLTA, NORTHBEAM]) {
    expect(a.shopRequests.some((line) => line.startsWith(`POST ${origin}/api/offer-options `))).toBe(true);
    expect(a.shopRequests.some((line) => line.startsWith(`GET ${origin}/api/offers/<ref>/options `))).toBe(true);
  }
  expect(b.shopRequests).toEqual(a.shopRequests);
  expect(b.prompts).toEqual(a.prompts);
  // No shop request and no prompt holds a limit, in any written form.
  const [year, month, day] = deadline.split("-");
  const forms = ["137", "13700", deadline, `${day}.${month}.${year}`, `${month}/${day}/${year}`, deadline.replaceAll("-", "")];
  for (const text of [...a.shopRequests, ...b.shopRequests, ...a.prompts, ...b.prompts]) {
    for (const form of forms) expect(text.includes(form), `"${form}" in ${text.slice(0, 120)}`).toBe(false);
  }
});

test("a set that the page cannot read keeps the round 1 row", async ({ page, context }) => {
  await context.route(`${NORTHBEAM}/api/offers/*/options`, (route) => route.fulfill({ status: 500, body: "{}" }));
  await roundOne(page, { limits: { maxPrice: "140" } });
  const before = await row(page, NORTHBEAM).getAttribute("data-ref");
  await roundTwo(page);
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-ref", before);
  await expect(row(page, NORTHBEAM)).not.toHaveAttribute("data-options", /.*/);
  await expect(page.locator("#results-status")).toContainText("No checked delivery options from Northbeam Electronics.");
  // Volta gave its set, so its row changed.
  await expect(row(page, VOLTA)).toHaveAttribute("data-options", "2");
});

test("an option that is neither the cheapest nor the fastest says it was chosen", async ({ page }) => {
  // Deadline in 3 days: Northbeam express (2 days) and standard (3 days) are on time, and
  // standard is the cheaper of the two. Economy is cheaper, express is faster.
  await roundOne(page, { limits: { deadline: utcDate(3) } });
  await roundTwo(page);
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-option-label", "chosen");
  await expect(row(page, NORTHBEAM).locator(".option-choice")).toContainText("Chosen from 3 signed options.");
  await expect(row(page, NORTHBEAM).locator('[data-cell="price"]')).toHaveAttribute("data-amount-minor", "14500");
});

test("a changed option in the set is never chosen", async ({ page, context }) => {
  // The bridge frame of Volta reads the set from its server. Change the price inside the
  // economy envelope after the shop signed it: the signature check must drop it.
  await context.route(`${VOLTA}/api/offers/*/options`, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    for (const envelope of body.offers) {
      if (envelope.statement.terms === "economy") envelope.statement.price.amount_minor = 9900;
    }
    await route.fulfill({ response, json: body });
  });
  await roundOne(page, { limits: { maxPrice: "140" } });
  await roundTwo(page);
  await expect(row(page, VOLTA)).toHaveAttribute("data-options", "1");
  await expect(row(page, VOLTA).locator('[data-cell="price"]')).toHaveAttribute("data-amount-minor", "14900");
  // One checked option is no choice: the note has no label.
  await expect(row(page, VOLTA).locator(".option-choice")).toHaveText("");
  await expect(row(page, VOLTA)).toHaveAttribute("data-group", "2");
});

test("a shop without options keeps its round 1 row and the status line names it", async ({ page }) => {
  await roundOne(page, { script: { optionsRef: breakNorthbeam } });
  const before = await row(page, NORTHBEAM).getAttribute("data-ref");
  await roundTwo(page);
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-ref", before);
  await expect(row(page, NORTHBEAM)).not.toHaveAttribute("data-options", /.*/);
  await expect(page.locator("#results-status")).toContainText("No checked delivery options from");
  await expect(page.locator("#results-status")).toContainText("Northbeam Electronics");
});

test("an expired round 1 row stays expired when round 2 gives no option", async ({ page }) => {
  await page.clock.install();
  await roundOne(page, { script: { optionsRef: breakNorthbeam } });
  // The offers are valid for 30 minutes.
  await page.clock.runFor(31 * 60_000);
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-reason", "expired");
  await roundTwo(page);
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-state", "unconfirmed");
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-reason", "expired");
});

test("a reserved round 1 row is not replaced in round 2", async ({ page }) => {
  await roundOne(page, { limits: { maxPrice: "140" } });
  const volta = row(page, VOLTA);
  const ref = await volta.getAttribute("data-ref");
  const popupEvent = page.waitForEvent("popup");
  await volta.getByRole("button", { name: "Reserve" }).click();
  const popup = await popupEvent;
  const closed = popup.waitForEvent("close");
  await popup.getByRole("button", { name: "Confirm reservation" }).click();
  await closed;
  await expect(volta).toHaveAttribute("data-reserved", /^RSV-/);

  await roundTwo(page);
  await expect(volta).toHaveAttribute("data-ref", ref);
  await expect(volta).toHaveAttribute("data-reserved", /^RSV-/);
  await expect(volta).not.toHaveAttribute("data-options", /.*/);
  await expect(page.locator("#results-status")).toContainText("Your reserved or recorded offer stays for Volta Audio.");
  // Northbeam was not reserved, so round 2 changed it.
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-options", "3");
});

test("Record after round 2 sends the envelope of the chosen option", async ({ page }) => {
  const posted = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/ledger/promises") posted.push(request.postDataJSON());
  });
  await roundOne(page, { limits: { maxPrice: "140" } });
  await roundTwo(page);
  await page.getByRole("button", { name: "Record promises in the ledger" }).click();
  await page.locator("#ledger-dialog").getByRole("button", { name: "Record", exact: true }).click();
  await expect.poll(() => posted.length).toBeGreaterThanOrEqual(2);
  const volta = posted.find((body) => body.envelope.statement.shop === VOLTA);
  expect(volta.envelope.statement.terms).toBe("economy");
  expect(volta.envelope.statement.price.amount_minor).toBe(13400);
});

test("round 2 uses the limits of the shown table, not the edited form", async ({ page }) => {
  await roundOne(page, { limits: { maxPrice: "140" } });
  await page.getByLabel("Maximum price, EUR").fill("999");
  await roundTwo(page);
  await expect(row(page, VOLTA).locator('[data-cell="price"]')).toHaveAttribute("data-amount-minor", "13400");
  await expect(row(page, VOLTA)).toHaveAttribute("data-group", "1");
});

test("the round 2 button is hidden before the first table and disabled while a message runs", async ({ page }) => {
  await installStubModel(page, { product: PRODUCT });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  const button = page.locator("#options-button");
  await expect(button).toBeHidden();
  await page.getByLabel("Product").fill(PRODUCT);
  await page.getByLabel("Delivery city").selectOption("Kyiv");
  await page.getByRole("button", { name: "Find firm offers" }).click();
  await answerCards(page);
  await expect(button).toBeVisible();
  // A double click sends one message only.
  await button.dblclick();
  await expect(button).toBeDisabled();
  await answerCards(page);
  await expect(button).toBeEnabled();
  await expect(page.locator("#ns-msgs .ns-msg.user")).toHaveCount(2);
});

test("the round 2 button is hidden after a table from a message typed in the chat", async ({ page }) => {
  await installStubModel(page, { product: PRODUCT });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await page.locator("#ns-input").fill(`Find a firm offer for ${PRODUCT} delivered to Kyiv.`);
  await page.locator("#ns-send").click();
  await answerCards(page);
  await expect(page.locator("#results-rows tr").first()).toBeVisible();
  await expect(page.locator("#options-button")).toBeHidden();
});

for (const width of [375, 1280]) {
  test(`round 2 table at ${width} px: no horizontal scroll, the other options open`, async ({ browser }) => {
    const context = await browser.newContext({ baseURL: API_ORIGIN, viewport: { width, height: 900 }, deviceScaleFactor: 2, reducedMotion: "reduce" });
    const page = await context.newPage();
    const errors = watchConsole(page);
    await roundOne(page, { limits: { maxPrice: "140" } });
    await roundTwo(page);
    await row(page, NORTHBEAM).locator(".option-list > summary").click();
    await expect(row(page, NORTHBEAM).locator(".option-list li")).toHaveCount(2);
    const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, view: window.innerWidth }));
    expect(widths.page).toBeLessThanOrEqual(widths.view);
    await page.locator("#results").screenshot({ path: `tests/e2e/screenshots/delivery-options-${width}.png` });
    expect(errors).toEqual([]);
    await context.close();
  });
}

// The network of each shop call of this page's front agent since the page opened, in order.
function shopTools(page) {
  return page.evaluate(() => window.__nsweb.trace.events
    .filter((event) => event.kind === "tool" && event.phase === "end" && event.origin === location.host && !event.tool.startsWith("website_") && event.tool !== "offer_explainer")
    .map((event) => event.tool));
}

// The tool names and the instructions that the shop agents got, from the captured model calls.
function shopPrompts(page) {
  return page.stubPrompts
    .map((body) => ({ tools: (body.tools ?? []).map((tool) => tool.function.name), system: body.messages[0].content }))
    .filter(({ tools }) => tools.some((name) => /^website_(find_items|request_)/.test(name)));
}

test("each round asks its own network of the signing shops", async ({ page }) => {
  await roundOne(page);
  expect((await shopTools(page)).sort()).toEqual(["corner_gadget", "northbeam_electronics", "volta_audio"]);
  // The round 1 agent of a shop does not know the delivery options: they made it ask for the
  // city that the request gives.
  for (const { tools, system } of shopPrompts(page)) {
    expect(system).not.toMatch(/delivery options/i);
    expect(tools).not.toContain("website_request_options");
  }

  page.stubPrompts.length = 0;
  await roundTwo(page);
  expect((await shopTools(page)).slice(3).sort()).toEqual(["northbeam_delivery_options", "volta_delivery_options"]);
  for (const { tools } of shopPrompts(page)) {
    expect(tools).toContain("website_request_options");
    expect(tools).not.toContain("website_request_offer");
  }

  // The next request from the form is round 1 again.
  await page.getByRole("button", { name: "Find firm offers" }).click();
  await answerCards(page);
  await expect(page.locator("#ns-send")).toHaveText("Send");
  expect((await shopTools(page)).slice(5).sort()).toEqual(["corner_gadget", "northbeam_electronics", "volta_audio"]);
});

test("a delivery options network that fails keeps the round 1 row", async ({ page, context }) => {
  await context.route(`${VOLTA}/volta_delivery_options.network.json`, (route) => route.fulfill({ status: 500, body: "" }));
  await roundOne(page);
  const ref = await row(page, VOLTA).getAttribute("data-ref");
  await roundTwo(page);
  await expect(row(page, VOLTA)).toHaveAttribute("data-ref", ref);
  await expect(page.locator("#results-status")).toContainText("No checked delivery options from Volta Audio");
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-options", "3");
});
