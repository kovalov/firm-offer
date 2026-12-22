// The request form of the comparison page: the product suggestions and the first day of "Needed by".

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { limitDeadline } from "../../sites/compare/src/request-link.js";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("the product suggestions are the models of the demo shops, each once", () => {
  const html = read("sites/compare/src/index.html");
  const list = html.match(/<datalist id="demo-products">([\s\S]*?)<\/datalist>/)[1];
  const suggested = [...list.matchAll(/<option value="([^"]+)">/g)].map((match) => match[1]);
  const titles = [
    ...JSON.parse(read("sites/shop-volta/data/catalog.json")),
    ...JSON.parse(read("sites/shop-northbeam/data/catalog.json")),
    ...JSON.parse(read("sites/shop-corner/src/catalog.json")).items,
  ].map((item) => item.title.replace(/ \(demo: .*\)$/, ""));
  assert.deepEqual([...suggested].sort(), [...new Set(titles)].sort());
});

test("the first day of the date field is today in the buyer's time zone", () => {
  const form = { elements: { deadline: {} } };
  limitDeadline(form, new Date(2027, 0, 5, 0, 30));
  assert.equal(form.elements.deadline.min, "2027-01-05");
  limitDeadline(form, new Date(2026, 11, 31, 23, 30));
  assert.equal(form.elements.deadline.min, "2026-12-31");
});
