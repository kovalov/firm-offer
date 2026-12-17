// Playwright configuration for the end-to-end tests in tests/e2e.
// Run "npm run build -- --env test" and "npm run dev" before "npm run e2e".

import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: "http://localhost:8788",
    trace: "off",
    // The browser build that @playwright/test 1.66 expects is not installed on this
    // machine. The installed Google Chrome runs the tests instead.
    channel: "chrome",
  },
});
