// The ledger watchdog. A Cron Trigger runs it (the scheduled handler in index.js).
//
// It finds signed promises that have no outcome and no report of the delivery, and whose
// delivery date ended in every time zone (watchdog-rule.js). For each one, it sets the outcome "overdue_unknown" with the
// source "watchdog": the delivery date passed and no answer proves the outcome. It does not
// change a row by itself. appendOutcome (ledger-chain-store.js) changes the row and adds a
// chain entry in one transaction, so the mark is in the hash chain with its time. A signed
// answer of the shop can replace the mark later. Demo records of the operator never change.
//
// Each run takes the oldest promise of all shops, so no promise waits without an end. The other
// places go to the shops in turn: they move to the next shops each hour, whatever a shop does. So
// a shop with many promises does not delay the marks of another shop. Many shops together can
// still make a queue. The ledger answer has the number of promises of the shop that wait (watchdog.waiting).
//
// The mark is not "broken": the ledger has no proof that the shop broke the promise. In the
// contest a delivery is reported only for the demo item, so most other promises get this mark
// after their date. A report that comes after the mark takes the promise out of the overdue count.

import { appendOutcome } from "./ledger-chain-store.js";
import { WATCHDOG_BATCH, overdueCutoffDate } from "./watchdog-rule.js";

const HOUR_MS = 60 * 60 * 1000;

function log(event, fields = {}) {
  console.log(JSON.stringify({ event, ...fields }));
}

/**
 * Run the watchdog once.
 *
 * A mark that fails does not stop the run: the next promise can still get its mark, so one
 * promise that always fails cannot block the others. The run writes its time to
 * watchdog_runs only when it ended without an error. So last_run_at in the ledger answer
 * is the time of the last good run, and a watchdog that fails does not look healthy.
 *
 * :param env: The Worker environment with DB.
 * :param nowMs: The time of the run as milliseconds since the epoch (controller.scheduledTime).
 * :returns: { scanned, marked, failed }.
 */
export async function runWatchdog(env, nowMs) {
  const runAt = new Date(nowMs).toISOString();
  let scanned = 0;
  let marked = 0;
  let failed = 0;
  try {
    const { results } = await env.DB.prepare(
      `WITH waiting AS (
         SELECT id, ROW_NUMBER() OVER (PARTITION BY shop ORDER BY id) AS turn, DENSE_RANK() OVER (ORDER BY shop) AS place
         FROM promises
         WHERE demo = 0 AND outcome IS NULL AND delivered_on IS NULL AND json_extract(statement, '$.delivery_date') <= ?1
       )
       SELECT id FROM waiting, (SELECT MIN(id) AS oldest, MAX(place) AS shops FROM waiting)
       ORDER BY id = oldest DESC, turn, (place + shops - ?3 % shops) % shops
       LIMIT ?2`,
    )
      .bind(overdueCutoffDate(nowMs), WATCHDOG_BATCH, Math.floor(nowMs / HOUR_MS) * (WATCHDOG_BATCH - 1))
      .all();
    scanned = results.length;
    for (const { id } of results) {
      try {
        const { changed } = await appendOutcome(env, { promiseId: id, outcome: "overdue_unknown", source: "watchdog" });
        if (changed) marked += 1;
      } catch (error) {
        failed += 1;
        log("watchdog_mark_failed", { id, message: String(error?.message ?? error) });
      }
    }
    if (failed === 0) {
      await env.DB.prepare(
        `INSERT INTO watchdog_runs (id, last_run_at, last_marked) VALUES (1, ?1, ?2)
         ON CONFLICT (id) DO UPDATE SET last_run_at = excluded.last_run_at, last_marked = excluded.last_marked`,
      )
        .bind(runAt, marked)
        .run();
    }
  } catch (error) {
    failed += 1;
    log("watchdog_error", { message: String(error?.message ?? error) });
  }
  log("watchdog_run", { run_at: runAt, scanned, marked, failed });
  return { scanned, marked, failed };
}
