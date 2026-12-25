import assert from "node:assert/strict";
import { test } from "node:test";
import * as fc from "fast-check";
import { mergeOptionRows, offerFault, optionLabel, pickOption, rankRows, refusalKey, setMembers, usableLimits, withRefusals } from "../../shared/compare.js";

// Set FC_NUM_RUNS to run the properties more times, for example FC_NUM_RUNS=20000.
const NUM_RUNS = Number(process.env.FC_NUM_RUNS ?? 300);

const SHOP_A = "https://a-shop.pages.dev";
const SHOP_B = "https://b-shop.pages.dev";
const SHOP_C = "https://c-shop.pages.dev";
const SHOP_D = "https://d-shop.pages.dev";

const NO_LIMITS = { deadline: null, maxPriceMinor: null };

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

function confirmed(shop, amountMinor, deliveryDate) {
  return {
    shop,
    state: "confirmed",
    statement: statement(shop, { price: { amount_minor: amountMinor, currency: "EUR" }, delivery_date: deliveryDate }),
  };
}

function unconfirmed(shop, reason = "no_offer_ref") {
  return { shop, state: "unconfirmed", reason };
}

function outOfStock(shop) {
  return {
    shop,
    state: "out_of_stock",
    statement: statement(shop, { kind: "out_of_stock", price: null, delivery_date: null }),
  };
}

// A short form of the result: [shop, group, filterReason].
function summary(ranked) {
  return ranked.map((row) => [row.shop, row.group, row.filterReason ?? null]);
}

// Examples

test("design example: A confirmed in limits, C confirmed after the deadline, B unconfirmed", () => {
  const rows = [
    confirmed(SHOP_A, 420000, "2026-12-02"),
    unconfirmed(SHOP_B),
    confirmed(SHOP_C, 410000, "2026-12-05"),
  ];
  const ranked = rankRows(rows, { deadline: "2026-12-04", maxPriceMinor: null });
  assert.deepEqual(summary(ranked), [
    [SHOP_A, 1, null],
    [SHOP_C, 2, "after_deadline"],
    [SHOP_B, 3, null],
  ]);
});

test("equal price: earlier delivery first", () => {
  const rows = [confirmed(SHOP_A, 18900, "2026-12-05"), confirmed(SHOP_B, 18900, "2026-12-03")];
  assert.deepEqual(summary(rankRows(rows, NO_LIMITS)), [
    [SHOP_B, 1, null],
    [SHOP_A, 1, null],
  ]);
});

test("equal price and date: shop origin alphabetical", () => {
  const rows = [confirmed(SHOP_C, 18900, "2026-12-04"), confirmed(SHOP_A, 18900, "2026-12-04")];
  assert.deepEqual(summary(rankRows(rows, NO_LIMITS)), [
    [SHOP_A, 1, null],
    [SHOP_C, 1, null],
  ]);
});

test("lower price comes first even with a later delivery date", () => {
  const rows = [confirmed(SHOP_A, 19900, "2026-12-02"), confirmed(SHOP_B, 18900, "2026-12-04")];
  assert.deepEqual(summary(rankRows(rows, NO_LIMITS)), [
    [SHOP_B, 1, null],
    [SHOP_A, 1, null],
  ]);
});

test("shop origins compare by code unit, not by locale", () => {
  // Locale order puts "b" before "Z". Code unit order puts "Z" (0x5A) before "b" (0x62).
  const upper = "https://Z-shop.example";
  const lower = "https://b-shop.example";
  const rows = [confirmed(lower, 18900, "2026-12-04"), confirmed(upper, 18900, "2026-12-04")];
  assert.deepEqual(
    rankRows(rows, NO_LIMITS).map((row) => row.shop),
    [upper, lower],
  );
});

test("over max price goes to group 2 with over_max_price", () => {
  const rows = [confirmed(SHOP_A, 20000, "2026-12-02"), confirmed(SHOP_B, 19000, "2026-12-02")];
  assert.deepEqual(summary(rankRows(rows, { deadline: null, maxPriceMinor: 19500 })), [
    [SHOP_B, 1, null],
    [SHOP_A, 2, "over_max_price"],
  ]);
});

test("null constraints filter nothing", () => {
  const rows = [confirmed(SHOP_A, 99999999, "2099-12-31"), confirmed(SHOP_B, 1, "2000-01-01")];
  const ranked = rankRows(rows, NO_LIMITS);
  assert.deepEqual(
    ranked.map((row) => row.group),
    [1, 1],
  );
  assert.ok(ranked.every((row) => !("filterReason" in row)));
});

test("missing options filter nothing", () => {
  const ranked = rankRows([confirmed(SHOP_A, 99999999, "2099-12-31")]);
  assert.deepEqual(summary(ranked), [[SHOP_A, 1, null]]);
});

test("delivery on the deadline day stays in group 1", () => {
  const ranked = rankRows([confirmed(SHOP_A, 18900, "2026-12-04")], { deadline: "2026-12-04", maxPriceMinor: null });
  assert.deepEqual(summary(ranked), [[SHOP_A, 1, null]]);
});

test("price equal to the max price stays in group 1", () => {
  const ranked = rankRows([confirmed(SHOP_A, 18900, "2026-12-04")], { deadline: null, maxPriceMinor: 18900 });
  assert.deepEqual(summary(ranked), [[SHOP_A, 1, null]]);
});

test("a row after the deadline and over the max price gets after_deadline", () => {
  const ranked = rankRows([confirmed(SHOP_A, 20000, "2026-12-05")], { deadline: "2026-12-04", maxPriceMinor: 19000 });
  assert.deepEqual(summary(ranked), [[SHOP_A, 2, "after_deadline"]]);
});

test("group 2 is ordered by price, then date, then shop", () => {
  const rows = [
    confirmed(SHOP_C, 30000, "2026-12-06"),
    confirmed(SHOP_B, 30000, "2026-12-05"),
    confirmed(SHOP_A, 31000, "2026-12-05"),
  ];
  assert.deepEqual(summary(rankRows(rows, { deadline: "2026-12-04", maxPriceMinor: null })), [
    [SHOP_B, 2, "after_deadline"],
    [SHOP_C, 2, "after_deadline"],
    [SHOP_A, 2, "after_deadline"],
  ]);
});

test("unconfirmed rows come before out_of_stock rows, each group by shop", () => {
  const rows = [outOfStock(SHOP_A), unconfirmed(SHOP_C, "expired"), outOfStock(SHOP_B), unconfirmed(SHOP_D, "bad_signature")];
  assert.deepEqual(summary(rankRows(rows, NO_LIMITS)), [
    [SHOP_C, 3, null],
    [SHOP_D, 3, null],
    [SHOP_A, 4, null],
    [SHOP_B, 4, null],
  ]);
});

test("an unconfirmed row is never sorted by a price it carries", () => {
  const rows = [
    { ...unconfirmed(SHOP_B, "expired"), statement: statement(SHOP_B, { price: { amount_minor: 1, currency: "EUR" } }) },
    unconfirmed(SHOP_A, "expired"),
  ];
  assert.deepEqual(summary(rankRows(rows, NO_LIMITS)), [
    [SHOP_A, 3, null],
    [SHOP_B, 3, null],
  ]);
});

test("unconfirmed and out_of_stock rows are not filtered", () => {
  const ranked = rankRows([unconfirmed(SHOP_A), outOfStock(SHOP_B)], { deadline: "2026-12-01", maxPriceMinor: 1 });
  assert.ok(ranked.every((row) => !("filterReason" in row)));
});

test("rows keep their reason and other fields", () => {
  const row = { ...unconfirmed(SHOP_A, "consent_declined"), shopName: "A Shop" };
  const [ranked] = rankRows([row], NO_LIMITS);
  assert.equal(ranked.reason, "consent_declined");
  assert.equal(ranked.shopName, "A Shop");
  assert.equal(ranked.state, "unconfirmed");
});

// Fail closed: a row that is not a usable confirmed offer never reaches group 1 or 2.

test("a confirmed row without a statement becomes unconfirmed with bad_signature", () => {
  const ranked = rankRows([{ shop: SHOP_A, state: "confirmed" }], NO_LIMITS);
  assert.deepEqual(summary(ranked), [[SHOP_A, 3, null]]);
  assert.equal(ranked[0].state, "unconfirmed");
  assert.equal(ranked[0].reason, "bad_signature");
  assert.ok(!("statement" in ranked[0]));
});

for (const [name, changes] of [
  ["a price of null", { price: null }],
  ["a fractional price", { price: { amount_minor: 189.5, currency: "EUR" } }],
  ["a price of zero", { price: { amount_minor: 0, currency: "EUR" } }],
  ["a price as text", { price: { amount_minor: "18900", currency: "EUR" } }],
  ["a delivery date of null", { delivery_date: null }],
  ["a delivery date in another format", { delivery_date: "04.12.2026" }],
  ["a delivery date that does not exist", { delivery_date: "2026-02-30" }],
]) {
  test(`a confirmed row with ${name} becomes unconfirmed with bad_signature`, () => {
    const row = { shop: SHOP_A, state: "confirmed", statement: statement(SHOP_A, changes) };
    const [ranked] = rankRows([row], NO_LIMITS);
    assert.equal(ranked.group, 3);
    assert.equal(ranked.state, "unconfirmed");
    assert.equal(ranked.reason, "bad_signature");
  });
}

test("a row with an unknown state becomes unconfirmed with bad_signature", () => {
  const [ranked] = rankRows([{ shop: SHOP_A, state: "CONFIRMED", statement: statement(SHOP_A) }], NO_LIMITS);
  assert.equal(ranked.group, 3);
  assert.equal(ranked.state, "unconfirmed");
  assert.equal(ranked.reason, "bad_signature");
});

test("an unconfirmed row without a reason gets the reason bad_signature", () => {
  const [ranked] = rankRows([{ shop: SHOP_A, state: "unconfirmed" }], NO_LIMITS);
  assert.equal(ranked.group, 3);
  assert.equal(ranked.reason, "bad_signature");
});

test("a confirmed row in a currency other than EUR becomes unconfirmed with bad_signature", () => {
  const row = { shop: SHOP_A, state: "confirmed", statement: statement(SHOP_A, { price: { amount_minor: 100, currency: "JPY" } }) };
  const ranked = rankRows([row, confirmed(SHOP_B, 150, "2026-12-04")], { deadline: null, maxPriceMinor: 120 });
  assert.deepEqual(summary(ranked), [
    [SHOP_B, 2, "over_max_price"],
    [SHOP_A, 3, null],
  ]);
  assert.equal(ranked[1].reason, "bad_signature");
});

test("ranking ranked rows again with other limits sets group and filterReason again", () => {
  const first = rankRows([confirmed(SHOP_A, 18900, "2026-12-05"), outOfStock(SHOP_B)], { deadline: "2026-12-04", maxPriceMinor: null });
  const strayed = first.map((row) => (row.state === "out_of_stock" ? { ...row, filterReason: "after_deadline" } : row));
  const again = rankRows(strayed, NO_LIMITS);
  assert.deepEqual(summary(again), [
    [SHOP_A, 1, null],
    [SHOP_B, 4, null],
  ]);
  assert.ok(again.every((row) => !("filterReason" in row)));
});

test("rankRows does not change its input", () => {
  const rows = [confirmed(SHOP_B, 20000, "2026-12-05"), unconfirmed(SHOP_A), { shop: SHOP_C, state: "confirmed" }];
  const copy = structuredClone(rows);
  rankRows(rows, { deadline: "2026-12-04", maxPriceMinor: 19000 });
  assert.deepEqual(rows, copy);
});

// Wrong arguments are a fault of the calling code.

for (const [name, options] of [
  ["a deadline in another format", { deadline: "04.12.2026", maxPriceMinor: null }],
  ["a deadline that does not exist", { deadline: "2026-02-30", maxPriceMinor: null }],
  ["a deadline as a Date", { deadline: new Date("2026-12-04"), maxPriceMinor: null }],
  ["a negative max price", { deadline: null, maxPriceMinor: -1 }],
  ["a fractional max price", { deadline: null, maxPriceMinor: 1.5 }],
  ["a max price as text", { deadline: null, maxPriceMinor: "18900" }],
  ["a max price that is not a number", { deadline: null, maxPriceMinor: Number.NaN }],
]) {
  test(`rankRows throws TypeError for ${name}`, () => {
    assert.throws(() => rankRows([], options), TypeError);
  });
}

test("rankRows throws TypeError when rows is not an array", () => {
  assert.throws(() => rankRows(null, NO_LIMITS), TypeError);
});

for (const [name, row] of [
  ["a row that is null", null],
  ["a row without a shop origin", { state: "unconfirmed", reason: "no_offer_ref" }],
  ["a row with a shop origin that is not text", { shop: 1, state: "unconfirmed", reason: "no_offer_ref" }],
]) {
  test(`rankRows throws TypeError for ${name}`, () => {
    assert.throws(() => rankRows([row], NO_LIMITS), TypeError);
  });
}

test("rankRows throws TypeError for two rows with the same shop origin", () => {
  assert.throws(() => rankRows([unconfirmed(SHOP_A, "expired"), unconfirmed(SHOP_A, "no_offer_ref")], NO_LIMITS), TypeError);
});

test("rankRows throws TypeError for a sparse array", () => {
  // eslint-disable-next-line no-sparse-arrays
  assert.throws(() => rankRows([, unconfirmed(SHOP_A)], NO_LIMITS), TypeError);
});

// Properties

const SHOPS = ["https://a.example", "https://b.example", "https://c.example", "https://d.example", "https://e.example", "https://Z.example", "http://127.0.0.1:8791", "http://127.0.0.1:8792"];
const REASONS = ["no_offer_ref", "not_sold", "too_many_requests", "offer_not_found", "bad_signature", "expired", "not_yet_valid", "wrong_shop", "city_mismatch", "item_mismatch", "currency_mismatch", "delivery_before_offer", "key_unavailable", "shop_unreachable", "not_asked", "consent_declined", "skipped_by_runtime"];

// Dates from a short range, so equal dates and dates near the deadline are frequent.
const dateArb = fc.integer({ min: 1, max: 9 }).map((day) => `2026-12-0${day}`);
// Prices from a short range, so equal prices and prices near the max are frequent.
const priceArb = fc.integer({ min: 1, max: 6 }).map((n) => n * 5000);

const rowFor = (shop) =>
  fc.oneof(
    fc.tuple(priceArb, dateArb).map(([price, date]) => confirmed(shop, price, date)),
    fc.constantFrom(...REASONS).map((reason) => unconfirmed(shop, reason)),
    fc.constant(outOfStock(shop)),
  );

const rowsArb = fc
  .uniqueArray(fc.constantFrom(...SHOPS), { maxLength: SHOPS.length })
  .chain((shops) => fc.tuple(...shops.map(rowFor)))
  .map((rows) => [...rows]);

const optionsArb = fc.record({
  deadline: fc.option(dateArb, { nil: null }),
  maxPriceMinor: fc.option(priceArb, { nil: null }),
});

const inLimits = (row, { deadline, maxPriceMinor }) =>
  (deadline === null || row.statement.delivery_date <= deadline) &&
  (maxPriceMinor === null || row.statement.price.amount_minor <= maxPriceMinor);

test("property: the result does not depend on the order of the input", async () => {
  await fc.assert(
    fc.property(
      rowsArb.chain((rows) => fc.tuple(fc.constant(rows), fc.shuffledSubarray(rows, { minLength: rows.length, maxLength: rows.length }))),
      optionsArb,
      ([rows, shuffled], options) => {
        assert.deepEqual(rankRows(shuffled, options), rankRows(rows, options));
      },
    ),
    { numRuns: NUM_RUNS },
  );
});

test("property: the output has the same rows as the input", async () => {
  await fc.assert(
    fc.property(rowsArb, optionsArb, (rows, options) => {
      const ranked = rankRows(rows, options);
      assert.equal(ranked.length, rows.length);
      assert.deepEqual(ranked.map((row) => row.shop).sort(), rows.map((row) => row.shop).sort());
    }),
    { numRuns: NUM_RUNS },
  );
});

test("property: a row after the deadline or over the max price is never in group 1", async () => {
  await fc.assert(
    fc.property(rowsArb, optionsArb, (rows, options) => {
      for (const row of rankRows(rows, options).filter((r) => r.group === 1)) {
        assert.equal(row.state, "confirmed");
        assert.ok(inLimits(row, options));
      }
    }),
    { numRuns: NUM_RUNS },
  );
});

test("property: a confirmed row is in group 1 when in limits, else in group 2 with the right reason", async () => {
  await fc.assert(
    fc.property(rowsArb, optionsArb, (rows, options) => {
      for (const row of rankRows(rows, options).filter((r) => r.state === "confirmed")) {
        if (inLimits(row, options)) {
          assert.equal(row.group, 1);
          assert.ok(!("filterReason" in row));
        } else {
          assert.equal(row.group, 2);
          const late = options.deadline !== null && row.statement.delivery_date > options.deadline;
          assert.equal(row.filterReason, late ? "after_deadline" : "over_max_price");
        }
      }
    }),
    { numRuns: NUM_RUNS },
  );
});

test("property: groups follow the state, and an unconfirmed row is never above a confirmed row", async () => {
  const groupOf = { unconfirmed: 3, out_of_stock: 4 };
  await fc.assert(
    fc.property(rowsArb, optionsArb, (rows, options) => {
      const ranked = rankRows(rows, options);
      for (const row of ranked) {
        if (row.state !== "confirmed") assert.equal(row.group, groupOf[row.state]);
      }
      for (let i = 1; i < ranked.length; i += 1) assert.ok(ranked[i - 1].group <= ranked[i].group);
    }),
    { numRuns: NUM_RUNS },
  );
});

test("property: rows in one group are ordered by price, date and shop", async () => {
  const key = (row) =>
    row.group <= 2 ? [row.statement.price.amount_minor, row.statement.delivery_date, row.shop] : [0, "", row.shop];
  const before = (a, b) => {
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] < b[i]) return true;
      if (a[i] > b[i]) return false;
    }
    return true;
  };
  await fc.assert(
    fc.property(rowsArb, optionsArb, (rows, options) => {
      const ranked = rankRows(rows, options);
      for (let i = 1; i < ranked.length; i += 1) {
        if (ranked[i - 1].group === ranked[i].group) assert.ok(before(key(ranked[i - 1]), key(ranked[i])));
      }
    }),
    { numRuns: NUM_RUNS },
  );
});

test("property: rankRows does not change its input", async () => {
  await fc.assert(
    fc.property(rowsArb, optionsArb, (rows, options) => {
      const copy = structuredClone(rows);
      rankRows(rows, options);
      assert.deepEqual(rows, copy);
    }),
    { numRuns: NUM_RUNS },
  );
});

// Option set rules for the delivery options round.

const SET_REF = "5HJ8KPQA";
const DAY = "2026-12-20";

function addDays(date, days) {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

// A verified option. The signature is not real: the option rules take verified options only.
function option(ref, terms, amountMinor, deliveryDate, changes = {}) {
  const statementChanges = changes.statement ?? {};
  return {
    shop: SHOP_A,
    state: "confirmed",
    ref,
    envelope: { statement: ref, signature: `sig-${ref}` },
    ...changes.row,
    statement: statement(SHOP_A, {
      ref,
      set: SET_REF,
      terms,
      city: "Warsaw",
      price: { amount_minor: amountMinor, currency: "EUR" },
      delivery_date: deliveryDate,
      ...statementChanges,
    }),
  };
}

// The set from the plan: express €157 at D+2, standard €145 at D+3, economy €135 at D+7.
function exampleSet() {
  return {
    standard: option(SET_REF, "standard", 14500, addDays(DAY, 3)),
    express: option("EXPR3SAA", "express", 15700, addDays(DAY, 2)),
    economy: option("ECON7SAA", "economy", 13500, addDays(DAY, 7)),
  };
}

test("setMembers drops a member of another set, item, city or shop, an unconfirmed member and a duplicate ref", () => {
  const { standard, express, economy } = exampleSet();
  const otherSet = option("OTHERSA1", "economy", 13000, addDays(DAY, 7), { statement: { set: "ZZZZZZZZ" } });
  const otherItem = option("OTHERIT1", "economy", 13000, addDays(DAY, 7), {
    statement: { item: { id: "sx-300", title: "Sonar SX-300" } },
  });
  const otherCity = option("OTHERCI1", "economy", 13000, addDays(DAY, 7), { statement: { city: "Kyiv" } });
  const otherShop = option("OTHERSH1", "economy", 13000, addDays(DAY, 7), { statement: { shop: SHOP_B } });
  const notConfirmed = { ...option("UNCONF01", "economy", 13000, addDays(DAY, 7)), state: "unconfirmed", reason: "bad_signature" };
  const notOffer = option("NOTOFFER", "economy", 13000, addDays(DAY, 7), { statement: { kind: "out_of_stock" } });
  const wrongRef = option("WRONGREF", "economy", 13000, addDays(DAY, 7), { statement: { ref: "OTHERREF" } });
  // The duplicate has other terms. Thus only the ref check drops it.
  const duplicate = option("EXPR3SAA", "economy", 9900, addDays(DAY, 1));

  const members = setMembers(standard, [
    otherSet,
    otherItem,
    otherCity,
    otherShop,
    notConfirmed,
    notOffer,
    wrongRef,
    express,
    duplicate,
    economy,
  ]);
  assert.deepEqual(
    members.map((member) => member.ref),
    ["EXPR3SAA", SET_REF, "ECON7SAA"],
  );
  assert.equal(members[0], express);
});

test("setMembers keeps at most one member for each terms and at most three", () => {
  const { standard, express, economy } = exampleSet();
  const secondExpress = option("EXPR2SAA", "express", 15000, addDays(DAY, 2));
  const secondEconomy = option("ECON2SAA", "economy", 12000, addDays(DAY, 8));
  const noTerms = option("NOTERMS1", undefined, 11000, addDays(DAY, 9));
  const members = setMembers(standard, [economy, secondEconomy, express, secondExpress, noTerms, standard]);
  assert.deepEqual(
    members.map((member) => member.ref),
    ["EXPR3SAA", SET_REF, "ECON7SAA"],
  );
});

test("setMembers keeps other fields of a member without a change", () => {
  const { standard, express } = exampleSet();
  const withBadge = { ...express, badge: { level: "test" } };
  const members = setMembers(standard, [withBadge]);
  assert.equal(members[0], withBadge);
  assert.deepEqual(members[0].badge, { level: "test" });
});

test("setMembers gives no member for an anchor that is not a confirmed offer", () => {
  const { express } = exampleSet();
  assert.deepEqual(setMembers({ shop: SHOP_A, state: "unconfirmed", reason: "no_offer_ref" }, [express]), []);
});

test("pickOption picks the cheapest option in the limits", () => {
  const { standard, express, economy } = exampleSet();
  const chosen = pickOption([express, standard, economy], { deadline: null, maxPriceMinor: 14000 });
  assert.equal(chosen, economy);
});

test("pickOption with a deadline picks the cheapest option on time", () => {
  const { standard, express, economy } = exampleSet();
  const limits = { deadline: addDays(DAY, 2), maxPriceMinor: null };
  assert.equal(pickOption([economy, standard, express], limits), express);
  // With both limits no option is in the limits. Express and economy each break one limit. Economy is cheaper.
  assert.equal(pickOption([economy, standard, express], { deadline: addDays(DAY, 2), maxPriceMinor: 14000 }), economy);
});

test("pickOption with no option in the limits picks the one with fewer broken limits", () => {
  const { standard, express, economy } = exampleSet();
  // Deadline D+3 and max 13000: all prices are too high. Express and standard break one limit.
  // Economy also breaks the deadline. Standard is cheaper than express.
  const chosen = pickOption([economy, standard, express], { deadline: addDays(DAY, 3), maxPriceMinor: 13000 });
  assert.equal(chosen, standard);
});

test("pickOption with no limits picks the cheapest option", () => {
  const { standard, express, economy } = exampleSet();
  assert.equal(pickOption([express, standard, economy], NO_LIMITS), economy);
});

test("pickOption breaks a tie by the earlier date, then by ref", () => {
  const early = option("BBBBBBBB", "express", 14000, addDays(DAY, 1));
  const late = option("AAAAAAAA", "standard", 14000, addDays(DAY, 4));
  const sameAsLate = option("CCCCCCCC", "economy", 14000, addDays(DAY, 4));
  assert.equal(pickOption([late, sameAsLate, early], NO_LIMITS), early);
  assert.equal(pickOption([sameAsLate, late], NO_LIMITS), late);
});

test("pickOption throws TypeError for an empty list, a bad option or bad limits", () => {
  const { standard } = exampleSet();
  assert.throws(() => pickOption([], NO_LIMITS), TypeError);
  assert.throws(() => pickOption("x", NO_LIMITS), TypeError);
  assert.throws(() => pickOption([{ shop: SHOP_A, state: "unconfirmed", reason: "x" }], NO_LIMITS), TypeError);
  assert.throws(() => pickOption([standard], { deadline: "2026-02-30", maxPriceMinor: null }), TypeError);
  assert.throws(() => pickOption([standard], { deadline: null, maxPriceMinor: -1 }), TypeError);
});

test("optionLabel gives cheapest, fastest and chosen", () => {
  const { standard, express, economy } = exampleSet();
  const all = [express, standard, economy];
  assert.equal(optionLabel(economy, all), "cheapest");
  assert.equal(optionLabel(express, all), "fastest");
  assert.equal(optionLabel(standard, all), "chosen");
  assert.equal(optionLabel(standard, [standard]), "cheapest");
});

// First round rows for the same item and city as the option sets.
function previousRow(shop, ref, statementChanges = {}) {
  const row = confirmed(shop, 14500, addDays(DAY, 3));
  return { ...row, statement: { ...row.statement, city: "Warsaw", ...statementChanges }, ref, envelope: { old: true } };
}

function previousRows() {
  return new Map([
    [SHOP_A, previousRow(SHOP_A, "OLDREFAA")],
    [SHOP_B, previousRow(SHOP_B, "OLDREFBB")],
  ]);
}

function roundRowWithOptions(shop, options) {
  const standard = options.find((item) => item.statement.terms === "standard") ?? options[0];
  return { shop, state: "confirmed", statement: standard.statement, ref: standard.ref, envelope: standard.envelope, options };
}

test("mergeOptionRows keeps a locked row", () => {
  const { standard, express, economy } = exampleSet();
  const previous = previousRows();
  const round = new Map([[SHOP_A, roundRowWithOptions(SHOP_A, [express, standard, economy])]]);
  const { rows, kept } = mergeOptionRows(previous, round, NO_LIMITS, new Set([SHOP_A]));
  assert.equal(rows.get(SHOP_A), previous.get(SHOP_A));
  assert.ok(!kept.includes(SHOP_A));
});

test("mergeOptionRows keeps the row when the round row is out_of_stock", () => {
  const previous = previousRows();
  const round = new Map([[SHOP_A, outOfStock(SHOP_A)]]);
  const { rows, kept } = mergeOptionRows(previous, round, NO_LIMITS, new Set());
  assert.equal(rows.get(SHOP_A), previous.get(SHOP_A));
  assert.equal(rows.get(SHOP_A).state, "confirmed");
  assert.ok(kept.includes(SHOP_A));
});

test("mergeOptionRows keeps the row when the round row is unconfirmed and lists it in kept", () => {
  const previous = previousRows();
  const round = new Map([
    [SHOP_A, unconfirmed(SHOP_A, "bad_signature")],
    [SHOP_B, { ...confirmed(SHOP_B, 9000, addDays(DAY, 1)) }],
  ]);
  const { rows, kept } = mergeOptionRows(previous, round, NO_LIMITS, new Set());
  assert.equal(rows.get(SHOP_A), previous.get(SHOP_A));
  // A confirmed round row without options never throws and never replaces the row.
  assert.equal(rows.get(SHOP_B), previous.get(SHOP_B));
  assert.deepEqual([...kept].sort(), [SHOP_A, SHOP_B]);
});

test("mergeOptionRows replaces a row with the picked option and its count", () => {
  const { standard, express, economy } = exampleSet();
  const previous = previousRows();
  const roundRow = { ...roundRowWithOptions(SHOP_A, [express, standard, economy]), badge: "kept" };
  const round = new Map([
    [SHOP_A, roundRow],
    [SHOP_C, roundRowWithOptions(SHOP_C, [standard])],
  ]);
  const { rows, kept } = mergeOptionRows(previous, round, { deadline: addDays(DAY, 2), maxPriceMinor: null }, new Set());
  const row = rows.get(SHOP_A);
  assert.equal(row.shop, SHOP_A);
  assert.equal(row.state, "confirmed");
  assert.equal(row.statement, express.statement);
  assert.equal(row.ref, express.ref);
  assert.equal(row.envelope, express.envelope);
  assert.equal(row.optionCount, 3);
  assert.equal(row.optionLabel, "fastest");
  assert.equal(row.badge, "kept");
  // The anchor is the standard member. It keeps the fields of the round row except options.
  assert.deepEqual(
    row.options.map((item) => item.ref),
    roundRow.options.map((item) => item.ref),
  );
  assert.equal(row.options[1].options, undefined);
  // A shop that only the round has gets no row.
  assert.ok(!rows.has(SHOP_C));
  assert.deepEqual(kept, [SHOP_B]);
  // The input maps do not change.
  assert.equal(previous.get(SHOP_A).ref, "OLDREFAA");
});

// Properties of pickOption

const optionListArbitrary = fc
  .uniqueArray(
    fc.record({
      ref: fc.stringMatching(/^[A-Z0-9]{8}$/),
      amount: fc.integer({ min: 1, max: 30000 }),
      days: fc.integer({ min: 0, max: 20 }),
    }),
    { minLength: 1, maxLength: 5, selector: (item) => item.ref },
  )
  .map((items) => items.map((item, index) => option(item.ref, ["express", "standard", "economy"][index % 3], item.amount, addDays(DAY, item.days))));

const limitsArbitrary = fc.record({
  deadline: fc.option(fc.integer({ min: 0, max: 20 }).map((days) => addDays(DAY, days)), { nil: null }),
  maxPriceMinor: fc.option(fc.integer({ min: 0, max: 30000 }), { nil: null }),
});

function optionInLimits(item, { deadline, maxPriceMinor }) {
  const { delivery_date: date, price } = item.statement;
  return (deadline === null || date <= deadline) && (maxPriceMinor === null || price.amount_minor <= maxPriceMinor);
}

test("property: pickOption does not depend on the input order", async () => {
  await fc.assert(
    fc.property(
      optionListArbitrary.chain((options) => fc.tuple(fc.constant(options), fc.shuffledSubarray(options, { minLength: options.length }))),
      limitsArbitrary,
      ([options, shuffled], limits) => {
        assert.equal(pickOption(shuffled, limits), pickOption(options, limits));
      },
    ),
    { numRuns: NUM_RUNS },
  );
});

test("property: pickOption gives one of the input options", async () => {
  await fc.assert(
    fc.property(optionListArbitrary, limitsArbitrary, (options, limits) => {
      assert.ok(options.includes(pickOption(options, limits)));
    }),
    { numRuns: NUM_RUNS },
  );
});

test("property: if an option is in the limits, pickOption gives an option in the limits", async () => {
  await fc.assert(
    fc.property(optionListArbitrary, limitsArbitrary, (options, limits) => {
      fc.pre(options.some((item) => optionInLimits(item, limits)));
      assert.ok(optionInLimits(pickOption(options, limits), limits));
    }),
    { numRuns: NUM_RUNS },
  );
});

test("property: with no limits pickOption gives the lowest price", async () => {
  await fc.assert(
    fc.property(optionListArbitrary, (options) => {
      const lowest = Math.min(...options.map((item) => item.statement.price.amount_minor));
      assert.equal(pickOption(options, NO_LIMITS).statement.price.amount_minor, lowest);
    }),
    { numRuns: NUM_RUNS },
  );
});

test("mergeOptionRows never picks an unusable option and counts only the usable options", () => {
  const { standard, express } = exampleSet();
  const cheapInUsd = option("USDPRICE", "economy", 100, addDays(DAY, 1), {
    statement: { price: { amount_minor: 100, currency: "USD" } },
  });
  const previous = previousRows();
  const round = new Map([[SHOP_A, roundRowWithOptions(SHOP_A, [express, standard, cheapInUsd])]]);
  const { rows, kept } = mergeOptionRows(previous, round, NO_LIMITS, new Set());
  const row = rows.get(SHOP_A);
  assert.equal(row.ref, standard.ref);
  assert.equal(row.optionCount, 2);
  assert.deepEqual(row.options, [express, standard]);
  assert.ok(!kept.includes(SHOP_A));
});

test("mergeOptionRows keeps the row when an option names another shop", () => {
  const { standard, express, economy } = exampleSet();
  const previous = previousRows();
  // The options of SHOP_A arrive in the round row of SHOP_B.
  const round = new Map([[SHOP_B, roundRowWithOptions(SHOP_B, [express, standard, economy])]]);
  const { rows, kept } = mergeOptionRows(previous, round, NO_LIMITS, new Set());
  assert.equal(rows.get(SHOP_B), previous.get(SHOP_B));
  assert.ok(kept.includes(SHOP_B));
});

test("mergeOptionRows keeps the row when the option is for another item or city", () => {
  const { standard, express, economy } = exampleSet();
  const previous = new Map([
    [SHOP_A, previousRow(SHOP_A, "OLDREFAA", { city: "Kyiv" })],
    [SHOP_B, previousRow(SHOP_B, "OLDREFBB", { item: { id: "sx-300", title: "Sonar SX-300" } })],
  ]);
  const shopB = (item) => ({ ...item, shop: SHOP_B, statement: { ...item.statement, shop: SHOP_B } });
  const round = new Map([
    [SHOP_A, roundRowWithOptions(SHOP_A, [express, standard, economy])],
    [SHOP_B, roundRowWithOptions(SHOP_B, [express, standard, economy].map(shopB))],
  ]);
  const { rows, kept } = mergeOptionRows(previous, round, NO_LIMITS, new Set());
  assert.equal(rows.get(SHOP_A), previous.get(SHOP_A));
  assert.equal(rows.get(SHOP_B), previous.get(SHOP_B));
  assert.deepEqual([...kept].sort(), [SHOP_A, SHOP_B]);
});

test("mergeOptionRows drops an option that is not a member of the anchor set", () => {
  const { standard, express } = exampleSet();
  const otherSet = option("OTHERSA1", "economy", 9000, addDays(DAY, 1), { statement: { set: "ZZZZZZZZ" } });
  const previous = previousRows();
  const round = new Map([[SHOP_A, roundRowWithOptions(SHOP_A, [express, standard, otherSet])]]);
  const { rows } = mergeOptionRows(previous, round, NO_LIMITS, new Set());
  assert.equal(rows.get(SHOP_A).ref, standard.ref);
  assert.equal(rows.get(SHOP_A).optionCount, 2);
});

test("mergeOptionRows replaces a row without a statement when the options match the anchor", () => {
  const { standard, express, economy } = exampleSet();
  const previous = new Map([[SHOP_A, unconfirmed(SHOP_A, "shop_unreachable")]]);
  const round = new Map([[SHOP_A, roundRowWithOptions(SHOP_A, [express, standard, economy])]]);
  const { rows, kept } = mergeOptionRows(previous, round, NO_LIMITS, new Set());
  assert.equal(rows.get(SHOP_A).ref, economy.ref);
  assert.equal(rows.get(SHOP_A).state, "confirmed");
  assert.deepEqual(kept, []);
});

test("mergeOptionRows keeps an expired row when the options are for another item or city", () => {
  const { standard, express, economy } = exampleSet();
  // expireRow on the page keeps the item and the city of the expired offer on the row.
  const expired = (fields) => ({ ...unconfirmed(SHOP_A, "expired"), ref: "OLDREFAA", ...fields });
  const round = new Map([[SHOP_A, roundRowWithOptions(SHOP_A, [express, standard, economy])]]);
  const otherItem = new Map([[SHOP_A, expired({ item: { id: "sx-300", title: "Sonar SX-300" }, city: standard.statement.city })]]);
  const otherCity = new Map([[SHOP_A, expired({ item: standard.statement.item, city: "Odesa" })]]);
  const same = new Map([[SHOP_A, expired({ item: standard.statement.item, city: standard.statement.city })]]);
  assert.equal(mergeOptionRows(otherItem, round, NO_LIMITS, new Set()).rows.get(SHOP_A), otherItem.get(SHOP_A));
  assert.equal(mergeOptionRows(otherCity, round, NO_LIMITS, new Set()).rows.get(SHOP_A), otherCity.get(SHOP_A));
  assert.equal(mergeOptionRows(same, round, NO_LIMITS, new Set()).rows.get(SHOP_A).state, "confirmed");
});

test("mergeOptionRows takes the key and the check time of the chosen option", () => {
  const { standard, express, economy } = exampleSet();
  const withProof = (item, at) => ({ ...item, key: { kid: "k1", thumbprint: `T-${item.ref}`, url: "u" }, verifiedAt: at });
  const options = [withProof(express, "2027-01-10T10:00:01.000Z"), withProof(standard, "2027-01-10T10:00:00.000Z"), withProof(economy, "2027-01-10T10:00:02.000Z")];
  const round = new Map([[SHOP_A, { ...roundRowWithOptions(SHOP_A, options), key: options[1].key, verifiedAt: options[1].verifiedAt }]]);
  const row = mergeOptionRows(previousRows(), round, NO_LIMITS, new Set()).rows.get(SHOP_A);
  const chosen = options.find((option) => option.ref === row.ref);
  assert.deepEqual(row.key, chosen.key);
  assert.equal(row.verifiedAt, chosen.verifiedAt);
});

test("mergeOptionRows keeps the row when the round row has an empty option list", () => {
  // The page could not read the set. The anchor alone is no option set.
  const { standard } = exampleSet();
  const previous = previousRows();
  const round = new Map([[SHOP_A, { ...roundRowWithOptions(SHOP_A, [standard]), options: [] }]]);
  const { rows, kept } = mergeOptionRows(previous, round, NO_LIMITS, new Set());
  assert.equal(rows.get(SHOP_A), previous.get(SHOP_A));
  assert.ok(kept.includes(SHOP_A));
});

// Limits, currency and a refused reservation

test("usableLimits drops only the limit that the rule cannot use", () => {
  const good = { deadline: "2026-12-04", maxPriceMinor: 300000 };
  assert.deepEqual(usableLimits(good), { limits: good, dropped: [] });
  assert.deepEqual(usableLimits({ ...good, maxPriceMinor: 99999999999999 * 100 }), { limits: { ...good, maxPriceMinor: null }, dropped: ["maxPriceMinor"] });
  assert.deepEqual(usableLimits({ ...good, deadline: "2026-02-30" }), { limits: { ...good, deadline: null }, dropped: ["deadline"] });
  assert.deepEqual(usableLimits(NO_LIMITS), { limits: NO_LIMITS, dropped: [] });
});

test("offerFault names an offer in another currency and a delivery before the offer", () => {
  assert.equal(offerFault(statement(SHOP_A)), null);
  assert.equal(offerFault(statement(SHOP_A, { price: { amount_minor: 18900, currency: "JPY" } })), "currency_mismatch");
  assert.equal(offerFault(statement(SHOP_A, { delivery_date: "2026-01-12" })), "delivery_before_offer");
  assert.equal(offerFault(statement(SHOP_A, { kind: "out_of_stock", price: null, delivery_date: null })), null);
});

test("an offer that the shop refused to reserve is under the good offers and stays recordable", () => {
  const refused = { ...confirmed(SHOP_A, 5000, "2026-12-02"), refused: "out_of_stock" };
  const ranked = rankRows([refused, confirmed(SHOP_B, 18900, "2026-12-04"), confirmed(SHOP_C, 99900, "2026-12-04")], { deadline: null, maxPriceMinor: 20000 });
  assert.deepEqual(summary(ranked), [[SHOP_B, 1, null], [SHOP_C, 2, "over_max_price"], [SHOP_A, 3, null]]);
  assert.equal(ranked[2].state, "confirmed");
  assert.equal(ranked[2].refused, "out_of_stock");
});

test("withRefusals marks only the refused offer of that shop, and removes an old mark", () => {
  const a = { ...confirmed(SHOP_A, 5000, "2026-12-02"), ref: "AAAAAAAA" };
  const b = { ...confirmed(SHOP_B, 5000, "2026-12-02"), ref: "AAAAAAAA" };
  const refusals = new Map([[refusalKey(SHOP_A, "AAAAAAAA"), "out_of_stock"]]);
  const marked = withRefusals(new Map([[SHOP_A, a], [SHOP_B, b]]), refusals);
  assert.equal(marked.get(SHOP_A).refused, "out_of_stock");
  // Another shop can use the same offer code.
  assert.equal(marked.get(SHOP_B), b);
  // A row that now has another offer of the shop does not keep the mark.
  const other = withRefusals(new Map([[SHOP_A, { ...marked.get(SHOP_A), ref: "BBBBBBBB" }]]), refusals);
  assert.equal(Object.hasOwn(other.get(SHOP_A), "refused"), false);
  assert.equal(withRefusals(new Map([[SHOP_A, { ...a, state: "unconfirmed", reason: "expired" }]]), refusals).get(SHOP_A).refused, undefined);
});
