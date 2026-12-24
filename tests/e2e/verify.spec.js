// The check page /verify.html: check one signed offer from a link or from pasted JSON.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.
//
// The offers come from the Volta test shop (POST /api/offers). The page reads each offer
// through the shop's action bridge and the key from the shop's own site, as the
// comparison page does.

import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";

const COMPARE = "http://localhost:8788";
const VOLTA = "http://127.0.0.1:8791";
const UNKNOWN_SHOP = "http://127.0.0.1:8799";

function watchConsole(page) {
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push({ text: message.text(), url: message.location()?.url ?? "" });
  });
  page.on("pageerror", (error) => errors.push({ text: String(error), url: "" }));
  return errors;
}

async function newOffer(request, itemId = "halo-h3") {
  const response = await request.post(`${VOLTA}/api/offers`, { data: { item_id: itemId, city: "Lviv" } });
  expect(response.status()).toBe(201);
  const { ref } = await response.json();
  const envelope = await (await request.get(`${VOLTA}/api/offers/${ref}`)).json();
  return { ref, envelope, link: `${VOLTA}/api/offers/${ref}` };
}

async function check(page, text) {
  await page.locator("#offer-input").fill(text);
  await page.getByRole("button", { name: "Check the offer" }).click();
  await expect(page.locator("#verify-result")).toHaveAttribute("data-state", /.+/);
}

test.beforeEach(async ({ page }) => {
  await page.goto(`${COMPARE}/verify.html`);
  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
});

test("an offer link of a shop gives a confirmed offer with the signed terms", async ({ page, request }) => {
  const errors = watchConsole(page);
  const { ref, envelope, link } = await newOffer(request);
  await check(page, link);

  const result = page.locator("#verify-result");
  await expect(result).toHaveAttribute("data-state", "confirmed");
  await expect(page.locator("#verify-verdict")).toHaveText("Confirmed: 127.0.0.1:8791 signed this offer");
  await expect(page.locator("#verify-origin-note")).toBeHidden();
  await expect(result).toContainText("Halo H3 (halo-h3)");
  await expect(result).toContainText("€149.00");
  await expect(result).toContainText(envelope.statement.delivery_date);
  await expect(result).toContainText("Lviv");
  await expect(result).toContainText(ref);
  await expect(result).toContainText(`${VOLTA}/.well-known/firm-offer-key.json`);
  const share = page.locator("#verify-share-link");
  await expect(share).toHaveAttribute("href", `${COMPARE}/verify.html?offer=${encodeURIComponent(link)}`);
  expect(errors).toEqual([]);
});

test("a link to the check page for a shop of this site starts the check at once", async ({ page, request }) => {
  const { link } = await newOffer(request);
  await page.goto(`${COMPARE}/verify.html?offer=${encodeURIComponent(link)}`);
  await expect(page.locator("#verify-result")).toHaveAttribute("data-state", "confirmed");
  await expect(page.locator("#offer-input")).toHaveValue(link);
});

test("a link to the check page for another shop waits for a click and asks no site before it", async ({ page }) => {
  const asked = [];
  page.on("request", (request) => {
    if (request.url().startsWith(UNKNOWN_SHOP)) asked.push(request.url());
  });
  const link = `${UNKNOWN_SHOP}/api/offers/7KQ2MXRA`;
  await page.goto(`${COMPARE}/verify.html?offer=${encodeURIComponent(link)}`);
  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
  await expect(page.locator("#offer-input")).toHaveValue(link);
  await expect(page.locator("#verify-pending")).toHaveText(
    `This check contacts ${UNKNOWN_SHOP}, which is not one of the shops on Firm Offer. Click "Check the offer" to start.`,
  );
  await page.waitForTimeout(1000);
  await expect(page.locator("#verify-result")).toBeHidden();
  expect(asked).toEqual([]);
});

test("an offer that another site signed is confirmed with a note that the site is not a Firm Offer shop", async ({ page }) => {
  // The test vector of OFFER.md: shop https://shop.example, valid until 2027-01-10T10:30:00Z.
  const spec = await readFile(new URL("../../OFFER.md", import.meta.url), "utf8");
  const block = (name) => JSON.parse(spec.match(new RegExp(`<!-- test-vector:${name} -->\\s*\`\`\`json\\n([\\s\\S]*?)\\n\`\`\``))[1]);
  await page.clock.setFixedTime(new Date("2027-01-10T10:05:00Z"));
  await page.route("https://shop.example/.well-known/firm-offer-key.json", (route) =>
    route.fulfill({ json: block("keys"), headers: { "Access-Control-Allow-Origin": "*" } }),
  );
  await page.goto(`${COMPARE}/verify.html`);
  await check(page, JSON.stringify(block("envelope")));
  await expect(page.locator("#verify-result")).toHaveAttribute("data-state", "confirmed");
  await expect(page.locator("#verify-verdict")).toHaveText("Confirmed: shop.example signed this offer");
  await expect(page.locator("#verify-origin-note")).toHaveText(/shop\.example is not one of the shops on Firm Offer/);
});

test("a key file that redirects gives key_unavailable, and the page does not follow the redirect", async ({ page }) => {
  // OFFER.md, section 4: the key file must not redirect. The ledger does not follow a redirect,
  // and the page must not either: a redirect can send the check to a key of another site.
  // Playwright does not route a redirected request, so the redirect goes to a real local key
  // file: the key of Volta. If the page followed it, the reason would be bad_signature.
  const spec = await readFile(new URL("../../OFFER.md", import.meta.url), "utf8");
  const block = (name) => JSON.parse(spec.match(new RegExp(`<!-- test-vector:${name} -->\\s*\`\`\`json\\n([\\s\\S]*?)\\n\`\`\``))[1]);
  const target = `${VOLTA}/.well-known/firm-offer-key.json`;
  const followed = [];
  page.on("request", (request) => {
    if (request.redirectedFrom()) followed.push(request.url());
  });
  await page.clock.setFixedTime(new Date("2027-01-10T10:05:00Z"));
  await page.route("https://shop.example/.well-known/firm-offer-key.json", (route) =>
    route.fulfill({ status: 302, headers: { Location: target, "Access-Control-Allow-Origin": "*" } }),
  );
  await page.goto(`${COMPARE}/verify.html`);
  await check(page, JSON.stringify(block("envelope")));
  await expect(page.locator("#verify-result")).toHaveAttribute("data-state", "unconfirmed");
  await expect(page.locator("#verify-reason")).toHaveText("The public key of the shop is not available.");
  expect(followed.filter((url) => url === target)).toEqual([]);
});

test("an offer in a check link with two shop fields names the site that the check contacts", async ({ page, request }) => {
  const asked = [];
  page.on("request", (request) => {
    if (request.url().startsWith(UNKNOWN_SHOP)) asked.push(request.url());
  });
  const { envelope } = await newOffer(request);
  // JSON.parse keeps the last "shop". The field shows the first one first.
  const statement = JSON.stringify(envelope.statement).slice(0, -1) + `,"shop":"${UNKNOWN_SHOP}"}`;
  const text = `{"statement":${statement},"signature":"${envelope.signature}","kid":"${envelope.kid}"}`;
  expect(JSON.parse(text).statement.shop).toBe(UNKNOWN_SHOP);
  await page.goto(`${COMPARE}/verify.html?offer=${encodeURIComponent(text)}`);
  await expect(page.locator("#verify-pending")).toHaveText(new RegExp(`^This check contacts ${UNKNOWN_SHOP.replace(/\./g, "\\.")}, which is not`));
  await page.locator("#offer-input").press("End");
  await page.locator("#offer-input").pressSequentially(" ");
  await expect(page.locator("#verify-pending")).toBeHidden();
  expect(asked).toEqual([]);
});

test("a link with hidden line breaks in the host is refused and asks no site", async ({ page }) => {
  const asked = [];
  page.on("request", (request) => {
    if (request.url().includes("evil.example")) asked.push(request.url());
  });
  await check(page, `${VOLTA.replace("http:", "https:")}\n\n\n\n\n\n\n.evil.example/api/offers/7KQ2MXRA`);
  await expect(page.locator("#verify-result")).toHaveAttribute("data-state", "invalid");
  expect(asked).toEqual([]);
});

test("a pasted envelope gives a confirmed offer, and a changed price fails the signature", async ({ page, request }) => {
  const errors = watchConsole(page);
  const { envelope } = await newOffer(request);

  await check(page, JSON.stringify(envelope, null, 2));
  await expect(page.locator("#verify-result")).toHaveAttribute("data-state", "confirmed");

  const changed = structuredClone(envelope);
  changed.statement.price.amount_minor -= 1000;
  await check(page, JSON.stringify(changed));
  await expect(page.locator("#verify-result")).toHaveAttribute("data-state", "unconfirmed");
  await expect(page.locator("#verify-verdict")).toHaveText("Not confirmed");
  await expect(page.locator("#verify-reason")).toHaveText(/The signature does not match the offer/);
  // The page shows no terms that did not pass the check.
  await expect(page.locator("#verify-result")).not.toContainText("€139.00");
  await expect(page.locator("#verify-share")).toBeHidden();
  expect(errors).toEqual([]);
});

test("a signed out-of-stock answer is shown as signed, not as confirmed", async ({ page, request }) => {
  const { link } = await newOffer(request, "drift-buds-2");
  await check(page, link);
  await expect(page.locator("#verify-result")).toHaveAttribute("data-state", "out_of_stock");
  await expect(page.locator("#verify-verdict")).toHaveText("Signed: 127.0.0.1:8791 says that the item is out of stock");
});

test("an unknown offer code gives offer_not_found", async ({ page }) => {
  const errors = watchConsole(page);
  await check(page, `${VOLTA}/api/offers/22222222`);
  await expect(page.locator("#verify-result")).toHaveAttribute("data-state", "unconfirmed");
  await expect(page.locator("#verify-reason")).toHaveText("The shop has no offer with this code.");
  // The shop's bridge logs the 404 of its own read.
  expect(errors.filter((error) => !(error.text.includes("404") && error.url === `${VOLTA}/api/offers/22222222`))).toEqual([]);
});

test("text that is not an offer is not checked", async ({ page }) => {
  await check(page, "hello");
  await expect(page.locator("#verify-result")).toHaveAttribute("data-state", "invalid");
  await expect(page.locator("#verify-reason")).toHaveText(/This is not an offer link/);
});

for (const width of [375, 1280]) {
  test(`screenshot of a confirmed offer at ${width} px`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 900 });
    const { link } = await newOffer(request);
    await page.goto(`${COMPARE}/verify.html?offer=${encodeURIComponent(link)}`);
    await expect(page.locator("#verify-result")).toHaveAttribute("data-state", "confirmed");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBe(0);
    await page.screenshot({ path: `test-results/verify-confirmed-${width}.png`, fullPage: true });
  });
}
