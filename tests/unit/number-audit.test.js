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
    for (const text of ["€99", "99 €", "EUR 99.00", "99 euros", "99,00 EUR", "The price is 99", "It costs 99"]) {
      assert.deepEqual(read(text).prices, [9900], text);
    }
    assert.deepEqual(read("€1,299.50").prices, [129950]);
    assert.deepEqual(read("1 299 EUR").prices, [129900]);
  });

  test("reads dates in the usual formats", () => {
    for (const text of ["2026-12-31", "31.12.2026", "31 December 2026", "December 31st, 2026", "31 Dec 2026", "Dec 31 2026"]) {
      assert.deepEqual(read(text).dates, ["2026-12-31"], text);
    }
    assert.deepEqual(read("by 31 December").dates, ["--12-31"]);
  });

  test("a product name, an offer code and a count of shops are not numbers", () => {
    for (const text of ["Halo H3 and Sonar SX-200 and Drift Buds 2", "OFFER: 72345678", "**OFFER:** 7K3M-9QX2", "2 shops and 3 signed offers"]) {
      assert.deepEqual(read(text), { prices: [], dates: [], other: [] }, text);
    }
  });

  test("another number is kept apart", () => {
    assert.deepEqual(read("valid for 30 minutes"), { prices: [], dates: [], other: ["30"] });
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
    assert.deepEqual(shown("You save 33 today."), [["explanation", "other", "33"]]);
    assert.deepEqual(shown("It comes on 24 December for €149."), []);
  });
});

describe("summarize", () => {
  test("counts runs, not numbers, and keeps failed runs apart", () => {
    const named = run({ texts: [say(VOLTA, "€99 or €98")] });
    const shown = run({ explanation: "€99" });
    assert.deepEqual(summarize([run(), named, shown, { error: "timeout" }]), {
      runs: 3,
      failed_runs: 1,
      named_by_signing_shop: 1,
      named_by_non_signing_shop: 0,
      named_by_own_agent: 0,
      shown_in_table: 0,
      shown_in_explanation: 1,
    });
  });
});
