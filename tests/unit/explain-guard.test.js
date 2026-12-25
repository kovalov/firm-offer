import assert from "node:assert/strict";
import { test } from "node:test";
import * as fc from "fast-check";
import { rankRows } from "../../shared/compare.js";
import { guardExplanation } from "../../shared/explain-guard.js";

// Set FC_NUM_RUNS to run the properties more times, for example FC_NUM_RUNS=20000.
const NUM_RUNS = Number(process.env.FC_NUM_RUNS ?? 300);

const VOLTA = "https://voltaudio-shop.pages.dev";
const NORTHBEAM = "https://northbeam-electronics.pages.dev";
const CORNER = "http://127.0.0.1:8793";
const QUIET = "https://quiet-shop.pages.dev";

function statement(shop, changes = {}) {
  return {
    v: 1,
    kind: "offer",
    ref: "7KQ2MXRA",
    shop,
    item: { id: "sx-200", title: "Sonar SX-200" },
    price: { amount_minor: 18900, currency: "EUR" },
    city: "Kyiv",
    delivery_date: "2026-12-04",
    issued_at: "2026-12-01T10:00:00.000Z",
    expires_at: "2026-12-01T10:30:00.000Z",
    alternative: null,
    ...changes,
  };
}

// Volta: confirmed, EUR 189.00, delivery 2026-12-04, group 1.
// Northbeam: confirmed, EUR 4,200.00, delivery 2026-12-02, over the max price, group 2.
// Corner: unconfirmed, group 3. Quiet: out of stock with an alternative, group 4.
const ROWS = rankRows(
  [
    { shop: VOLTA, shopName: "Volta Audio", state: "confirmed", statement: statement(VOLTA) },
    {
      shop: NORTHBEAM,
      shopName: "Northbeam Electronics",
      state: "confirmed",
      statement: statement(NORTHBEAM, {
        item: { id: "halo-h3", title: "Halo H3" },
        price: { amount_minor: 420000, currency: "EUR" },
        delivery_date: "2026-12-02",
      }),
    },
    { shop: CORNER, state: "unconfirmed", reason: "no_offer_ref" },
    {
      shop: QUIET,
      shopName: "Quiet Shop",
      state: "out_of_stock",
      statement: statement(QUIET, { kind: "out_of_stock", price: null, delivery_date: null, alternative: { id: "sx-300", title: "Sonar SX-300" } }),
    },
  ],
  { deadline: "2026-12-04", maxPriceMinor: 300000 },
);

function assertKept(text, rows = ROWS) {
  assert.deepEqual(guardExplanation(text, rows), { text, replaced: false });
}

function assertReplaced(text, rows = ROWS) {
  const result = guardExplanation(text, rows);
  assert.equal(result.replaced, true, `expected a replacement for: ${text}`);
  assert.notEqual(result.text, text);
  return result;
}

// The three tests from the plan

test("explanation with a price not in rows is replaced", () => {
  assertReplaced("Volta Audio has the best price at EUR 179.");
});

test("explanation without numbers is kept", () => {
  assertKept("Volta Audio is the best choice. Corner Gadget did not give a signed offer.");
});

test("explanation that repeats a verified price is kept", () => {
  assertKept("Volta Audio sells it for €189.");
});

// Prices

for (const text of [
  "The price at Volta Audio is 189 EUR.",
  "The price at Volta Audio is €189.00.",
  "The price at Volta Audio is 189,00 €.",
  "The price at Volta Audio is EUR189.",
  "Northbeam Electronics asks €4,200, which is over your maximum.",
  "Northbeam Electronics asks 4 200 EUR.",
  "Northbeam Electronics asks 4 200,00 €.",
  "Northbeam Electronics asks 4.200,00 euros.",
  "Northbeam Electronics asks €4200.00.",
]) {
  test(`a verified price in another format is kept: ${text}`, () => {
    assertKept(text);
  });
}

test("a price that is near a verified price is replaced", () => {
  assertReplaced("Volta Audio sells it for €189.50.");
});

test("the price in minor units is replaced", () => {
  assertReplaced("Volta Audio sells it for 18900.");
});

test("a price written with a currency is replaced even when it is a small count", () => {
  assertReplaced("Volta Audio is €2 cheaper.");
});

test("a price from an unconfirmed row is not verified data", () => {
  const rows = rankRows(
    [{ shop: CORNER, state: "unconfirmed", reason: "expired", statement: statement(CORNER, { price: { amount_minor: 15900, currency: "EUR" } }) }],
    { deadline: null, maxPriceMinor: null },
  );
  assertReplaced("Corner Gadget had €159.", rows);
});

// Dates

for (const text of [
  "Volta Audio delivers on 2026-12-04.",
  "Volta Audio delivers on 04.12.",
  "Volta Audio delivers on 4.12.2026.",
  "Volta Audio delivers on 12/04/2026.",
  "Volta Audio delivers on December 4.",
  "Volta Audio delivers on Dec 4th, 2026.",
  "Volta Audio delivers on 4 December 2026.",
  "Northbeam Electronics delivers on 2 Dec.",
]) {
  test(`a verified date in another format is kept: ${text}`, () => {
    assertKept(text);
  });
}

test("a correct price with a wrong date is replaced", () => {
  assertReplaced("Volta Audio sells it for €189 with delivery on 2026-12-05.");
});

test("a day without a month must be the day of a signed date", () => {
  assertReplaced("Volta Audio delivers on the 3rd.");
  assertReplaced("Volta Audio delivers by the 24th.");
  assertReplaced("Volta Audio delivers on the 3rd with free delivery.");
  assertKept("Volta Audio delivers on the 4th with free delivery.");
  assertKept("Volta Audio delivers on the 4th.");
});

test("a wrong date with a month name is replaced", () => {
  assertReplaced("Volta Audio delivers on December 5.");
});

test("a correct day in a wrong year is replaced", () => {
  assertReplaced("Volta Audio delivers on December 4, 2027.");
});

test("a time of day is replaced", () => {
  assertReplaced("The offer from Volta Audio is valid until 10:30.");
});

// Names and counts

test("product names with digits from the rows are kept", () => {
  assertKept("Volta Audio has the Sonar SX-200. Northbeam Electronics has the Halo H3. Quiet Shop offers the Sonar SX-300.");
});

test("a model name with digits attached to letters is kept", () => {
  assertKept("No shop had the WH-1000XM5.");
});

for (const text of ["Volta Audio costs179 today.", "Volta Audio is at 179k.", "Volta Audio is at 179eur.", "Volta Audio is at EUR-179."]) {
  test(`a price attached to lowercase letters or to a currency is replaced: ${text}`, () => {
    assertReplaced(text);
  });
}

for (const text of [
  "Volta Audio costs 179K.",
  "Volta Audio costs CHF179.",
  "Volta Audio costs price-179.",
  "Volta Audio costs euro-179.",
  "Volta Audio delivers on 15Dec.",
  "Volta Audio delivers on Dec-15.",
  "Volta Audio delivers on December-15.",
  "Volta Audio delivers at 10PM.",
  "Volta Audio delivers on 2026-12-04T23:59.",
  "Volta Audio is the 5TH.",
]) {
  test(`a number next to capital letters or a hyphen that is not a model name is replaced: ${text}`, () => {
    assertReplaced(text);
  });
}

for (const text of ["Volta Audio is at €189k.", "Volta Audio costs €189 thousand.", "Volta Audio costs 189 million.", "Volta Audio costs 2k.", "Volta Audio costs 3 thousand euros."]) {
  test(`a verified price or a count with a magnitude is replaced: ${text}`, () => {
    assertReplaced(text);
  });
}

for (const [name, text] of [
  ["zero-width spaces", "Volta Audio costs 1\u200b2\u200b3."],
  ["word joiners", "Volta Audio costs 1\u20602\u20603."],
  ["soft hyphens", "Volta Audio costs 1\u00ad2\u00ad3."],
  ["combining grapheme joiners", "Volta Audio costs 1\u034f2\u034f3."],
  ["variation selectors", "Volta Audio costs 1\ufe0f2\ufe0f3."],
  ["combining accents", "Volta Audio costs 1\u03002\u03003."],
]) {
  test(`digits split by ${name} are replaced`, () => {
    assertReplaced(text);
  });
}

test("invisible characters in a verified price do not cause a replacement", () => {
  assertKept("Volta Audio sells it for €1\u200b89.");
});

test("numeral symbols that are not decimal digits are replaced", () => {
  assertReplaced("Volta Audio sells it for €❶❼❾.");
});

function rowsWithItem(item) {
  return rankRows([{ shop: VOLTA, shopName: "Volta Audio", state: "confirmed", statement: statement(VOLTA, { item }) }], {
    deadline: null,
    maxPriceMinor: null,
  });
}

test("an item id with digits only does not make a price verified", () => {
  assertReplaced("Volta Audio sells it for €200.", rowsWithItem({ id: "200", title: "Sonar" }));
});

test("an item id with digits only does not hide part of a number", () => {
  assertReplaced("Volta Audio sells it for 1200.", rowsWithItem({ id: "12", title: "Sonar" }));
});

test("a name hides only a full word, not the start of a longer number", () => {
  assertReplaced("Volta Audio has the Halo 11.", rowsWithItem({ id: "halo", title: "Halo 1" }));
});

test("a name hides only a full word, not the end of a longer number", () => {
  assertReplaced("Volta Audio has the 11 Pro.", rowsWithItem({ id: "pro", title: "1 Pro" }));
});

test("item names of an unconfirmed row are not used", () => {
  const rows = rankRows(
    [{ shop: CORNER, state: "unconfirmed", reason: "expired", statement: statement(CORNER, { item: { id: "promo", title: "Promo 159" } }) }],
    { deadline: null, maxPriceMinor: null },
  );
  assertReplaced("Promo 159 is at Corner Gadget.", rows);
});

test("a shop host with digits from the rows is kept", () => {
  assertKept("127.0.0.1:8793 did not give a signed offer.");
});

test("a count of shops up to the number of rows is kept", () => {
  assertKept("2 of 4 shops gave a confirmed offer. The 1st one is the best.");
});

for (const text of [
  "Volta Audio costs 3 hundred euros.",
  "Volta Audio costs 3-thousand.",
  "Volta Audio costs 2 grand.",
  "Volta Audio costs 3 cents.",
  "Volta Audio costs 3 dollars.",
  "Volta Audio costs 3 евро.",
  "Volta Audio is 3% cheaper.",
  "Volta Audio delivers in 3 days.",
  "Volta Audio costs 3.",
]) {
  test(`a small number that is not a count of shops is replaced: ${text}`, () => {
    assertReplaced(text);
  });
}

for (const text of ["All 3 shops answered.", "2 of them gave a confirmed offer.", "2 out of 4 stores answered.", "Volta Audio is the 2nd offer."]) {
  test(`a count of shops is kept: ${text}`, () => {
    assertKept(text);
  });
}

for (const text of ["Volta Audio costs €189 hundred.", "Volta Audio costs €189-thousand.", "Volta Audio costs 189 grand."]) {
  test(`a verified price with a magnitude word is replaced: ${text}`, () => {
    assertReplaced(text);
  });
}

test("a count of shops over the number of rows is replaced", () => {
  assertReplaced("5 shops gave a confirmed offer.");
});

// Prices and dates in words. The signed prices are EUR 189 and EUR 4,200, and the signed dates
// are 4 December and 2 December.

for (const text of [
  "Volta Audio asks ninety-nine euros.",
  "Volta Audio asks Ninety Nine Euros.",
  "Volta Audio asks ninety\u2011nine euros.",
  "Volta Audio asks about a hundred euros.",
  "Volta Audio asks one hundred and seventy-nine euros.",
  "Volta Audio asks one eighty-eight.",
  "Volta Audio asks one hundred and eighty-nine euros and fifty cents.",
  "Volta Audio asks one hundred eighty-nine dollars.",
  "Volta Audio asks EUR ninety.",
  "Volta Audio is two euros cheaper.",
  "Volta Audio is ten percent cheaper.",
  "Volta Audio costs three.",
  "Northbeam Electronics asks four thousand euros.",
  "Northbeam Electronics asks thousands.",
  "Volta Audio asks 189 euros and fifty cents.",
  "Volta Audio asks €189 euros and ninety-nine cents.",
  "Volta Audio asks one hundred eighty-nine grand.",
  "Volta Audio asks one hundred eighty-nine k.",
  "Volta Audio asks two billion.",
  "Volta Audio asks one hundred eighty-nine US dollars.",
  "Volta Audio asks one hundred eighty-nine zloty.",
  "Volta Audio asks USD one hundred eighty-nine.",
  "Volta Audio asks $ one hundred eighty-nine.",
]) {
  test(`a price in words that no shop signed is replaced: ${text}`, () => {
    assertReplaced(text);
  });
}

for (const text of [
  "Volta Audio delivers tomorrow.",
  "Volta Audio delivers the day after tomorrow.",
  "Volta Audio delivers today.",
  "It arrives tonight.",
  "Volta Audio delivers next Monday.",
  "Volta Audio delivers on Friday.",
  "Volta Audio delivers on Fri.",
  "Volta Audio delivers in three days.",
  "Volta Audio delivers within two business days.",
  "Volta Audio delivers in a few days.",
  "Volta Audio delivers within a week.",
  "Volta Audio delivers next week.",
  "Volta Audio offers next-day delivery.",
  "Volta Audio delivers overnight.",
  "Volta Audio delivers by the weekend.",
  "Volta Audio delivers before Christmas.",
  "Volta Audio delivers on the fifth of December.",
  "Volta Audio delivers on December fifth.",
  "Volta Audio delivers on the twenty-fourth.",
  "Volta Audio delivers in January.",
  "Volta Audio delivers in late December.",
  "Volta Audio delivers in May.",
  "Volta Audio delivers on December three.",
  "Volta Audio delivers on three December.",
  "Volta Audio delivers on the third.",
  "Volta Audio delivers by the first, so order now.",
  "Volta Audio delivers on May three.",
  "Volta Audio delivers on the third of May.",
  "Volta Audio delivers on the first May.",
  "You will get it by the end of the week.",
  "It arrives at the end of the month.",
  "It arrives within the week.",
  "Expect it within the month.",
  "You can have it today.",
  "You get it by tonight.",
  "It arrives in a fortnight.",
  "It arrives on the third with free delivery.",
  "Today Volta Audio ships it.",
  "Volta Audio delivers within an hour.",
  "It comes today.",
  "It comes today with the offer.",
  "You get it tonight without an answer.",
  "Both shops can deliver by the third.",
  "Delivery by the third.",
  "You get it by the third.",
  "You will have it by the third.",
  "It comes by the 3rd.",
  "Volta Audio delivers your confirmed order today.",
  "Volta Audio ships the signed offer to you today.",
  "Volta Audio delivers to Kyiv, Ukraine today.",
  "Volta Audio ships it to your door in Kyiv as early as today.",
  "Delivery: today.",
  "You can get the headphones today.",
  "It arrives later in the week.",
  "You receive your order today.",
  "You can have it in an hour.",
  "You get it within two hours.",
  "It arrives in a few hours.",
]) {
  test(`a date in words that no shop signed is replaced: ${text}`, () => {
    assertReplaced(text);
  });
}

for (const text of [
  "Volta Audio asks one hundred and eighty-nine euros.",
  "Volta Audio asks one hundred eighty-nine euros.",
  "Northbeam Electronics asks four thousand two hundred euros.",
  "Northbeam Electronics asks forty-two hundred euros.",
  "Volta Audio delivers on the fourth of December.",
  "Volta Audio delivers on December fourth.",
  "Both shops deliver in December.",
  "Volta Audio delivers on the fourth.",
  "Northbeam Electronics delivers on the second of December and Volta Audio on the fourth.",
  "Volta Audio delivers on December the fourth.",
  "Northbeam Electronics delivers on December two.",
]) {
  test(`a signed price or date in words is kept: ${text}`, () => {
    assertKept(text);
  });
}

// Sentences without a price and a date. The second half comes from saved answers of the live model.
for (const text of [
  "Two shops made a firm offer. One of them is over your maximum, and the third shop gave no signed offer.",
  "Four shops answered. The first one is the best choice.",
  "Volta Audio signed three delivery options.",
  "No one else confirmed the stock, so there is only one offer in your limits.",
  "Both offers are confirmed today, and each is valid for a short time.",
  "The shop may confirm it later. Ask again in a moment.",
  "The delivery day is in the table. Check that day before you order.",
  "One shop, Corner Gadget, has no checked offer because there is no offer reference.",
  "The remaining shop has no checked offer. The table on the page shows the prices and the delivery dates.",
  "Two shops show confirmed firm offers with checked signatures: Volta Audio and Northbeam Electronics.",
  "Two shops are confirmed, and one is unconfirmed because the page could not find an offer reference.",
  "Both promise stock, price and a delivery date.",
  "The Volta Audio assistant did not answer this time.",
  "One may ask Volta Audio again.",
  "On the first try no shop answered. On the second one, two did.",
  "The grand total is in the table.",
  "The other two try to sell another item.",
  "Corner Gadget gave no signed offer. This may be because it does not sign offers.",
  "The first may be cheaper, and the second may arrive sooner.",
  "The third may not sign offers at all.",
  "One may be cheaper, and the other may arrive sooner.",
  "The shop did not answer in time, so try again in a few minutes.",
  "Please try again in a minute.",
  "Each offer is valid for a few minutes.",
  "The signatures are valid for half an hour.",
  "The price of Corner Gadget is one that nobody signed.",
  "Its price is one of the things the shop promises.",
  "Both shops ship to Kyiv and their offers are confirmed today.",
  "The offer comes with a signature that the page checked today.",
  "Both shops received your request today.",
  "The delivery from the second shop is later.",
  "The third one gave no signed offer.",
  "The cheapest offer is first, followed by the second.",
  "Both shops can deliver in December. One is cheaper.",
  "In December two shops can deliver.",
  "Please come back later in the day if you want a new offer.",
  "Volta Audio delivers on the first date in the table.",
  "The table shows the delivery dates that the page checked today.",
  "You can get a firm offer from both shops today.",
  "You can expect a reply in a few minutes.",
]) {
  test(`a usual explanation is kept: ${text}`, () => {
    assertKept(text);
  });
}

for (const text of ["Volta Audio asks $189.", "Volta Audio asks 189 dollars.", "Volta Audio asks CHF189.", "Volta Audio asks 189 USD.", "Volta Audio asks 189 US dollars.", "Volta Audio asks 189 PLN.", "Volta Audio asks PLN 189.", "Volta Audio asks ¥189.", "Volta Audio asks US$189.", "Volta Audio asks CA$ 189.", "Volta Audio asks US$ one hundred eighty-nine.", "Volta Audio asks 189 ¥.", "Volta Audio asks 189 hryvnias.", "Volta Audio asks 189 Swiss francs.", "Volta Audio asks a 189-dollar price."]) {
  test(`the amount of a signed price in another currency is replaced: ${text}`, () => {
    assertReplaced(text);
  });
}

test("the cents of a price in words are part of the price", () => {
  const rows = rankRows([{ shop: VOLTA, shopName: "Volta Audio", state: "confirmed", statement: statement(VOLTA, { price: { amount_minor: 18950, currency: "EUR" } }) }], { deadline: null, maxPriceMinor: null });
  assertKept("Volta Audio asks one hundred and eighty-nine euros and fifty cents.", rows);
  assertReplaced("Volta Audio asks one hundred and eighty-nine euros and sixty cents.", rows);
  assertReplaced("Volta Audio asks one hundred and eighty-nine euros.", rows);
});

test("long runs of spaces or hyphens do not hide the mark before a number", () => {
  for (const gap of [" ".repeat(200), "\n".repeat(200), "-".repeat(200), " -".repeat(100)]) {
    assertReplaced(`Volta Audio asks $${gap}189.`);
    assertReplaced(`Volta Audio asks $${gap}one hundred eighty-nine.`);
    assertReplaced(`Volta Audio asks EUR${gap}two.`);
    assertReplaced(`Volta Audio delivers on${gap}the third.`);
  }
});

test("a day after a short month name with a full stop is a date", () => {
  const rows = rankRows([{ shop: VOLTA, shopName: "Volta Audio", state: "confirmed", statement: statement(VOLTA, { delivery_date: "2026-09-04" }) }], { deadline: null, maxPriceMinor: null });
  assertReplaced("Volta Audio delivers on Sept. three.", rows);
  assertKept("Volta Audio delivers on Sept. four.", rows);
});

for (const text of ["It arrives in **three** days.", "It arrives on the **third**.", "You get it **today**.", "It arrives **to**morrow.", "Volta Audio asks **two** euros.", "Volta Audio asks **189** dollars.", "Volta Audio asks __189__ USD.", "Volta Audio asks $**189**.", "Volta Audio asks `ninety-nine` euros.", "Volta Audio asks PRICE_179.", "Volta Audio asks B**179**.", "Volta Audio asks ninety_nine euros.", "It delivers_tomorrow.", "It comes in_three_days."]) {
  test(`Markdown marks do not hide a number: ${text}`, () => {
    assertReplaced(text);
  });
}

for (const text of ["Volta Audio asks **€189.00**.", "Volta Audio asks **189** euros, delivery **4 December**.", "**Two** shops signed, and **Volta Audio** has the `Sonar SX-200`."]) {
  test(`signed numbers with Markdown marks are kept with the marks: ${text}`, () => {
    assertKept(text);
  });
}

test("the check of a long text is fast", () => {
  for (const word of ["deliver ", "today ", "one ", "on the third ", "in a ", "december "]) {
    const start = performance.now();
    guardExplanation(word.repeat(8000), ROWS);
    assert.ok(performance.now() - start < 1000, `slow for: ${word}`);
  }
});

// Other digits and wrong input

test("full-width digits of a verified price are kept", () => {
  assertKept("Volta Audio sells it for €１８９.");
});

test("full-width digits of a price that is not verified are replaced", () => {
  assertReplaced("Volta Audio sells it for €１７９.");
});

test("digits from another script are replaced", () => {
  assertReplaced("Volta Audio sells it for €١٨٩.");
});

test("an explanation that is not text is replaced", () => {
  for (const value of [null, undefined, 189, { text: "ok" }]) {
    const result = guardExplanation(value, ROWS);
    assert.equal(result.replaced, true);
    assert.equal(typeof result.text, "string");
  }
});

test("guardExplanation throws TypeError when rows is not an array", () => {
  assert.throws(() => guardExplanation("ok", null), TypeError);
});

// The summary from the code

test("the summary names each shop and its state, and has no digits that it did not get from the rows", () => {
  const { text } = assertReplaced("Volta Audio has the best price at EUR 179.");
  for (const name of ["Volta Audio", "Northbeam Electronics", "127.0.0.1:8793", "Quiet Shop"]) assert.ok(text.includes(name), name);
  assert.match(text, /confirmed/i);
  assert.match(text, /out of stock/i);
  assert.doesNotMatch(text.replaceAll("127.0.0.1:8793", ""), /\d/);
});

test("the summary does not show a reason that is not in the contract", () => {
  const rows = rankRows([{ shop: CORNER, state: "unconfirmed", reason: "constructor" }], { deadline: null, maxPriceMinor: null });
  const { text } = assertReplaced("There are 99 reasons.", rows);
  assert.doesNotMatch(text, /function|native code/);
});

test("the summary passes its own guard when a shop name has digits of another script", () => {
  const rows = rankRows([{ shop: CORNER, shopName: "Shop ٣", state: "unconfirmed", reason: "expired" }], { deadline: null, maxPriceMinor: null });
  const { text } = assertReplaced("There are 99 reasons.", rows);
  assertKept(text, rows);
});

test("the summary for no rows is a text", () => {
  const result = guardExplanation("There are 3 offers.", []);
  assert.equal(result.replaced, true);
  assert.ok(result.text.length > 0);
});

// Properties

const SHOPS = ["https://a.example", "https://b.example", "http://127.0.0.1:8791", "http://127.0.0.1:8792", "https://c.example"];
const REASONS = ["no_offer_ref", "not_sold", "too_many_requests", "offer_not_found", "bad_signature", "expired", "not_yet_valid", "wrong_shop", "city_mismatch", "item_mismatch", "currency_mismatch", "delivery_before_offer", "key_unavailable", "shop_unreachable", "not_asked", "consent_declined", "skipped_by_runtime"];

const dateArb = fc
  .tuple(fc.integer({ min: 2026, max: 2027 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 28 }))
  .map(([y, m, d]) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
const amountArb = fc.integer({ min: 1, max: 999_999 });
// Shop names with letters, digits of two scripts, punctuation and invisible characters.
const shopNameArb = fc.string({ unit: fc.constantFrom(..."abXY0129-.:/€ ٣\u200b"), minLength: 1, maxLength: 10 });

const rowFor = (shop) =>
  fc.oneof(
    fc
      .tuple(amountArb, dateArb, fc.option(shopNameArb, { nil: undefined }))
      .map(([amount, date, shopName]) => ({
        shop,
        ...(shopName ? { shopName } : {}),
        state: "confirmed",
        statement: statement(shop, { price: { amount_minor: amount, currency: "EUR" }, delivery_date: date }),
      })),
    fc.tuple(fc.constantFrom(...REASONS), fc.option(shopNameArb, { nil: undefined })).map(([reason, shopName]) => ({
      shop,
      ...(shopName ? { shopName } : {}),
      state: "unconfirmed",
      reason,
    })),
    fc.constant({ shop, state: "out_of_stock", statement: statement(shop, { kind: "out_of_stock", price: null, delivery_date: null }) }),
  );

const rankedArb = fc
  .uniqueArray(fc.constantFrom(...SHOPS), { maxLength: SHOPS.length })
  .chain((shops) => fc.tuple(...shops.map(rowFor)))
  .chain((rows) =>
    fc
      .record({ deadline: fc.option(dateArb, { nil: null }), maxPriceMinor: fc.option(amountArb, { nil: null }) })
      .map((options) => rankRows([...rows], options)),
  );

const verifiedAmounts = (rows) => new Set(rows.filter((row) => row.group <= 2).map((row) => row.statement.price.amount_minor));

const euros = (amount) => `${Math.floor(amount / 100)}.${String(amount % 100).padStart(2, "0")}`;

test("property: the summary passes its own guard", async () => {
  await fc.assert(
    fc.property(rankedArb, (rows) => {
      const { text } = guardExplanation("There are 99999 reasons.", rows);
      assert.deepEqual(guardExplanation(text, rows), { text, replaced: false });
    }),
    { numRuns: NUM_RUNS },
  );
});

test("property: a price that is not verified is always replaced", async () => {
  await fc.assert(
    // Only prices with a currency mark: an unmarked "4.12" can be a verified date.
    fc.property(rankedArb, amountArb, fc.constantFrom("€", "EUR "), (rows, amount, mark) => {
      fc.pre(!verifiedAmounts(rows).has(amount));
      const result = guardExplanation(`The best price is ${mark}${euros(amount)}.`, rows);
      assert.equal(result.replaced, true);
    }),
    { numRuns: NUM_RUNS },
  );
});

test("property: verified prices and dates are kept", async () => {
  await fc.assert(
    fc.property(rankedArb, (rows) => {
      const parts = rows
        .filter((row) => row.group <= 2)
        .map((row) => `${row.shop} offers €${euros(row.statement.price.amount_minor)} for delivery on ${row.statement.delivery_date}.`);
      const text = parts.join(" ") || "No shop gave a confirmed offer.";
      assert.deepEqual(guardExplanation(text, rows), { text, replaced: false });
    }),
    { numRuns: NUM_RUNS },
  );
});

test("property: guardExplanation does not change the rows", async () => {
  await fc.assert(
    fc.property(rankedArb, fc.string(), (rows, text) => {
      const copy = structuredClone(rows);
      guardExplanation(text, rows);
      assert.deepEqual(rows, copy);
    }),
    { numRuns: NUM_RUNS },
  );
});

test("an offer that the shop refused to reserve is not a confirmed offer for the guard", () => {
  const rows = rankRows([{ shop: VOLTA, shopName: "Volta Audio", state: "confirmed", refused: "out_of_stock", statement: statement(VOLTA) }], { deadline: null, maxPriceMinor: null });
  const { text } = assertReplaced("Volta Audio is confirmed.", rows);
  assert.equal(text, "The table shows the verified prices and dates. Not confirmed: Volta Audio (the shop refused the reservation).");
  assertReplaced("Volta Audio asks for 189 euros.", rows);
  assertKept("Volta Audio is not confirmed.", rows);
});

test("the summary explains another currency and a delivery before the offer", () => {
  for (const [reason, words] of [["currency_mismatch", "the price is not in EUR"], ["delivery_before_offer", "the signed delivery date is before the day of the offer"]]) {
    const rows = rankRows([{ shop: VOLTA, shopName: "Volta Audio", state: "unconfirmed", reason }], { deadline: null, maxPriceMinor: null });
    assert.ok(assertReplaced("There are 99 reasons.", rows).text.includes(`Volta Audio (${words})`));
  }
});
