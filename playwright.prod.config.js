// Playwright configuration for the smoke test on the production sites (Task 20).
// The test uses the live model through the production proxy, so each run costs money.
// Run it only on purpose: "npx playwright test -c playwright.prod.config.js".

import { existsSync } from "node:fs";
import { chromium, defineConfig } from "@playwright/test";

const channel = process.env.PLAYWRIGHT_CHANNEL ?? (existsSync(chromium.executablePath()) ? undefined : "chrome");

export default defineConfig({
  testDir: "tests/e2e",
  testMatch: "smoke-prod.spec.js",
  timeout: 180_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  use: {
    baseURL: process.env.FIRM_OFFER_URL ?? "https://firm-offer.pages.dev",
    trace: "off",
    channel,
  },
});
