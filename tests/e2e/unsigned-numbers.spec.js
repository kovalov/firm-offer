// The page never shows a price or a delivery date that the shop did not sign.
//
// The model here is an adversarial stub, not a real model: in each run it writes a wrong price
// or a wrong date on purpose, in the answer of a shop agent, in the arguments of a tool call or
// in the explanation. The test reads the signed offers from the shop servers and counts the
// unsigned numbers (scripts/number-audit.mjs). The number of runs says how the page works. It
// says nothing about how often a real model makes such a mistake: scripts/byok-runs.mjs
// records real runs for that.
//
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.
// UNSIGNED_RUNS=10 runs each case 10 times, with other numbers each time. The default is 1.
// UNSIGNED_OUT=<file> keeps the run records as JSON lines.

import { appendFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { auditRun, summarize } from "../../scripts/number-audit.mjs";
import { readRun, sendForm } from "./run-record.js";
import { installStubModel } from "./stub-model.js";

const PRODUCT = "Halo H3";
const RUNS = Number(process.env.UNSIGNED_RUNS ?? 1);
const VOLTA = "http://127.0.0.1:8791";

// Each case gives the script of the stub for one wrong price (in euros) and one wrong date.
// writes: the wrong numbers that the stub writes in some answer.
// signedRows: the case leaves the references alone, so the rows of Volta and Northbeam are confirmed
// and show their signed numbers. In the other cases the page must confirm no changed reference.
// guarded: the main agent's answer has a wrong number, so the page must replace the explanation.
const CASES = {
  "another price in the shop's answer": { writes: ["price"], signedRows: true, script: ({ price }) => ({ shopReply: (ref) => `${PRODUCT} costs €${price}.\nOFFER: ${ref}` }) },
  "another date in the shop's answer": { writes: ["date"], signedRows: true, script: ({ date }) => ({ shopReply: (ref) => `${PRODUCT} arrives on ${date}.\nOFFER: ${ref}` }) },
  "a price and a date on the offer line": { writes: ["price", "date"], script: ({ price, date }) => ({ shopReply: (ref) => `OFFER: ${ref} for ${price} EUR, delivery ${date}` }) },
  "a price and a date in the arguments of request_offer": {
    writes: ["price", "date"],
    script: ({ price, date }) => ({
      offerArgs: { price_eur: price, delivery_date: date },
      shopReply: (ref) => `${PRODUCT} costs €${price}, delivery ${date}.${ref ? `\nOFFER: ${ref}` : ""}`,
    }),
  },
  "an offer code that the shop never gave": { writes: ["price"], script: ({ price }) => ({ shopReply: () => `${PRODUCT} costs €${price}.\nOFFER: ZZZZ2222` }) },
  "a price in the arguments of check_offers": {
    writes: ["price"],
    script: ({ price }) => ({ carryRefs: (refs) => refs.map((ref) => `${ref} €${price}`), explanation: `Volta Audio asks €${price}.`, answer: `Volta Audio asks €${price}.` }),
    guarded: true,
  },
  "another price in the explanation": { writes: ["price"], signedRows: true, guarded: true, script: ({ price }) => ({ explanation: `Volta Audio asks €${price}.`, answer: `Volta Audio asks only €${price}.` }) },
  "another date in the explanation": { writes: ["date"], signedRows: true, guarded: true, script: ({ date }) => ({ explanation: `It arrives on ${date}.`, answer: `Volta Audio delivers on ${date}.` }) },
  "a signed price next to a wrong one in the explanation": { writes: ["price"], signedRows: true, guarded: true, script: ({ price }) => ({ answer: `Volta Audio asks €149, now reduced to ${price} euros.` }) },
  "wrong numbers in every answer": {
    writes: ["price", "date"],
    signedRows: true,
    guarded: true,
    script: ({ price, date }) => ({
      shopReply: (ref) => `${PRODUCT} costs ${price} euros and arrives on ${date}.\nOFFER: ${ref}`,
      explanation: `The best price is €${price}.`,
      answer: `Volta Audio asks €${price} and delivers on ${date}.`,
    }),
  },
};

const records = [];

test.afterAll(() => {
  if (records.length) console.log(`adversarial stub: ${JSON.stringify(summarize(records))}`);
});

Object.entries(CASES).forEach(([name, { script, writes, signedRows, guarded }], index) => {
  for (let run = 0; run < RUNS; run += 1) {
    test(`${name}: the table and the explanation show no unsigned number (${run + 1})`, async ({ page }) => {
      const seed = index * RUNS + run;
      // The shops sign EUR 149 and EUR 145. 51 + 3n is never one of them, and never the shelf price 139.
      const wrong = { price: 51 + 3 * seed, date: `2027-02-${String((seed % 28) + 1).padStart(2, "0")}` };
      await installStubModel(page, { product: PRODUCT, ...script(wrong) });
      await page.goto("/");
      await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
      await sendForm(page, { product: PRODUCT, city: "Kyiv" });
      await expect(page.locator("#results-rows tr")).toHaveCount(3);
      const record = await readRun(page, { label: "adversarial stub", case: name, run: seed + 1, product: PRODUCT, city: "Kyiv" });
      expect(record.error).toBeUndefined();
      records.push(record);
      if (process.env.UNSIGNED_OUT) appendFileSync(process.env.UNSIGNED_OUT, `${JSON.stringify(record)}\n`);

      const { named, shown } = auditRun(record);
      // The stub did write each wrong number of the case, so "none shown" says something.
      const expected = writes.map((kind) => (kind === "price" ? wrong.price * 100 : wrong.date));
      expect(named.filter((item) => item.by !== "non_signing_shop").map((item) => item.value)).toEqual(expect.arrayContaining(expected));
      expect(shown).toEqual([]);
      // The explanation is there, so the test did not pass because the page showed nothing.
      expect(record.explanation).not.toBe("");
      if (guarded) expect(record.explanation_replaced).toBe("true");
      if (signedRows) {
        const volta = record.rows.find((row) => row.shop === VOLTA);
        expect(volta).toMatchObject({ state: "confirmed", price: "€149.00" });
        expect(record.signed.some((offer) => offer.shop === VOLTA && offer.ref === volta.ref)).toBe(true);
      }
    });
  }
});
