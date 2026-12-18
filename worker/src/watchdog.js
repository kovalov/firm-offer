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
 * :returns: { scanned, marked }. After an error it logs watchdog_error and returns { scanned: 0, marked: 0 }.
 */
export async function runWatchdog(env, nowMs) {
  try {
    const { results } = await env.DB.prepare(
      `SELECT id FROM promises
       WHERE demo = 0 AND outcome IS NULL AND json_extract(statement, '$.delivery_date') <= ?1
       ORDER BY id LIMIT ?2`,
    )
      .bind(overdueCutoffDate(nowMs), WATCHDOG_BATCH)
      .all();
    let marked = 0;
    for (const { id } of results) {
      const { changed } = await appendOutcome(env, { promiseId: id, outcome: "overdue_unknown", source: "watchdog" });
      if (changed) marked += 1;
    }
    const runAt = new Date(nowMs).toISOString();
    await env.DB.prepare(
      `INSERT INTO watchdog_runs (id, last_run_at, last_marked) VALUES (1, ?1, ?2)
       ON CONFLICT (id) DO UPDATE SET last_run_at = excluded.last_run_at, last_marked = excluded.last_marked`,
    )
      .bind(runAt, marked)
      .run();
    log("watchdog_run", { run_at: runAt, scanned: results.length, marked });
    return { scanned: results.length, marked };
  } catch (error) {
    log("watchdog_error", { message: String(error?.message ?? error) });
    return { scanned: 0, marked: 0 };
  }
}
