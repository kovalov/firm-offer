// Unit tests for the overdue rule of the ledger watchdog (worker/src/watchdog-rule.js).

import assert from "node:assert/strict";
import { test } from "node:test";
import * as fc from "fast-check";
import { OVERDUE_GRACE_MS, WATCHDOG_BATCH, isOverdue, overdueCutoffDate } from "../../worker/src/watchdog-rule.js";

const DAY_MS = 24 * 60 * 60 * 1000;

// Calendar dates from 2020 to 2035 as YYYY-MM-DD.
const dates = fc
  .integer({ min: Date.UTC(2020, 0, 1) / DAY_MS, max: Date.UTC(2035, 11, 31) / DAY_MS })
  .map((day) => new Date(day * DAY_MS).toISOString().slice(0, 10));

test("the grace is 36 hours: the end of the date in UTC-12", () => {
  assert.equal(OVERDUE_GRACE_MS, 36 * 60 * 60 * 1000);
});

test("a run marks at most 6 promises, below the D1 limit of 50 queries on the Free plan", () => {
  assert.equal(WATCHDOG_BATCH, 6);
});

test("a date is overdue at 12:00 UTC on the next day and not 1 ms before", () => {
  const boundary = Date.parse("2026-12-21T12:00:00.000Z");
  assert.equal(isOverdue("2026-12-20", boundary), true);
  assert.equal(isOverdue("2026-12-20", boundary - 1), false);
});

test("a date is not overdue soon after midnight UTC of the next day", () => {
  assert.equal(isOverdue("2026-12-20", Date.parse("2026-12-21T00:30:00Z")), false);
});

test("the cutoff date follows the 12:00 UTC boundary", () => {
  assert.equal(overdueCutoffDate(Date.parse("2026-12-21T12:00:00.000Z")), "2026-12-20");
  assert.equal(overdueCutoffDate(Date.parse("2026-12-21T11:59:59.999Z")), "2026-12-19");
});

test("a text that is not a calendar date is never overdue", () => {
  const now = Date.parse("2030-01-01T00:00:00Z");
  for (const text of ["2026-13-01", "2026-02-30", "", "2026-1-1", "2026-12-20T00:00:00Z", null, undefined, 20261220]) {
    assert.equal(isOverdue(text, now), false, String(text));
  }
});

test("property: isOverdue agrees with the cutoff date", () => {
  fc.assert(
    fc.property(dates, dates, fc.integer({ min: 0, max: DAY_MS - 1 }), (date, day, offset) => {
      const now = Date.parse(`${day}T00:00:00Z`) + offset;
      return isOverdue(date, now) === date <= overdueCutoffDate(now);
    }),
  );
});

test("property: an overdue date stays overdue later", () => {
  fc.assert(
    fc.property(dates, fc.integer({ min: 0, max: 3 * DAY_MS }), fc.integer({ min: 0, max: 30 * DAY_MS }), (date, offset, later) => {
      const now = Date.parse(`${date}T00:00:00Z`) + offset;
      return !isOverdue(date, now) || isOverdue(date, now + later);
    }),
  );
});
