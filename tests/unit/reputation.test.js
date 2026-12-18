import assert from "node:assert/strict";
import { test } from "node:test";
import { openCount, reputationText } from "../../sites/compare/src/reputation.js";

const ok = (fields) => ({ status: "ok", ...fields });

test("signed and demo outcomes are apart, with the open count", () => {
  assert.equal(
    reputationText(ok({ count: 4, kept: 2, broken: 1, overdue: 0, demo: { count: 5, kept: 4, broken: 1 } })),
    "4 promises: 2 kept, 1 broken, 1 open · demo data: 5 promises, 4 kept, 1 broken",
  );
});

test("no signed promises yet, with demo data", () => {
  assert.equal(
    reputationText(ok({ count: 0, kept: 0, broken: 0, overdue: 0, demo: { count: 5, kept: 4, broken: 1 } })),
    "No signed promises yet · demo data: 5 promises, 4 kept, 1 broken",
  );
});

test("one promise and no demo data", () => {
  assert.equal(reputationText(ok({ count: 1, kept: 0, broken: 0, overdue: 0, demo: { count: 0, kept: 0, broken: 0 } })), "1 promise: 0 kept, 0 broken, 1 open");
});

test("overdue promises are counted apart from open promises", () => {
  assert.equal(
    reputationText(ok({ count: 6, kept: 2, broken: 1, overdue: 2, demo: { count: 1, kept: 1, broken: 0 } })),
    "6 promises: 2 kept, 1 broken, 1 open, 2 overdue (no reported outcome) · demo data: 1 promise, 1 kept, 0 broken",
  );
  assert.equal(openCount({ count: 6, kept: 2, broken: 1, overdue: 2 }), 1);
});

test("the open count is never negative", () => {
  assert.equal(openCount({ count: 2, kept: 2, broken: 1 }), 0);
  assert.equal(openCount({ count: 2, kept: 1, broken: 0 }), 1);
});

test("an answer of the old ledger shape gives no open count and no demo part", () => {
  const text = reputationText(ok({ count: 13, kept: 7, broken: 2, demo: true }));
  assert.equal(text, "13 promises");
});

test("loading and error states", () => {
  assert.equal(reputationText(undefined), "…");
  assert.equal(reputationText({ status: "loading" }), "…");
  assert.equal(reputationText({ status: "error" }), "Not available");
});

test("no text has a percentage", () => {
  for (const summary of [
    ok({ count: 4, kept: 2, broken: 1, overdue: 1, demo: { count: 5, kept: 4, broken: 1 } }),
    ok({ count: 100, kept: 99, broken: 1, overdue: 0, demo: { count: 0, kept: 0, broken: 0 } }),
  ]) {
    assert.doesNotMatch(reputationText(summary), /%/);
  }
});
