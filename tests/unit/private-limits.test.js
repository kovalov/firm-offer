import assert from "node:assert/strict";
import { test } from "node:test";
import { limitInText } from "../../shared/private-limits.js";

function expectAll(texts, expected) {
  for (const text of texts) assert.equal(limitInText(text), expected, JSON.stringify(text));
}

test("a text with a maximum price gives price", () => {
  expectAll([
    "Halo H3 under 147 EUR",
    "Halo H3 €147",
    "Halo H3 147€",
    "Halo H3 for 1,470.50 euros",
    "Halo H3 max 150",
    "Halo H3 below 90",
    "Find Halo H3 to Kyiv, my maximum is 150 EUR",
    "My budget is about 200, find Halo H3",
    "Halo H3, no more than 150",
    "Halo H3 cheaper than 150",
    "Halo H3 up to £150",
    "Halo H3 до 6000 грн",
    "Halo H3 ＵＮＤＥＲ １５０",
    "Halo H3, 150 max",
    "Halo H3, 150 or less",
    "Halo H3 <150",
    "Halo H3 <= 150",
    "Halo H3 max:150",
    "Halo H3 under 2k",
    "Halo H3, it should not cost more than 150",
    "Halo H3, it shouldn’t cost more than 150",
    "Halo H3, don't go any higher than 150",
    "Halo H3, I won't go higher than 150",
    "Halo H3, I never pay more than 150",
    "Halo H3, not higher than 150",
    "Halo H3 budget:150",
    "Halo H3 max. 150",
    "Halo H3, limit 150",
    "Halo H3, I don't want to pay more than 150",
    "Halo H3, I can pay 150",
    "Halo H3, I can spend up to 150",
    "Halo H3 under ~150",
    "Halo H3 under approx. 150",
    "Halo H3 150 max please",
    "Halo H3, 150 at most",
    "TV for 1.5k EUR",
    "Halo H3 не дороже 150",
    "Halo H3, бюджет 150",
    "Halo H3 не дорожче 150",
  ], "price");
});

test("a text with a needed-by date gives date", () => {
  expectAll([
    "Halo H3 by 2026-12-30",
    "Halo H3 before 30.12",
    "Halo H3 by December 30",
    "Halo H3, 30th of Dec",
    "Halo H3 by Friday",
    "I need Halo H3 no later than tomorrow",
    "Halo H3 within 2 days",
    "Halo H3 2027-01-05",
    "I need Halo H3 tomorrow",
    "Halo H3 for Friday",
    "Halo H3 by the 30th",
    "Halo H3 this Friday",
    "I need Halo H3 Friday",
    "Halo H3 by Fri",
    "Halo H3 before January",
    "Halo H3 by end of week",
    "Halo H3 by the end of the month",
    "Halo H3 within 48 hours",
    "Halo H3 within a week",
    "Halo H3 30.12.26",
    "Halo H3 deadline 30.12",
    "Halo H3 by 5.1",
    "Halo H3 before 7.1",
    "Halo H3 до 30 грудня",
    "Halo H3 до 30 декабря",
    "Halo H3 завтра",
  ], "date");
});

test("a text with both limits gives both", () => {
  expectAll(["Halo H3 under 150 EUR by Friday", "By 2026-12-30, max 150: Halo H3"], "both");
});

test("a product name or a usual request has no limit", () => {
  expectAll([
    "", null, undefined,
    "Sonar SX-200", "Halo H3", "Nova Pro", "Ember ANC 700", "Kite Open-Ear", "Drift Buds 2",
    "Pulse Mini Speaker", "Pulse Max Speaker", "Echo Mini", "Echo Mini (demo: last unit)",
    "Sony WH-1000XM5", "AirPods Max 2", "Sonos 100 Max speaker", "headphones by Sony", "JBL Flip 6",
    "soundbar for 5.1 surround", "headset for 7.1 gaming", "headphones for 24 hours of music",
    "Do you have more than 20 units in stock?", "Which shop has more than 1000 reviews?",
    "headphones rated higher than 4.5",
    "headphones with up to 40 hours of battery", "speaker under 500 g",
    "Find firm offers for Halo H3 delivered to Kyiv.",
    "Ask the shops for delivery options for Halo H3 delivered to Kyiv.",
    "What headphones does Volta sell?",
  ], null);
});

test("a limit at the end of a very long text is found", () => {
  assert.equal(limitInText(`${"headphones ".repeat(1_000)}under 147 EUR`), "price");
});

test("a very long text does not make the check slow", () => {
  const started = performance.now();
  for (const part of ["under ", "1 ", "max is ", "1,", "by "]) limitInText(part.repeat(20_000));
  assert.ok(performance.now() - started < 500);
});
