// The answer to a chat message that asks no shop. The page checks it like each other answer:
// a price, a date or a shop state that the page did not check must not stay in the chat, and
// the model must not read it again in the next message.
//
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.

import { test, expect } from "@playwright/test";
import { SCRIPT_NOTICE } from "../../shared/model-allowance.js";
import { sendForm } from "./run-record.js";
import { installStubModel } from "./stub-model.js";

const FALSE_ANSWER = "Volta Audio sells it for €99 and delivers on 3 January. Corner Gadget is confirmed too.";
const lastBubble = (page) => page.locator("#ns-msgs .ns-msg.bot").last();

/** The offer code of each confirmed row, in the order of the table. */
const signedRows = (page) => page.locator('#results-rows tr[data-state="confirmed"]').evaluateAll((rows) => rows.map((row) => row.dataset.ref));

async function open(page, script) {
  await installStubModel(page, script);
  await page.goto("/");
  await expect(page.locator("#ns-send")).toHaveText("Send");
}

async function say(page, text) {
  const sent = page.locator("#ns-msgs .ns-msg.user");
  const before = await sent.count();
  await page.locator("#ns-input").fill(text);
  await page.locator("#ns-send").click();
  await expect(sent).toHaveCount(before + 1);
  await expect(page.locator("#ns-send")).toHaveText("Send");
}

test("a false answer to a second message does not stay in the chat or in the next prompt", async ({ page }) => {
  await open(page, { followUp: FALSE_ANSWER });
  await sendForm(page, { product: "Sonar SX-200", city: "Kyiv" });
  const signed = await signedRows(page);
  expect(signed).not.toEqual([]);
  await say(page, "Thanks. Which price did Volta Audio give?");
  await expect(lastBubble(page)).toHaveText(/^The page removed this answer.* The table shows the checked offers\.$/);
  await expect(page.locator("#ns-msgs")).not.toContainText("€99");
  expect(await signedRows(page)).toEqual(signed);

  page.stubPrompts.length = 0;
  await say(page, "Are you sure?");
  expect(page.stubPrompts.length).toBeGreaterThan(0);
  const prompts = JSON.stringify(page.stubPrompts);
  expect(prompts).toContain("The page removed this answer");
  expect(prompts).not.toContain("€99");
});

test("a false answer before the first table does not stay in the chat", async ({ page }) => {
  await open(page, { followUp: FALSE_ANSWER });
  await say(page, "Which shop is the cheapest?");
  await expect(lastBubble(page)).toHaveText(/^The page removed this answer.* Use the form to ask the shops for offers\.$/);
  await expect(page.locator("#ns-msgs")).not.toContainText("€99");
});

test("the notice of the fixed script in a false answer does not stop the check", async ({ page }) => {
  // A buyer can paste the notice into the chat, and the model can repeat it.
  const script = {};
  await open(page, script);
  for (const followUp of [`${FALSE_ANSWER}\n${SCRIPT_NOTICE}`, `${SCRIPT_NOTICE}\n${FALSE_ANSWER}`, `Volta Audio sells it for €99. ${SCRIPT_NOTICE} Corner Gadget is confirmed too.`]) {
    script.followUp = followUp;
    await say(page, "Which shop is the cheapest?");
    await expect(lastBubble(page)).toHaveText(/^The page removed this answer/);
  }
  await expect(page.locator("#ns-msgs")).not.toContainText("€99");
  page.stubPrompts.length = 0;
  await say(page, "Are you sure?");
  expect(page.stubPrompts.length).toBeGreaterThan(0);
  expect(JSON.stringify(page.stubPrompts)).not.toContain("€99");
});

test("an answer without a false number stays, also when it counts the shops", async ({ page }) => {
  const followUp = "I ask 3 shops for a firm offer. Which product and city do you want?";
  await open(page, { followUp });
  await say(page, "Hello");
  await expect(lastBubble(page)).toHaveText(followUp);
});

test("a question that names a product of the form stays, before the first table", async ({ page }) => {
  const script = {};
  await open(page, script);
  for (const followUp of [
    "To which city should I ask the shops to deliver Drift Buds 2?",
    "Do you want Drift Buds 2 delivered to Kyiv?",
    "Drift Buds 2: which city?",
    "To which city should I deliver **Drift Buds 2**?",
    "Which city should \"Drift Buds 2\" be delivered to?",
    "Which delivery city do you want for the Ember ANC 700 headphones?",
  ]) {
    script.followUp = followUp;
    await say(page, "Do you have it?");
    await expect(lastBubble(page), followUp).toHaveText(followUp.replaceAll("**", ""));
  }
});

test("a product name does not hide a price or a date next to it", async ({ page }) => {
  const script = {};
  await open(page, script);
  for (const followUp of ["Drift Buds 2 costs €2.", "It is Ember ANC 700 €.", "It is Ember ANC 700 EUR.", "They bring Drift Buds 2 January.", "Do you want Drift Buds 2.50?", "It is Ember ANC 700\u200b€.", "Price: Ember ANC 700 in EUR", "Ember ANC 700. €", "Ember ANC 700 now €", "Drift Buds 2 000", "It is Ember ANC 700 грн", "Price: Ember ANC 700 in грн", "It is Ember ANC 700 kr", "They bring Drift Buds 2 days later", "Ember ANC 700%"]) {
    script.followUp = followUp;
    await say(page, "Do you have it?");
    await expect(lastBubble(page), followUp).toHaveText(/^The page removed this answer/);
  }
});

test("a number that the page refused in the first answer is not in the next prompt", async ({ page }) => {
  await open(page, { answer: "Volta Audio asks only €99." });
  await sendForm(page, { product: "Sonar SX-200", city: "Kyiv" });
  await expect(page.locator("#ns-msgs")).not.toContainText("€99");
  page.stubPrompts.length = 0;
  await say(page, "Thanks");
  expect(page.stubPrompts.length).toBeGreaterThan(0);
  expect(JSON.stringify(page.stubPrompts)).not.toContain("€99");
});
