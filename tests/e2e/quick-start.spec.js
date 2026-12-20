// End-to-end tests of the two short ways to start a request, with the scripted model
// (stub-model.js): the "Try it in 60 seconds" button and an address with a filled request,
// such as /?product=Echo+Mini&city=Kyiv.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.

import { test, expect } from "@playwright/test";
import { installStubModel } from "./stub-model.js";

const CONNECTED = "Assistant connected to this page.";

function openCards(page) {
  return page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") });
}

test("Try it in 60 seconds sends a filled request with one click, and each shop still needs a consent", async ({ page }) => {
  const asked = [];
  page.on("request", (request) => {
    if (/^http:\/\/127\.0\.0\.1:879[123]\//.test(request.url())) asked.push(request.url());
  });
  await installStubModel(page);
  await page.goto("/");
  const button = page.getByRole("button", { name: "Try it in 60 seconds" });
  await expect(page.locator("#assistant-status")).toHaveText(CONNECTED);
  // Old limits of the form must not change the result of the demo request.
  await page.getByLabel("Maximum price, EUR").fill("5");
  await button.click();

  await expect(page.getByLabel("Product")).toHaveValue("Sonar SX-200");
  await expect(page.getByLabel("Delivery city")).toHaveValue("Kyiv");
  await expect(page.getByLabel("Maximum price, EUR")).toHaveValue("");
  // The first card waits for the buyer. No shop gets a request before that.
  await expect(openCards(page)).toHaveCount(1);
  expect(asked).toEqual([]);
  // During a request the button refuses and keeps the text that the buyer typed.
  await page.getByLabel("Product").fill("Halo H3");
  await button.click();
  await expect(page.locator("#assistant-status")).toHaveText("Wait until the assistant finishes the current request.");
  await expect(page.getByLabel("Product")).toHaveValue("Halo H3");
  for (let shop = 0; shop < 3; shop += 1) {
    await openCards(page).first().getByRole("button", { name: "Allow", exact: true }).click();
  }
  await expect(page.locator("#results-rows tr")).toHaveCount(3);
  await expect(page.locator("#results-heading")).toHaveText("Sonar SX-200, delivery to Kyiv");
  await expect(page.locator('#results-rows tr[data-state="confirmed"]')).toHaveCount(1);
  await expect(page.locator("#results-rows tr[data-filter]")).toHaveCount(0);
});

test("Try it in 60 seconds works only when the assistant is ready", async ({ page }) => {
  await installStubModel(page);
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  await page.route("**/agent-manifest.json", async (route) => {
    await gate;
    await route.continue();
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const button = page.getByRole("button", { name: "Try it in 60 seconds" });
  await expect(button).toBeDisabled();
  release();
  await expect(button).toBeEnabled();
});

test("an address with a product and a city fills the form and sends nothing", async ({ page }) => {
  await installStubModel(page);
  await page.goto("/?product=Echo+Mini&city=Lviv");
  await expect(page.locator("#assistant-status")).toHaveText(CONNECTED);
  await expect(page.getByLabel("Product")).toHaveValue("Echo Mini");
  await expect(page.getByLabel("Delivery city")).toHaveValue("Lviv");
  expect(page.stubPrompts).toEqual([]);
  await expect(page.locator("#ns-msgs .ns-msg.user")).toHaveCount(0);

  // An unknown city keeps the first city, and the product follows the limit of the field.
  await page.goto(`/?product=${"x".repeat(200)}&city=Atlantis`);
  await expect(page.getByLabel("Product")).toHaveValue("x".repeat(80));
  await expect(page.getByLabel("Delivery city")).toHaveValue("Kyiv");
});
