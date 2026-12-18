import assert from "node:assert/strict";
import { test } from "node:test";
import * as fc from "fast-check";
import { linkParts } from "../../shared/explain-links.js";

const VOLTA = "https://voltaudio-shop.pages.dev";
const NORTHBEAM = "https://northbeam-electronics.pages.dev";
const CORNER = "https://cornergadget-shop.pages.dev";
const ORIGINS = [VOLTA, NORTHBEAM, CORNER];

// The explanation on the live site on 18.12.2026: the model wrote Markdown links.
const LIVE_TEXT =
  "Volta Audio has a firm offer, and the page checked its signature. Northbeam Electronics signed that the item is out of stock. " +
  "Shops: [Volta Audio](https://voltaudio-shop.pages.dev) · [Northbeam Electronics](https://northbeam-electronics.pages.dev) · " +
  "[Corner Gadget](https://cornergadget-shop.pages.dev)";

const textOf = (parts) => parts.map((part) => part.text).join("");

test("the live text gives three links to the shop origins and no Markdown", () => {
  const parts = linkParts(LIVE_TEXT, ORIGINS);
  assert.deepEqual(
    parts.filter((part) => part.href).map(({ text, href }) => [text, href]),
    [["Volta Audio", VOLTA], ["Northbeam Electronics", NORTHBEAM], ["Corner Gadget", CORNER]],
  );
  assert.equal(
    textOf(parts),
    "Volta Audio has a firm offer, and the page checked its signature. Northbeam Electronics signed that the item is out of stock. " +
      "Shops: Volta Audio · Northbeam Electronics · Corner Gadget",
  );
});

test("a text without links is one text part", () => {
  assert.deepEqual(linkParts("Two shops made firm offers.", ORIGINS), [{ text: "Two shops made firm offers." }]);
});

test("an empty text gives no parts", () => {
  assert.deepEqual(linkParts("", ORIGINS), []);
});

test("a link to an address that is not a shop origin becomes its label only", () => {
  assert.deepEqual(linkParts("See [the deal](https://evil.example/pay).", ORIGINS), [{ text: "See the deal." }]);
});

test("a javascript: link becomes its label only", () => {
  assert.deepEqual(linkParts("[Volta Audio](javascript:alert(1))", ORIGINS), [{ text: "Volta Audio" }]);
});

test("a link with a path or a slash on a shop origin points to the shop origin from the list", () => {
  assert.deepEqual(linkParts(`[Volta](${VOLTA}/catalog?x=1)`, ORIGINS), [{ text: "Volta", href: VOLTA }]);
  assert.deepEqual(linkParts(`[Volta](${VOLTA}/)`, ORIGINS), [{ text: "Volta", href: VOLTA }]);
});

test("a host that only starts like a shop host is not a shop", () => {
  assert.deepEqual(linkParts("[Volta](https://voltaudio-shop.pages.dev.evil.example)", ORIGINS), [{ text: "Volta" }]);
});

test("a local http shop origin matches", () => {
  const local = "http://127.0.0.1:8791";
  assert.deepEqual(linkParts(`[Volta Audio](${local})`, [local]), [{ text: "Volta Audio", href: local }]);
});

test("a link inside round brackets keeps the brackets around its label", () => {
  assert.deepEqual(linkParts(`Volta Audio ([voltaudio-shop.pages.dev](${VOLTA})) has an offer.`, ORIGINS), [
    { text: "Volta Audio (" },
    { text: "voltaudio-shop.pages.dev", href: VOLTA },
    { text: ") has an offer." },
  ]);
  assert.deepEqual(linkParts(`(see [Volta](${VOLTA}))`, ORIGINS), [{ text: "(see " }, { text: "Volta", href: VOLTA }, { text: ")" }]);
});

test("text in brackets right after a link stays text", () => {
  assert.deepEqual(linkParts(`[Volta](${VOLTA})(y)`, ORIGINS), [{ text: "Volta", href: VOLTA }, { text: "(y)" }]);
});

test("property: the text of the parts never has Markdown link syntax, and each href is a listed origin", async () => {
  const label = fc.stringMatching(/^[A-Za-z][A-Za-z ]{0,15}$/);
  // As in CommonMark, an address with an unbalanced round bracket is not a link.
  const balanced = (u) => !/[()\[\]]/.test(u.replace(/\([^\s()]*\)/g, ""));
  const url = fc.oneof(
    fc.constantFrom(...ORIGINS, `${VOLTA}/a`, "https://evil.example", "javascript:x"),
    fc.webUrl().filter(balanced),
  );
  const piece = fc.oneof(
    fc.stringMatching(/^[A-Za-z .,·]{0,20}$/),
    fc.tuple(label, url).map(([l, u]) => `[${l}](${u})`),
    fc.tuple(label, url).map(([l, u]) => `([${l}](${u}))`),
  );
  await fc.assert(
    fc.property(fc.array(piece, { maxLength: 6 }), (pieces) => {
      const parts = linkParts(pieces.join(""), ORIGINS);
      assert.ok(!/\]\(/.test(textOf(parts)));
      for (const part of parts) if (part.href) assert.ok(ORIGINS.includes(part.href));
    }),
    { numRuns: Number(process.env.FC_NUM_RUNS ?? 300) },
  );
});

test("property: on any text, each href is a listed origin and the parts keep every character outside link syntax", async () => {
  const chars = fc.constantFrom("[", "]", "(", ")", " ", "a", "!", ":", "/", ".", ...ORIGINS.map((o) => `(${o})`));
  const text = fc.oneof(fc.string(), fc.array(chars, { maxLength: 30 }).map((list) => list.join("")));
  await fc.assert(
    fc.property(text, (value) => {
      const parts = linkParts(value, ORIGINS);
      for (const part of parts) {
        assert.equal(typeof part.text, "string");
        if (part.href) assert.ok(ORIGINS.includes(part.href));
      }
      if (!/\]\(/.test(value)) assert.equal(textOf(parts), value);
    }),
    { numRuns: Number(process.env.FC_NUM_RUNS ?? 300) },
  );
});
