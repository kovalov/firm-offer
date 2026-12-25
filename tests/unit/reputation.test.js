import assert from "node:assert/strict";
import { test } from "node:test";
import { openCount, reputationLines } from "../../sites/compare/src/reputation.js";

const signed = (summary) => reputationLines(summary).signed;
const ok = (fields) => ({ status: "ok", ...fields });

test("signed and demo outcomes are apart, with the open count", () => {
  assert.deepEqual(
    reputationLines(ok({ count: 4, kept: 2, broken: 1, overdue: 0, demo: { count: 5, kept: 4, broken: 1 } })),
    { signed: "4 promises: 2 kept, 1 broken, 1 open", demo: "Demo data, not counted above: 5 promises, 4 kept, 1 broken" },
  );
});

test("no signed promises yet, with demo data", () => {
  assert.deepEqual(
    reputationLines(ok({ count: 0, kept: 0, broken: 0, overdue: 0, demo: { count: 5, kept: 4, broken: 1 } })),
    { signed: "No signed promises yet", demo: "Demo data, not counted above: 5 promises, 4 kept, 1 broken" },
  );
});

test("one promise and no demo data", () => {
  assert.deepEqual(reputationLines(ok({ count: 1, kept: 0, broken: 0, overdue: 0, demo: { count: 0, kept: 0, broken: 0 } })), { signed: "1 promise: 0 kept, 0 broken, 1 open", demo: null });
});

test("overdue promises are counted apart from open promises", () => {
  assert.deepEqual(
    reputationLines(ok({ count: 6, kept: 2, broken: 1, overdue: 2, demo: { count: 1, kept: 1, broken: 0 } })),
    { signed: "6 promises: 2 kept, 1 broken, 1 open, 2 overdue (no reported outcome)", demo: "Demo data, not counted above: 1 promise, 1 kept, 0 broken" },
  );
  assert.equal(openCount({ count: 6, kept: 2, broken: 1, overdue: 2 }), 1);
});

test("the open count is never negative", () => {
  assert.equal(openCount({ count: 2, kept: 2, broken: 1 }), 0);
  assert.equal(openCount({ count: 2, kept: 1, broken: 0 }), 1);
});

test("an answer of the old ledger shape gives no open count and no demo part", () => {
  assert.deepEqual(reputationLines(ok({ count: 13, kept: 7, broken: 2, demo: true })), { signed: "13 promises", demo: null });
});

test("loading and error states", () => {
  assert.equal(signed(undefined), "…");
  assert.equal(signed({ status: "loading" }), "…");
  assert.equal(signed({ status: "error" }), "Not available");
});

test("no text has a percentage", () => {
  for (const summary of [
    ok({ count: 4, kept: 2, broken: 1, overdue: 1, demo: { count: 5, kept: 4, broken: 1 } }),
    ok({ count: 100, kept: 99, broken: 1, overdue: 0, demo: { count: 0, kept: 0, broken: 0 } }),
  ]) {
    const lines = reputationLines(summary);
    assert.doesNotMatch(`${lines.signed} ${lines.demo}`, /%/);
  }
});

test("reported deliveries say that the shop reported them, apart for demo data", () => {
  const summary = {
    count: 3, kept: 2, broken: 0, overdue: 1, demo: { count: 2, kept: 2, broken: 0 },
    delivery: { on_time: 1, late: 1, demo: { on_time: 0, late: 1 } },
  };
  assert.deepEqual(reputationLines(ok(summary)), {
    signed: "3 promises: 2 kept, 0 broken, 0 open, delivery reported by the shop: 1 on time, 1 late, 1 overdue (no reported outcome)",
    demo: "Demo data, not counted above: 2 promises, 2 kept, 0 broken, delivery reported by the shop: 0 on time, 1 late",
  });
  // No report: the line says nothing about the delivery.
  const none = { ...summary, delivery: { on_time: 0, late: 0, demo: { on_time: 0, late: 0 } } };
  assert.doesNotMatch(JSON.stringify(reputationLines(ok(none))), /delivery/);
});

test("the line names the open promises whose delivery date is over", () => {
  const summary = { status: "ok", count: 5, kept: 1, broken: 0, overdue: 1, waiting: 2, demo: { count: 0, kept: 0, broken: 0 } };
  assert.equal(reputationLines(summary).signed, "5 promises: 1 kept, 0 broken, 3 open, 1 overdue (no reported outcome), 2 of the open ones past the delivery date");
});
