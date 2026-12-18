// The ledger watchdog. A Cron Trigger runs it (the scheduled handler in index.js).
//
// It finds signed promises that have no outcome and whose delivery date ended in every time
// zone (watchdog-rule.js). For each one, it sets the outcome "overdue_unknown" with the
// source "watchdog": the delivery date passed and no answer proves the outcome. It does not
// change a row by itself. appendOutcome (ledger-chain-store.js) changes the row and adds a
// chain entry in one transaction, so the mark is in the hash chain with its time. A signed
// answer of the shop can replace the mark later. Demo records of the operator never change.
//
// The mark is not "broken": the ledger has no proof that the shop broke the promise. Nobody
// reports a delivery in the contest, so most real promises get this mark after their date.

import { appendOutcome } from "./ledger-chain-store.js";
import { WATCHDOG_BATCH, overdueCutoffDate } from "./watchdog-rule.js";

function log(event, fields = {}) {
  console.log(JSON.stringify({ event, ...fields }));
}

/**
 * Run the watchdog once.
 *
 * :param env: The Worker environment with DB.
 * :param nowMs: The time of the run as milliseconds since the epoch (controller.scheduledTime).
 * :returns: { scanned, marked }. After an error it logs watchdog_error and returns the marks that it made.
 */
export async function runWatchdog(env, nowMs) {
  const runAt = new Date(nowMs).toISOString();
  let scanned = 0;
  let marked = 0;
  try {
    const { results } = await env.DB.prepare(
      `SELECT id FROM promises
       WHERE demo = 0 AND outcome IS NULL AND json_extract(statement, '$.delivery_date') <= ?1
       ORDER BY id LIMIT ?2`,
    )
      .bind(overdueCutoffDate(nowMs), WATCHDOG_BATCH)
      .all();
    scanned = results.length;
    for (const { id } of results) {
      // A failed mark stops the run: its retries used queries, and the D1 limit for one
      // invocation must hold. The next run starts again with the oldest promise.
      try {
        const { changed } = await appendOutcome(env, { promiseId: id, outcome: "overdue_unknown", source: "watchdog" });
        if (changed) marked += 1;
      } catch (error) {
        log("watchdog_mark_failed", { id, message: String(error?.message ?? error) });
        break;
      }
    }
  } catch (error) {
    log("watchdog_error", { message: String(error?.message ?? error) });
  }
  try {
    await env.DB.prepare(
      `INSERT INTO watchdog_runs (id, last_run_at, last_marked) VALUES (1, ?1, ?2)
       ON CONFLICT (id) DO UPDATE SET last_run_at = excluded.last_run_at, last_marked = excluded.last_marked`,
    )
      .bind(runAt, marked)
      .run();
  } catch (error) {
    log("watchdog_error", { message: String(error?.message ?? error) });
  }
  log("watchdog_run", { run_at: runAt, scanned, marked });
  return { scanned, marked };
}
