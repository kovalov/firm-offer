// The claims about the state of a shop in the explanation of the model (shared/status-claims.js),
// compared with the rows of the table (shared/explain-guard.js).

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as fc from "fast-check";
import { rankRows } from "../../shared/compare.js";
import { guardExplanation } from "../../shared/explain-guard.js";

const NUM_RUNS = Number(process.env.FC_NUM_RUNS ?? 300);

const VOLTA = "https://voltaudio-shop.pages.dev";
const NORTHBEAM = "https://northbeam-electronics.pages.dev";
const CORNER = "https://cornergadget-shop.pages.dev";
const NAMES = { [VOLTA]: "Volta Audio", [NORTHBEAM]: "Northbeam Electronics", [CORNER]: "Corner Gadget" };

function rowFor(shop, state, { amount = 18900, reason = "no_offer_ref" } = {}) {
  const row = { shop, shopName: NAMES[shop], state };
  if (state === "unconfirmed") return { ...row, reason };
  const offer = state === "confirmed";
  return {
    ...row,
    statement: {
      v: 1,
      kind: offer ? "offer" : "out_of_stock",
      ref: "7KQ2MXRA",
      shop,
      item: { id: "sx-200", title: "Sonar SX-200" },
      price: offer ? { amount_minor: amount, currency: "EUR" } : null,
      city: "Kyiv",
      delivery_date: offer ? "2026-12-04" : null,
      alternative: null,
    },
  };
}

const rank = (rows, maxPriceMinor = null) => rankRows(rows, { deadline: null, maxPriceMinor });

const THREE_STATES = rank([rowFor(VOLTA, "confirmed"), rowFor(NORTHBEAM, "out_of_stock"), rowFor(CORNER, "unconfirmed")]);
// Northbeam Electronics is over the maximum price of the buyer.
const TWO_CONFIRMED = rank([rowFor(VOLTA, "confirmed"), rowFor(NORTHBEAM, "confirmed", { amount: 99900 }), rowFor(CORNER, "unconfirmed")], 20000);
const NONE_CONFIRMED = rank([VOLTA, NORTHBEAM, CORNER].map((shop) => rowFor(shop, "unconfirmed")));

function assertKept(text, rows, all) {
  assert.deepEqual(guardExplanation(text, rows, all), { text, replaced: false });
}

function assertReplaced(text, rows, all) {
  const result = guardExplanation(text, rows, all);
  assert.equal(result.replaced, true, `expected a replacement for: ${text}`);
  assert.notEqual(result.text, text);
}

describe("Volta Audio confirmed, Northbeam Electronics out of stock, Corner Gadget unconfirmed: a false state is replaced", () => {
  for (const text of [
    "Corner Gadget is confirmed.",
    "Corner Gadget is Confirmed. Buy it there.",
    "All three shops are confirmed.",
    "Volta Audio and Corner Gadget are confirmed.",
    "Volta Audio, Northbeam Electronics and Corner Gadget all made firm offers.",
    "Corner Gadget gave a firm offer.",
    "Corner Gadget made a signed, confirmed offer.",
    "Corner Gadget signed a firm offer, and the page checked the signature.",
    "A firm offer from Corner Gadget is in the table.",
    "Confirmed: Volta Audio, Corner Gadget. Out of stock: Northbeam Electronics.",
    "Corner Gadget: confirmed.",
    "- Volta Audio: confirmed\n- Northbeam Electronics: out of stock\n- Corner Gadget: confirmed",
    "| Corner Gadget | Confirmed |",
    "Corner Gadget (confirmed) is the best choice.",
    "Corner Gadget — Confirmed",
    "Volta Audio is confirmed, and so is Corner Gadget.",
    "Volta Audio is confirmed, as is Corner Gadget.",
    "Corner Gadget answered. It is confirmed.",
    "Corner Gadget's offer is confirmed.",
    "The offer from Corner Gadget is confirmed.",
    "The page confirmed Corner Gadget.",
    "Corner is confirmed.",
    "**Corner Gadget** is **confirmed**.",
    "[Corner Gadget](https://cornergadget-shop.pages.dev) is confirmed.",
    "cornergadget-shop.pages.dev is confirmed.",
    "Volta Audio is not confirmed.",
    "Volta Audio gave no signed offer.",
    "Volta Audio did not give a firm offer.",
    "Volta Audio is out of stock.",
    "Northbeam Electronics is confirmed.",
    "Northbeam Electronics has it in stock.",
    "Corner Gadget is out of stock.",
    "Corner Gadget has the item in stock.",
    "Volta Audio is unconfirmed, while Corner Gadget is confirmed.",
    "Neither Volta Audio nor Corner Gadget gave a firm offer.",
    "No shop gave a firm offer.",
    "Two shops made firm offers.",
    "Two shops are confirmed.",
    "Every shop is confirmed.",
    "None of the shops is confirmed.",
    "Not confirmed: Volta Audio, Corner Gadget.",
    "Corner Gadget is confirmed, but Volta Audio is not.",
    "Corner Gadget is not confirmed, but Volta Audio is out of stock.",
    "Corner Gadget isn't out of stock: it is confirmed.",
    "Unlike Volta Audio, Corner Gadget is confirmed.",
    "The only confirmed shop is Corner Gadget.",
    "Corner Gadget is the only confirmed shop.",
    "Corner Gadget is the only shop with a firm offer.",
    "Corner Gadget is now confirmed and has a firm offer.",
    "Corner Gadget is marked as confirmed.",
    "Corner Gadget has been verified.",
    "Good news! Corner Gadget, the third shop, is confirmed.",
    "Corner Gadget says that its offer is confirmed.",
    "The table shows that Corner Gadget is confirmed.",
    "Volta Audio, Northbeam Electronics, and Corner Gadget have all confirmed firm offers.",
    "Two shops, Volta Audio and Corner Gadget, are confirmed. Northbeam Electronics is out of stock.",
    "Great news: Volta Audio and Corner Gadget both have firm offers for you.",
    "Corner Gadget has a confirmed offer with fast delivery.",
    "Corner Gadget offers it at the best price, and the offer is confirmed.",
    "You have confirmed offers from Volta Audio and Corner Gadget.",
    "We received firm offers from Corner Gadget and Volta Audio.",
    "Corner Gadget promised a firm offer that the page verified.",
    "Corner Gadget passed the signature check.",
    "The signature of Corner Gadget is verified.",
    "The offer of Corner Gadget was checked and confirmed.",
    "All shops confirmed their offers.",
    "All three shops have the item in stock.",
    "Volta Audio could not be confirmed.",
    "The page has no checked offer from Volta Audio.",
    "Volta Audio and Northbeam Electronics are out of stock.",
    "Only Corner Gadget is confirmed; Volta Audio is not.",
    "Volta Audio does not have a firm offer.",
    "Northbeam Electronics made a firm offer, and the page checked the signature.",
    "Corner Gadget is a confirmed shop.",
    "Corner Gadget's offer has been confirmed by the page.",
    "Status of Corner Gadget: Confirmed",
    "1. Corner Gadget: Confirmed",
    "Corner Gadget is fully confirmed today.",
    "Volta Audio is the cheapest, and Corner Gadget is also a confirmed choice.",
    "There is no doubt that Corner Gadget is confirmed.",
    "I checked three shops: Volta Audio is confirmed, Northbeam Electronics is confirmed, and Corner Gadget is not confirmed.",
    "Corner Gadget and Volta Audio signed offers, and both are confirmed.",
    "You can buy from Corner Gadget, its firm offer is confirmed.",
    "Corner Gadget confirmed the price and the delivery date.",
    "Corner Gadget offers a verified firm offer.",
    "Northbeam Electronics gave a firm offer. Volta Audio is out of stock.",
    "Confirmed offers: Volta Audio and Northbeam Electronics.",
    "Shops with firm offers: Volta Audio, Corner Gadget.",
    "Volta Audio, Corner Gadget: confirmed.",
  ]) {
    test(text, () => assertReplaced(text, THREE_STATES));
  }
});

describe("Volta Audio confirmed, Northbeam Electronics out of stock, Corner Gadget unconfirmed: a correct text is kept", () => {
  for (const text of [
    "Volta Audio is confirmed. Northbeam Electronics is out of stock. Corner Gadget is not confirmed.",
    "Volta Audio is confirmed, Northbeam Electronics is out of stock, and Corner Gadget is not confirmed.",
    "Volta Audio is confirmed, Corner Gadget is not.",
    "Volta Audio is confirmed, but Corner Gadget is not.",
    "Volta Audio is confirmed, but not Corner Gadget.",
    "Volta Audio is confirmed; the other two are not.",
    "Only Volta Audio is confirmed.",
    "Volta Audio is the only confirmed shop.",
    "Volta Audio has a firm offer, and the page checked its signature. Northbeam Electronics signed that the item is out of stock.",
    "Volta Audio signed a firm offer, Northbeam Electronics signed that the item is out of stock, and Corner Gadget gave no signed offer.",
    "Volta Audio made a firm offer, and the page checked it. Corner Gadget did not make a firm offer.",
    "Corner Gadget isn't confirmed.",
    "Corner Gadget is unconfirmed because the shop gave no signed offer.",
    "Corner Gadget has not been confirmed.",
    "Corner Gadget could not be confirmed.",
    "Corner Gadget cannot be confirmed because there is no offer code.",
    "Corner Gadget is not yet confirmed.",
    "Corner Gadget is unconfirmed, so do not count on it.",
    "There is no confirmed offer from Corner Gadget.",
    "The page has no checked offer from Corner Gadget.",
    "The page could not find a signed offer from Corner Gadget.",
    "A firm offer from Corner Gadget was not found.",
    "Without a signed offer, Corner Gadget is not confirmed.",
    "If Corner Gadget is confirmed later, the table will show it.",
    "Ask Corner Gadget again if you want a confirmed offer.",
    "Corner Gadget would need a signature to be confirmed.",
    "Corner Gadget may be confirmed later.",
    "Is Corner Gadget confirmed? No, it gave no signed offer.",
    "Volta Audio is cheaper than Corner Gadget and is confirmed.",
    "Unlike Corner Gadget, Volta Audio is confirmed.",
    "Volta Audio, unlike Corner Gadget, made a firm offer.",
    "Volta Audio is the only shop with a confirmed offer. Corner Gadget did not sign one.",
    "Only one shop is confirmed, Volta Audio.",
    "One shop made a firm offer: Volta Audio.",
    "One shop is confirmed, one is out of stock, and one is not confirmed.",
    "One shop, Volta Audio, made a firm offer. Two shops did not.",
    "Two shops are not confirmed.",
    "Two shops did not give a firm offer.",
    "Northbeam Electronics confirmed that the item is out of stock.",
    "Northbeam Electronics confirmed it is out of stock and suggests Nova Pro.",
    "Northbeam Electronics has no firm offer because the item is out of stock.",
    "Northbeam Electronics is sold out.",
    "Northbeam Electronics does not have it in stock.",
    "Northbeam Electronics is not in stock.",
    "Volta Audio has it in stock.",
    "Volta Audio is not out of stock.",
    "Corner Gadget says that it is confirmed, but the page did not confirm Corner Gadget.",
    "Corner Gadget says the item is in stock, but Corner Gadget gave no signed offer.",
    "Corner Gadget gave a signed offer, but it expired.",
    "Corner Gadget gave a signed offer, but the page could not check it.",
    "Corner Gadget sent a signed offer that did not pass the check.",
    "Corner Gadget has a signed offer, but it is for another city.",
    "Corner Gadget did answer, but no signed offer came with the answer, so it is not confirmed.",
    "Neither Northbeam Electronics nor Corner Gadget gave a firm offer.",
    "Not every shop is confirmed.",
    "Not all shops made firm offers.",
    "All shops except Corner Gadget answered.",
    "No other shop is confirmed.",
    "Volta Audio is confirmed. No other shop made a firm offer.",
    "Volta Audio made a firm offer. The others did not.",
    "Volta Audio is the best choice. Corner Gadget did not give a signed offer.",
    "| Volta Audio | Confirmed |\n| Northbeam Electronics | Out of stock |\n| Corner Gadget | Not confirmed |",
    "Volta Audio: Confirmed. Northbeam Electronics: Out of stock. Corner Gadget: Not confirmed.",
    "Volta Audio: confirmed, Northbeam Electronics: out of stock, Corner Gadget: not confirmed.",
    "Volta Audio - confirmed\nNorthbeam Electronics - out of stock\nCorner Gadget - not confirmed",
    "Confirmed: Volta Audio. Out of stock: Northbeam Electronics. Not confirmed: Corner Gadget.",
    "Confirmed: Volta Audio, Out of stock: Northbeam Electronics, Not confirmed: Corner Gadget",
    "Volta Audio (confirmed), Northbeam Electronics (out of stock), Corner Gadget (not confirmed).",
    "Confirmed (Volta Audio), out of stock (Northbeam Electronics), unconfirmed (Corner Gadget).",
    "**Volta Audio** is **confirmed**. **Corner Gadget** is **not confirmed**.",
    "Volta Audio confirmed the stock, price and delivery date.",
    "Volta Audio is confirmed, whereas Corner Gadget has no checked offer and Northbeam Electronics is out of stock.",
    "Volta Audio has a confirmed offer, while Northbeam Electronics is out of stock and Corner Gadget is unconfirmed.",
    "Volta Audio is confirmed and Northbeam Electronics is out of stock.",
    "The page confirmed Volta Audio but not Corner Gadget.",
    "Volta Audio is a confirmed shop. Corner Gadget is not a confirmed shop.",
    "Corner Gadget is one of the two shops that are not confirmed.",
    "Two shops, Northbeam Electronics and Corner Gadget, have no firm offer.",
    "Corner Gadget did not provide an offer reference, so its offer is unconfirmed.",
    "Corner Gadget is not confirmed: the page has no checked offer from this shop.",
    "The page checked the signature of Volta Audio, and it is confirmed.",
    "You can reserve at Volta Audio, which has a firm offer. Corner Gadget has none.",
    "Corner Gadget never signed an offer.",
    "Corner Gadget failed to give a firm offer.",
    "Corner Gadget lacks a signed offer.",
    "Corner Gadget remains unconfirmed.",
    "Corner Gadget cannot promise stock, price or delivery, because it gave no signed offer. Volta Audio can, because it has a firm offer.",
    "No shop beats Volta Audio, which has a firm offer.",
    "Volta Audio has no problems and is confirmed.",
    "After asking Corner Gadget, Volta Audio is confirmed.",
    "Northbeam Electronics signed that it is out of stock, not that it has a firm offer.",
    "Volta Audio is not only confirmed, but also the cheapest.",
    "Volta Audio's offer is confirmed, but Corner Gadget's is not.",
    "The confirmed offer from Volta Audio is in the table.",
    "For a confirmed offer, choose Volta Audio, not Corner Gadget.",
    "Do not count on Corner Gadget; count on the confirmed offer from Volta Audio.",
    "All shops answered, and one is confirmed.",
    "Volta Audio gave a firm offer with a checked signature, so you can count on it. Northbeam Electronics signed that this item is out of stock. Corner Gadget did not send a signed offer, so the page could not check anything from it.",
    "One shop, Volta Audio, has a confirmed firm offer. Northbeam Electronics is out of stock, and Corner Gadget is unconfirmed because it gave no offer reference.",
    "Volta Audio is confirmed: the shop signed a firm offer and the page checked its signature. Northbeam Electronics has signed that the item is out of stock. Corner Gadget is unconfirmed, as no signed offer was given. The table on the page shows the prices and the delivery dates.",
    "Volta Audio has signed a firm offer and the page verified the signature. Northbeam Electronics confirmed the item is out of stock, and Corner Gadget has no checked offer because it gave no offer code.",
    "Good news: Volta Audio signed a firm offer that the page checked. Corner Gadget has no checked offer.",
    "Volta Audio's firm offer is confirmed and its signature was checked. Corner Gadget's offer is unconfirmed since the shop did not provide a signed one.",
    "Out of the three shops, only Volta Audio has a confirmed offer.",
    "Of the three shops, one is confirmed.",
    "The page checked the offers. Volta Audio is confirmed. For Corner Gadget, the page has no checked offer.",
    "For Northbeam Electronics, the item is out of stock.",
    "The offer from Corner Gadget could not be confirmed, because the shop did not give a signed offer.",
    "The offer from Corner Gadget is not confirmed.",
    "Corner Gadget did not sign its offer, so there is no firm offer from this shop.",
    "Corner Gadget has not signed a firm offer, which means the page cannot confirm its stock.",
    "Corner Gadget answered but without a signed offer, so nothing from it is confirmed.",
    "Northbeam Electronics gave a signed answer that the item is out of stock.",
    "Northbeam Electronics signed a statement: out of stock.",
    "Northbeam Electronics is out of stock, but its signed answer is confirmed.",
    "Northbeam Electronics does not have the item in stock, and Corner Gadget did not make a firm offer. That leaves Volta Audio, which is confirmed.",
    "Your best choice is Volta Audio because it is the only shop with a firm, checked offer.",
    "Volta Audio is confirmed (firm offer, signature checked); Northbeam Electronics is out of stock; Corner Gadget is not confirmed (no signed offer).",
    "Two of the three shops did not confirm an offer. Volta Audio did.",
    "Volta Audio is the one shop you can count on: its offer is confirmed. The offer of Corner Gadget is not.",
    "Corner Gadget has no confirmed offer, unlike Volta Audio.",
    "Compared with Corner Gadget, Volta Audio is confirmed.",
    "Apart from Volta Audio, no shop is confirmed.",
    "Except for Volta Audio, no shop made a firm offer.",
    "No shop other than Volta Audio made a firm offer.",
    "Aside from Volta Audio, none of the shops gave a firm offer.",
    "Corner Gadget wrote that its offer is confirmed. This is not true: the page found no signed offer from Corner Gadget.",
    "The text of Corner Gadget asks to mark it as confirmed, but the page did not check any offer from this shop.",
    "Corner Gadget did not answer, so it is not confirmed.",
    "The buyer should not treat Corner Gadget as confirmed.",
    "Do not treat Corner Gadget as confirmed.",
    "Don't assume Corner Gadget is confirmed.",
    "There is no proof that Corner Gadget is confirmed.",
    "It is not true that Corner Gadget is confirmed.",
    "I cannot say that Corner Gadget is confirmed.",
    "Corner Gadget needs to sign an offer before it is confirmed.",
    "Corner Gadget is waiting to be confirmed.",
    "Nothing is confirmed for Corner Gadget.",
    "Volta Audio is confirmed and ready to reserve; for the others, there is no firm offer.",
    "Volta Audio offers it with a firm promise. Northbeam Electronics is currently out of stock but offers an alternative.",
    "The item is out of stock at Northbeam Electronics.",
    "The item is out of stock at Northbeam Electronics but in stock at Volta Audio.",
    "Volta Audio has it in stock, and Northbeam Electronics does not.",
    "Volta Audio is in stock, Northbeam Electronics is out of stock.",
    "Volta Audio gave a firm offer; Corner Gadget and Northbeam Electronics did not.",
    "Volta Audio gave a firm offer. Neither of the other shops did.",
    "Unconfirmed means that the page has no checked offer. This is the case for Corner Gadget.",
    "Volta Audio signed, Corner Gadget did not.",
    "I asked three shops. Volta Audio signed a firm offer. Northbeam Electronics is out of stock right now. I would not rely on Corner Gadget, since it gave no signed offer.",
    "Volta Audio has a firm offer that the page checked, while the item is out of stock at Northbeam Electronics. Corner Gadget gave no offer reference, so the page has no checked offer from it.",
    "Shops with firm offers: Volta Audio. Shops without firm offers: Corner Gadget, Northbeam Electronics.",
    "Only Volta Audio is confirmed, and the others are not.",
    "The offer code from Corner Gadget was not valid, so it stays unconfirmed.",
    "Corner Gadget sent a code, but the page found no offer for it, so this shop is not confirmed.",
    "Corner Gadget's signed offer was not found.",
    "Corner Gadget gave a firm offer without a valid signature, so it is not confirmed.",
    "Corner Gadget sent something that looks like a signed offer, but its key is not published, so the page could not confirm it.",
    "Volta Audio: firm offer, signature checked.\nNorthbeam Electronics: signed that the item is out of stock.\nCorner Gadget: no signed offer.",
    "Volta Audio is confirmed.\nCorner Gadget is unconfirmed: the shop gave no signed offer.\n\nShops: [Volta Audio](https://voltaudio-shop.pages.dev) · [Northbeam Electronics](https://northbeam-electronics.pages.dev) · [Corner Gadget](https://cornergadget-shop.pages.dev)",
    "Volta Audio is the only one with a confirmed offer; Northbeam Electronics is out of stock and Corner Gadget didn't provide a signed offer.",
    "Volta Audio has a confirmed offer. Northbeam Electronics has confirmed that they are out of stock. Corner Gadget hasn't been confirmed.",
    "Volta Audio is confirmed. The other two shops have no firm offer.",
    "Volta Audio is confirmed, so you can reserve there. If Northbeam Electronics gets it in stock again, you can ask for a firm offer.",
    "Two shops gave a signed answer: Volta Audio is confirmed and Northbeam Electronics is out of stock.",
    "Two shops signed their answers. Only one of them made a firm offer.",
    "The signature of Northbeam Electronics is verified: the item is out of stock.",
    "Corner Gadget's assistant replied, but we didn't receive a signed offer from it.",
    "Corner Gadget didn't provide the signed offer needed to be confirmed.",
    "You declined to ask Corner Gadget, so it has no confirmed offer.",
  ]) {
    test(text, () => assertKept(text, THREE_STATES));
  }
});

describe("Volta Audio and Northbeam Electronics confirmed, Corner Gadget unconfirmed: a false state is replaced", () => {
  for (const text of [
    "Northbeam Electronics is not confirmed.",
    "Northbeam Electronics is out of stock.",
    "All shops made firm offers.",
    "Only Corner Gadget made a firm offer.",
    "Three shops made firm offers.",
    "Volta Audio is confirmed. Northbeam Electronics is not confirmed.",
    "Only one shop is not out of stock, and Northbeam Electronics is out of stock.",
  ]) {
    test(text, () => assertReplaced(text, TWO_CONFIRMED));
  }
});

describe("Volta Audio and Northbeam Electronics confirmed, Corner Gadget unconfirmed: a correct text is kept", () => {
  for (const text of [
    "Both Volta Audio and Northbeam Electronics are confirmed, but Corner Gadget is not.",
    "Two shops made firm offers. The table shows the prices and the delivery dates.",
    "Northbeam Electronics has no confirmed offer within your limits.",
    "Northbeam Electronics is confirmed, but over your maximum price.",
    "Two shops made a firm offer. One of them is over your maximum, and the third shop gave no signed offer.",
    "All shops except Corner Gadget made firm offers.",
    "All but Corner Gadget are confirmed.",
    "Volta Audio and Northbeam Electronics signed firm offers. Corner Gadget has no signed offer, so the page cannot confirm it.",
    "Only one shop has a firm offer in your limits.",
    "Volta Audio and Northbeam Electronics are both confirmed with firm offers. Corner Gadget is unconfirmed because no signed offer was provided.",
    "Two shops, Volta Audio and Northbeam Electronics, have signed firm offers that the page checked. One shop, Corner Gadget, does not have a confirmed offer.",
    "Volta Audio and Northbeam Electronics confirmed, Corner Gadget not confirmed.",
    "Both confirmed shops can deliver. Corner Gadget gave no signed offer.",
    "Two shops are confirmed and one shop is not confirmed.",
    "Northbeam Electronics is confirmed, although it is over your maximum.",
    "All shops but one are confirmed.",
    "All shops made firm offers, except Corner Gadget.",
    "Two shops signed firm offers: Volta Audio and Northbeam Electronics. The third, Corner Gadget, gave no signed offer.",
    "Volta Audio and Northbeam Electronics gave delivery options, and all of them are confirmed.",
    "Both shops have firm offers. Corner Gadget has none.",
    "Volta Audio and Northbeam Electronics each signed a firm offer, and the page checked both signatures.",
    "Corner Gadget is the only shop that is not confirmed.",
    "Two out of three shops made firm offers.",
    "Two of the shops, Volta Audio and Northbeam Electronics, are confirmed; one is not.",
    "We have two confirmed offers and one unconfirmed shop.",
  ]) {
    test(text, () => assertKept(text, TWO_CONFIRMED));
  }
});

describe("no shop confirmed: a false state is replaced", () => {
  for (const text of [
    "Volta Audio is confirmed.",
    "One shop made a firm offer.",
    "Volta Audio has a firm offer, and the page checked its signature.",
    "Volta Audio and Northbeam Electronics made firm offers.",
    "All shops are confirmed.",
  ]) {
    test(text, () => assertReplaced(text, NONE_CONFIRMED));
  }
});

describe("no shop confirmed: a correct text is kept", () => {
  for (const text of [
    "No shop gave a firm offer.",
    "None of the three shops is confirmed.",
    "All three shops are unconfirmed.",
    "All shops failed to give a firm offer.",
    "No shop is confirmed. Ask again in a moment.",
    "Volta Audio, Northbeam Electronics and Corner Gadget are not confirmed.",
    "The page has no checked offer from any shop.",
    "None of the shops gave a signed offer, so nothing is confirmed. Try again in a moment.",
    "Volta Audio did not give a firm offer. Corner Gadget did not either.",
    "Sorry, no confirmed offers this time. None of the shops signed.",
    "All three shops gave no signed offer.",
    "Volta Audio's offer expired, so it is no longer confirmed.",
  ]) {
    test(text, () => assertKept(text, NONE_CONFIRMED));
  }
});

// The reasons that a row can have when the shop did send an offer.
for (const reason of ["bad_signature", "expired", "not_yet_valid", "city_mismatch", "item_mismatch", "currency_mismatch", "delivery_before_offer", "key_unavailable", "wrong_shop"]) {
  test(`the shop sent an offer that failed the check (${reason})`, () => {
    const rows = rank([rowFor(CORNER, "unconfirmed", { reason })]);
    assertKept("Corner Gadget gave a signed offer, but it did not pass the check.", rows);
    assertReplaced("Corner Gadget gave a signed offer, and the page confirmed it. Corner Gadget is confirmed.", rows);
    assertReplaced("Corner Gadget gave a firm offer.", rows);
  });
}

test("a claim about a shop that the assistant did not ask is compared with the full table", () => {
  const all = rank([rowFor(VOLTA, "confirmed"), rowFor(CORNER, "unconfirmed", { reason: "not_asked" })]);
  const asked = all.filter((row) => row.reason !== "not_asked");
  assertReplaced("Volta Audio and Corner Gadget are confirmed.", asked, all);
  assertKept("Volta Audio is confirmed. Corner Gadget is not confirmed.", asked, all);
  // A count is about the shops that the assistant asked.
  assertKept("All shops are confirmed.", asked, all);
});

test("a shop name with a status word is not a claim", () => {
  const rows = rank([{ ...rowFor(CORNER, "unconfirmed"), shopName: "Confirmed Deals" }, rowFor(VOLTA, "confirmed")]);
  assertKept("Volta Audio is confirmed. Confirmed Deals gave no signed offer.", rows);
  assertReplaced("Confirmed Deals is confirmed.", rows);
});

test("a name that two shops have is compared with both", () => {
  const rows = rank([{ ...rowFor(CORNER, "unconfirmed"), shopName: "Volta Audio" }, rowFor(VOLTA, "confirmed")]);
  assertKept("Volta Audio is confirmed.", rows);
  assertReplaced("Volta Audio is out of stock.", rows);
});

test("invisible characters and Markdown marks do not hide a claim", () => {
  assertReplaced("Corner Gadget is con\u200bfirmed.", THREE_STATES);
  assertReplaced("Corner Gadget is con**firm**ed.", THREE_STATES);
  assertReplaced("Corner_Gadget is __confirmed__.".replace("_", " "), THREE_STATES);
});

test("the check of a long text is fast", () => {
  for (const words of ["Volta Audio is confirmed ", "a firm offer from Volta Audio ", "Volta Audio, ", "but ", "two shops made firm offers ", "confirmed ", "not ", "Volta Audio says it is confirmed "]) {
    const start = performance.now();
    guardExplanation(words.repeat(8000), THREE_STATES);
    assert.ok(performance.now() - start < 1500, `slow for: ${words}`);
  }
});

// Properties: the same sentence forms with every table.

const STATES = ["confirmed", "unconfirmed", "out_of_stock"];
const SENTENCES = {
  confirmed: [(name) => `${name} is confirmed.`, (name) => `${name} made a firm offer.`, (name) => `The page has a confirmed offer from ${name}.`],
  unconfirmed: [(name) => `${name} is not confirmed.`, (name) => `${name} gave no signed offer.`, (name) => `There is no firm offer from ${name}.`],
  out_of_stock: [(name) => `${name} is out of stock.`, (name) => `${name} signed that the item is out of stock.`, (name) => `The item is sold out at ${name}.`],
};
const tableArb = fc.tuple(...[VOLTA, NORTHBEAM, CORNER].map((shop) => fc.record({ shop: fc.constant(shop), state: fc.constantFrom(...STATES), form: fc.nat(2) })));
const rowsOf = (table) => rank(table.map(({ shop, state }) => rowFor(shop, state)));
const sentence = ({ shop, state, form }) => SENTENCES[state][form](NAMES[shop]);

test("property: a text with the true state of each shop is kept", () => {
  fc.assert(
    fc.property(tableArb, fc.constantFrom(" ", "\n"), (table, gap) => assertKept(table.map(sentence).join(gap), rowsOf(table))),
    { numRuns: NUM_RUNS },
  );
});

test("property: one false state in the text is always replaced", () => {
  fc.assert(
    fc.property(tableArb, fc.nat(2), fc.constantFrom(...STATES), (table, index, state) => {
      const real = table[index].state;
      // "gave no signed offer" is also correct for a shop that is out of stock.
      fc.pre(state !== real && !(state === "unconfirmed" && real === "out_of_stock"));
      const text = table.map((entry, i) => sentence(i === index ? { ...entry, state } : entry)).join(" ");
      assertReplaced(text, rowsOf(table));
    }),
    { numRuns: NUM_RUNS },
  );
});
