// Playwright configuration for the end-to-end tests in tests/e2e.
// Run "npm run build -- --env test" and "npm run dev -- --env test" before "npm run e2e".

import { existsSync } from "node:fs";
import { chromium, defineConfig } from "@playwright/test";

// Use the browser build of @playwright/test when it is installed. Otherwise use the
// installed Google Chrome. Set PLAYWRIGHT_CHANNEL to choose another channel.
const channel = process.env.PLAYWRIGHT_CHANNEL ?? (existsSync(chromium.executablePath()) ? undefined : "chrome");

export default defineConfig({
  testDir: "tests/e2e",
  // The smoke test on the production sites uses the live model and costs money. It has its
  // own configuration: playwright.prod.config.js.
  testIgnore: "smoke-prod.spec.js",
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: "http://localhost:8788",
    trace: "off",
    channel,
  },
});
