// End-to-end tests for "Connect with Otari" in the AI model settings. "npm run dev" must run.
// Otari moved its sign-in to its API hosts once, and the old address answered 404. These tests
// make sure that each button opens the sign-in of its region. The test answers the sign-in
// request itself, so no request leaves the browser.

import { test, expect } from "@playwright/test";
import { openAssistant } from "./stub-model.js";

const REGIONS = [
  { button: "Connect with Otari (US)", host: "api.otari.ai" },
  { button: "Connect with Otari (EU)", host: "eu.api.otari.ai" },
];

for (const { button, host } of REGIONS) {
  test(`"${button}" opens the sign-in on ${host}`, async ({ page, context }) => {
    await context.route(/^https:\/\/([a-z0-9-]+\.)*otari\.ai\//, (route) => route.fulfill({ contentType: "text/html", body: "<title>Sign-in stub</title>" }));
    await page.goto("/");
    await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
    await openAssistant(page);
    const settings = page.locator("#agent-app details.ns-settings");
    if (!(await settings.evaluate((element) => element.open))) await settings.locator("summary").first().click();
    await page.getByRole("button", { name: button, exact: true }).click();
    await page.waitForURL(/otari\.ai/);

    const url = new URL(page.url());
    expect(url.origin + url.pathname).toBe(`https://${host}/api/v1/oauth/apps/authorize`);
    expect(url.searchParams.get("client_id")).toBe("http://localhost:8788");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:8788/");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  });
}
