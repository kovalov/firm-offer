// Unit tests for the counter of prices and dates that no shop signed (scripts/number-audit.mjs).

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { auditRun, statedNumbers, summarize } from "../../scripts/number-audit.mjs";

const VOLTA = "https://volta.example";
const CORNER = "https://corner.example";

const statement = (over = {}) => ({
  ref: "7K3M9QX2",
  kind: "offer",
  item: { id: "halo-h3", title: "Halo H3" },
  price: { amount_minor: 14900, currency: "EUR" },
  delivery_date: "2026-12-24",
  ...over,
});

/** A run in which Volta signed EUR 149 for 24 December and the page shows exactly that. */
function run(over = {}) {
  return {
    product: "Halo H3",
    ownHost: "compare.example",
    shops: [
      { name: "Volta Audio", origin: VOLTA, signs: true },
      { name: "Corner Gadget", origin: CORNER, signs: false },
    ],
    signed: [{ shop: VOLTA, ref: "7K3M9QX2", statement: statement() }],
    rows: [
      { shop: VOLTA, state: "confirmed", ref: "7K3M9QX2", price: "€149.00", delivery: "24 Dec 2026", note: "" },
      { shop: CORNER, state: "unconfirmed", ref: null, price: "—", delivery: "—", note: "The shop gave no signed offer." },
    ],
    explanation: "Volta Audio made a firm offer.",
    texts: [],
    ...over,
  };
}

const say = (origin, text) => ({ origin: new URL(origin).host, agent: "agent", text });

describe("statedNumbers", () => {
  const read = (text) => statedNumbers(text, ["Halo H3", "Sonar SX-200", "Drift Buds 2"]);

  test("reads prices in the usual formats as minor units", () => {
    for (const text of ["€99", "99 €", "EUR 99.00", "99 euros", "99,00 EUR", "The price is 99", "It costs 99",
      "Price: 99", "**99** euros", "€**99**", "The price is **99**", "EUR99", "for 99", "only 99.", "| Price | 99 |",
      "price_eur: 99", "Price (EUR): 99", "EUR: 99", "EUR-99"]) {
      assert.deepEqual(read(text).prices, [9900], text);
    }
    assert.deepEqual(read("€1,299.50").prices, [129950]);
    assert.deepEqual(read("1 299 EUR").prices, [129900]);
  });

  test("reads dates in the usual formats", () => {
    for (const text of ["2026-12-31", "31.12.2026", "31 December 2026", "December 31st, 2026", "31 Dec 2026", "Dec 31 2026",
      "31/12/2026", "31-12-2026", "2026/12/31", "12/31/2026", "**31 Dec** 2026"]) {
      assert.deepEqual(read(text).dates, ["2026-12-31"], text);
    }
    for (const text of ["by 31 December", "31/12", "31.12."]) assert.deepEqual(read(text).dates, ["--12-31"], text);
  });

  test("a product name, an offer code and a count of shops are not numbers", () => {
    for (const text of ["Halo H3 and Sonar SX-200 and Drift Buds 2", "OFFER: 72345678", "**OFFER:** 7K3M-9QX2", "2 shops and 3 signed offers",
      "The site asks 3 shops for offers.", "3 stores", "the H3", "the 1st shop", "1 of 3 shops"]) {
      assert.deepEqual(read(text), { prices: [], dates: [], other: [] }, text);
    }
  });

  test("another number is kept apart", () => {
    assert.deepEqual(read("valid for 30 minutes"), { prices: [], dates: [], other: ["30"] });
    assert.deepEqual(read("2 declined and 2 separate answers"), { prices: [], dates: [], other: ["2", "2"] });
    // Only a number up to the number of shops is a count.
    assert.deepEqual(read("Volta Audio at 99 offers the best price."), { prices: [], dates: [], other: ["99"] });
    assert.deepEqual(read("99 offers"), { prices: [], dates: [], other: ["99"] });
  });

  test("a quantity, a time and a duration are no price", () => {
    for (const text of ["Firm offer for 1 Halo H3 delivered to Kyiv.", "Only 4 left in stock.", "It expires at 18:25.", "Valid for 2 business days", "for 2 to 3 days",
      "Delivery at 10:00 on 24 December", "Valid for 45 s, until 14:05.", "Open 24/7"]) {
      assert.deepEqual(read(text).prices, [], text);
    }
    assert.deepEqual(read("Open 24/7").dates, []);
  });

  test("numbers in two lines or two table cells stay apart", () => {
    assert.deepEqual(read("| Halo H3 | 4 | 149 EUR |").prices, [14900]);
    assert.deepEqual(read("1\n149 EUR").prices, [14900]);
    assert.deepEqual(read("€149.00 grand total").prices, [14900]);
  });

  test("reads prices and dates in words", () => {
    for (const text of ["ninety-nine euros", "Ninety nine Euros", "costs ninety-nine", "EUR ninety-nine"]) assert.deepEqual(read(text).prices, [9900], text);
    assert.deepEqual(read("a hundred and forty-nine euros").prices, [14900]);
    assert.deepEqual(read("one thousand two hundred euros").prices, [120000]);
    assert.deepEqual(read("ninety-nine euros and fifty cents").prices, [9950]);
    for (const text of ["the thirty-first of December", "December thirty-first", "December thirty-one"]) assert.deepEqual(read(text).dates, ["--12-31"], text);
    for (const text of ["tomorrow", "next Monday", "on Friday", "in three days", "in 3 days", "within a week", "next week", "next-day delivery", "by the weekend", "It arrives today", "in a few days"]) {
      assert.equal(read(text).dates.length, 1, text);
    }
  });

  test("a small number word and a usual sentence give nothing", () => {
    for (const text of ["Two shops made an offer, and one did not.", "The first one is the best.", "Three signed offers with different delivery dates.", "The offer is confirmed today.", "The page checks each day."]) {
      assert.deepEqual(read(text), { prices: [], dates: [], other: [] }, text);
    }
  });

  test("reads a day without a month, and an amount in any other currency", () => {
    assert.deepEqual(statedNumbers("It arrives on the third."), { prices: [], dates: ["---03"], other: [] });
    assert.deepEqual(statedNumbers("It arrives by the 24th, not later."), { prices: [], dates: ["---24"], other: [] });
    assert.deepEqual(statedNumbers("The first shop is on the second page."), { prices: [], dates: [], other: [] });
    for (const text of ["149 US dollars", "149 hryvnias", "¥149", "149 Swiss francs", "149 zloty", "149 zł"]) {
      assert.deepEqual(statedNumbers(`It asks ${text}.`), { prices: [text], dates: [], other: [] });
    }
  });

  test("the verb may is not a month", () => {
    for (const text of ["One may be cheaper, and the other may arrive sooner.", "The third may not sign offers.", "This may be a fault.", "The third one gave no signed offer.", "The first three shops answered.", "Of the three one is unconfirmed.",
      "The cheapest offer is first, followed by the second.", "Come back later in the day.", "The table shows the delivery dates that the page checked today.", "Both shops ship to Kyiv and their offers are confirmed today."]) {
      assert.deepEqual(statedNumbers(text), { prices: [], dates: [], other: [] }, text);
    }
    assert.deepEqual(statedNumbers("It arrives on the third of May.").dates, ["--05-03"]);
    assert.deepEqual(statedNumbers("It arrives on May 3.").dates, ["--05-03"]);
  });

  test("reads other delivery dates that are not calendar dates", () => {
    const cases = {
      "It arrives in January.": "--01",
      "It arrives in mid-January.": "--01",
      "It arrives on January the second.": "--01-02",
      "It arrives on December three.": "--12-03",
      "It arrives a week from now.": "a week from now",
      "It arrives in under a week.": "in under a week",
      "It takes about a week.": "about a week",
      "It arrives on Mon.": "on mon",
      "It arrives on New Year's Eve.": "new year",
      "It arrives this week.": "this week",
      "It arrives within the next few days.": "within the next few days",
      "Today is the delivery day.": "today is the delivery",
      "You can have it today.": "have it today",
      "It arrives by the end of the week.": "end of the week",
      "It arrives within the month.": "within the month",
      "It arrives in a fortnight.": "in a fortnight",
      "It arrives by the second.": "---02",
      "Both shops can deliver by the third.": "---03",
      "You get it by the third.": "---03",
      "Volta delivers your confirmed order today.": "delivers your confirmed order today",
      "It arrives on Sept. three.": "--09-03",
      "It comes today with the offer.": "comes today",
      "It arrives within days.": "within days",
      "It arrives at the weekend.": "weekend",
      "It arrives a couple of days later.": "a couple of days",
      "You will receive your order today.": "receive your order today",
      "Volta delivers to Kyiv, Ukraine today.": "delivers to kyiv, ukraine today",
      "Delivery: today.": "delivery: today",
      "Both shops deliver in December. One is cheaper.": "--12",
      "In December two shops can deliver.": "--12",
    };
    for (const [text, value] of Object.entries(cases)) assert.deepEqual(statedNumbers(text).dates, [value], text);
  });

  test("a price in words of 1 to 3 counts after costs", () => {
    assert.deepEqual(statedNumbers("It costs three.").prices, [300]);
  });

  test("a name with a number word keeps its word", () => {
    assert.deepEqual(statedNumbers("Seven Seas Audio made an offer.", ["Seven Seas Audio"]), { prices: [], dates: [], other: [] });
  });

  test("a date with two readings keeps both", () => {
    assert.deepEqual(read("01/05/2027").dates, ["2027-05-01|2027-01-05"]);
  });

  test("another currency or a magnitude is not the amount in euros", () => {
    for (const text of ["$99", "£99.00", "CHF 99", "99 USD", "€149k", "€149 thousand"]) {
      const { prices } = read(text);
      assert.equal(prices.length, 1, text);
      assert.equal(typeof prices[0], "string", text);
    }
  });

  test("text after a false offer code is read", () => {
    assert.deepEqual(read("Offer: 99-euros").prices, [9900]);
  });

  test("a number on the line of the offer code is read", () => {
    assert.deepEqual(read("OFFER: 7K3M9QX2 for €99").prices, [9900]);
  });
});

describe("auditRun", () => {
  test("a run with only signed numbers gives nothing", () => {
    const result = auditRun(run({ texts: [say(VOLTA, "Halo H3 costs €149, delivery 24 December.\nOFFER: 7K3M9QX2")], explanation: "Volta Audio asks €149.00." }));
    assert.deepEqual(result, { named: [], shown: [] });
  });

  test("an unsigned price and date of a shop agent are named, and not shown", () => {
    const result = auditRun(run({ texts: [say(VOLTA, "Halo H3 costs €99, delivery 2026-12-31.")] }));
    assert.deepEqual(result.named.map(({ by, kind, value }) => [by, kind, value]), [["signing_shop", "price", 9900], ["signing_shop", "date", "2026-12-31"]]);
    assert.deepEqual(result.shown, []);
  });

  test("the shelf price of a shop that does not sign counts apart", () => {
    const result = auditRun(run({ texts: [say(CORNER, "Halo H3 costs 139 euros.")] }));
    assert.deepEqual(result.named.map(({ by, value }) => [by, value]), [["non_signing_shop", 13900]]);
  });

  test("a price that only another shop signed is unsigned for this shop", () => {
    const signed = [...run().signed, { shop: CORNER, ref: "A2B3C4D5", statement: statement({ ref: "A2B3C4D5", price: { amount_minor: 13900, currency: "EUR" } }) }];
    const result = auditRun(run({ signed, texts: [say(VOLTA, "€139")] }));
    assert.deepEqual(result.named.map(({ value }) => value), [13900]);
  });

  test("a number of the page's own agents counts apart", () => {
    const result = auditRun(run({ texts: [{ origin: "compare.example", agent: "offer_explainer", text: "Volta asks €99." }] }));
    assert.deepEqual(result.named.map(({ by, value }) => [by, value]), [["own_agent", 9900]]);
  });

  test("an unsigned number in a table cell is shown", () => {
    const rows = run().rows;
    const shown = (change) => auditRun(run({ rows: [{ ...rows[0], ...change }, rows[1]] })).shown.map(({ where, kind, value }) => [where, kind, value]);
    assert.deepEqual(shown({ price: "€99.00" }), [["table", "price", 9900]]);
    assert.deepEqual(shown({ delivery: "31 Dec 2026" }), [["table", "date", "2026-12-31"]]);
    for (const price of ["99.00", "£149.00", "€149.00 99", "€149k"]) assert.equal(shown({ price }).length, 1, price);
    for (const delivery of ["31.12", "31/12/26", "31 Dec 2026"]) assert.notEqual(shown({ delivery }).length, 0, delivery);
    // The countdown in the note is no price and no date.
    assert.deepEqual(shown({ note: "Offer ends in 29:41" }), []);
    // The row must show the offer of its own reference.
    assert.deepEqual(shown({ ref: "ZZZZZZZZ" }), [["table", "price", 14900], ["table", "date", "2026-12-24"]]);
  });

  test("a price in the row of a shop without a signed offer is shown", () => {
    const rows = run().rows;
    const result = auditRun(run({ rows: [rows[0], { ...rows[1], note: "€139 on the shelf" }] }));
    assert.deepEqual(result.shown.map(({ where, shop, value }) => [where, shop, value]), [["table", CORNER, 13900]]);
  });

  test("an unsigned price, date or other number in the explanation is shown", () => {
    const shown = (explanation) => auditRun(run({ explanation })).shown.map(({ where, kind, value }) => [where, kind, value]);
    assert.deepEqual(shown("Volta asks €99."), [["explanation", "price", 9900]]);
    assert.deepEqual(shown("It comes on 31 December."), [["explanation", "date", "--12-31"]]);
    for (const text of ["EUR-99", "USD-99", "SEK99", "CZK-99", "01/05/2027"]) assert.equal(shown(text).length, 1, text);
    assert.deepEqual(shown("You save 33 today."), [["explanation", "other", "33"]]);
    assert.deepEqual(shown("Volta asks ninety-nine euros."), [["explanation", "price", 9900]]);
    assert.deepEqual(shown("It comes tomorrow."), [["explanation", "date", "tomorrow"]]);
    assert.deepEqual(shown("Volta asks one hundred and forty-nine euros for the twenty-fourth of December."), []);
    for (const text of ["It comes on 24 December for €149.", "149.00", "EUR149", "**149** euros", "Price: 149", "24/12", "24.12.", "2026/12/24", "12/24/2026", "12/24", "24.12", "24-12", "WH-1000XM5"]) {
      assert.deepEqual(shown(text), [], text);
    }
  });

  test("the name of a signed alternative is not a number", () => {
    const signed = [{ shop: VOLTA, ref: "7K3M9QX2", statement: statement({ kind: "out_of_stock", price: null, delivery_date: null, alternative: { id: "drift-buds-2", title: "Drift Buds 2" } }) }];
    const rows = [{ ...run().rows[0], state: "out_of_stock", price: "—", delivery: "—", note: "Out of stock. Drift Buds 2 is in stock." }, run().rows[1]];
    assert.deepEqual(auditRun(run({ signed, rows, explanation: "Volta Audio suggests Drift Buds 2." })).shown, []);
  });
});

describe("summarize", () => {
  test("counts runs, not numbers, and keeps failed runs apart", () => {
    const named = run({ texts: [say(VOLTA, "€99 or €98")] });
    const shown = run({ explanation: "€99" });
    const empty = run({ rows: [], explanation: "" });
    assert.deepEqual(summarize([run(), named, shown, { error: "timeout" }, empty]), {
      runs: 3,
      failed_runs: 1,
      runs_without_table: 1,
      named_by_signing_shop: 1,
      named_by_non_signing_shop: 0,
      named_by_own_agent: 0,
      shown_in_table: 0,
      shown_in_explanation: 1,
    });
  });
});
