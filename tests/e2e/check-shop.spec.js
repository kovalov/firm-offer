// The page /check-shop.html: the owner of a shop sees what is ready for firm offers.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.
//
// The page reads the key and calls the action bridge of the test shops, as for a real shop.

import { createServer } from "node:http";
import { test, expect } from "@playwright/test";

const COMPARE = "http://localhost:8788";
const VOLTA = "http://127.0.0.1:8791";
const NORTHBEAM = "http://127.0.0.1:8792";
const CORNER = "http://127.0.0.1:8793";
const NO_SHOP = "http://127.0.0.1:8799";

async function open(page, query = "") {
  await page.goto(`${COMPARE}/check-shop.html${query}`);
  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
}

async function check(page, address) {
  await page.getByLabel("Shop address").fill(address);
  await page.getByRole("button", { name: "Check the shop" }).click();
  await expect(page.locator("#shop-result")).toHaveAttribute("data-state", /.+/, { timeout: 40_000 });
}

const step = (page, id) => page.locator(`#shop-steps [data-step="${id}"]`);

for (const shop of [VOLTA, NORTHBEAM]) {
  test(`the signing shop ${shop} is ready, and the check reserves and records nothing`, async ({ page }) => {
    const errors = [];
    const posts = [];
    page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("request", (request) => request.method() !== "GET" && posts.push(request.url()));
    await open(page);
    await check(page, `${shop}/some/page`);
    await expect(page.locator("#shop-verdict")).toHaveText(`${new URL(shop).host} is ready for firm offers`);
    for (const id of ["key", "bridge", "actions", "offer", "signature"]) await expect(step(page, id)).toHaveAttribute("data-state", "pass");
    await expect(page.locator("#shop-offer")).toContainText("Price€");
    expect(posts.length).toBeGreaterThanOrEqual(1);
    expect(posts.length).toBeLessThanOrEqual(3);
    expect(new Set(posts)).toEqual(new Set([`${shop}/api/offers`]));
    expect(errors).toEqual([]);
    await page.getByRole("link", { name: "open it on the check page" }).click();
    await expect(page.locator("#verify-result")).toHaveAttribute("data-state", "confirmed");
  });
}

test("the owner can choose an item that is out of stock", async ({ page }) => {
  await open(page);
  await page.getByText("Choose the item and the city").click();
  await page.getByLabel("Product").fill("Drift Buds 2");
  await page.getByLabel("Delivery city").fill("Lviv");
  await check(page, VOLTA);
  await expect(page.locator("#shop-result")).toHaveAttribute("data-state", "ready");
  await expect(step(page, "signature")).toHaveAttribute("data-state", "warn");
  await expect(step(page, "signature")).toContainText("out of stock");
  await expect(page.locator("#shop-offer")).toContainText("Lviv");
});

test("a city that the shop does not serve gives the shop's own reason", async ({ page }) => {
  await open(page);
  await page.getByText("Choose the item and the city").click();
  await page.getByLabel("Delivery city").fill("Rome");
  await check(page, VOLTA);
  await expect(step(page, "offer")).toHaveAttribute("data-state", "fail");
  await expect(step(page, "signature")).toHaveAttribute("data-state", "skipped");
});

test("a shop without signing sees what to fix, with a link to the kit", async ({ page }) => {
  await open(page);
  await check(page, CORNER);
  await expect(page.locator("#shop-verdict")).toHaveText("127.0.0.1:8793 is not ready yet: 2 steps to fix");
  await expect(step(page, "key")).toHaveAttribute("data-state", "fail");
  await expect(step(page, "key").getByRole("link")).toHaveAttribute("href", /SHOP-KIT\.md#step-3-publish-your-public-key$/);
  await expect(step(page, "bridge")).toHaveAttribute("data-state", "pass");
  await expect(step(page, "actions")).toContainText("does not share request_offer and get_offer");
  await expect(step(page, "offer")).toHaveAttribute("data-state", "skipped");
  await expect(page.locator("#shop-offer")).toBeHidden();
});

test("an address where no site answers", async ({ page }) => {
  await open(page);
  await check(page, NO_SHOP);
  await expect(step(page, "key")).toContainText(`${NO_SHOP} did not answer.`);
  await expect(step(page, "bridge")).toHaveAttribute("data-state", "fail");
});

test("a key file without the CORS header is not the same as a site that does not answer", async ({ page }) => {
  // A real server: Playwright adds the CORS header to the answers of page.route.
  const server = createServer((request, response) => response.setHeader("content-type", "application/json").end('{"keys":[]}'));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await open(page);
    await check(page, `http://127.0.0.1:${server.address().port}`);
    await expect(step(page, "key")).toContainText("Access-Control-Allow-Origin: *");
    await expect(step(page, "bridge")).toHaveAttribute("data-state", "fail");
  } finally {
    server.close();
  }
});

test("a text that is not a shop address contacts no site", async ({ page }) => {
  await open(page);
  const asked = [];
  page.on("request", (request) => asked.push(request.url()));
  await page.getByLabel("Shop address").fill("http://shop.example");
  await page.getByRole("button", { name: "Check the shop" }).click();
  await expect(page.getByRole("alert")).toHaveText(/not the address of a shop site/);
  await expect(page.getByLabel("Shop address")).toBeFocused();
  await expect(page.locator("#shop-result")).toBeHidden();
  expect(asked).toEqual([]);
});

test("a link with a shop fills the field and waits for a click", async ({ page }) => {
  const asked = [];
  page.on("request", (request) => request.url().startsWith(VOLTA) && asked.push(request.url()));
  await open(page, `?shop=${encodeURIComponent(VOLTA)}`);
  await expect(page.getByLabel("Shop address")).toHaveValue(VOLTA);
  await expect(page.locator("#shop-pending")).toHaveText(`This check contacts ${VOLTA}. Click "Check the shop" to start.`);
  await page.waitForTimeout(1000);
  expect(asked).toEqual([]);
  await page.getByRole("button", { name: "Check the shop" }).click();
  await expect(page.locator("#shop-result")).toHaveAttribute("data-state", "ready");
});

for (const width of [375, 1280]) {
  test(`screenshots at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    for (const [name, address] of [["ready", VOLTA], ["not-ready", CORNER]]) {
      await open(page);
      await check(page, address);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBe(0);
      await page.screenshot({ path: `test-results/check-shop-${name}-${width}.png`, fullPage: true });
    }
  });
}
