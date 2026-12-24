// The hash chain of the promise ledger in D1 (table ledger_entries, migration 0003).
//
// Each change of the ledger is written in one D1 batch, which is one transaction: the
// change of the promises table and the chain entry for it. The entry gets the next seq
// explicitly. When another request added an entry first, the insert fails on the primary
// key, the whole batch rolls back, and the writer tries again with the new head of the
// chain (at most MAX_ATTEMPTS times).
//
// The body of an entry is the public data of the change (shared/ledger-chain.js has the
// hash rule). It has no ref, no signature and no city. Hashes in a body always have a shop
// signature in their input, so nobody can find a ref or a city from them by trial.

import { canonicalJson } from "../../shared/canonical-json.js";
import { GENESIS, entryHash, envelopeSha256, signedSha256 } from "../../shared/ledger-chain.js";

const MAX_ATTEMPTS = 5;

function log(event, fields = {}) {
  console.log(JSON.stringify({ event, ...fields }));
}

function isConflict(error) {
  return /UNIQUE constraint failed|PRIMARY KEY/i.test(String(error?.message ?? error));
}

/**
 * Return the head of the chain: { seq, hash }, or { seq: 0, hash: GENESIS } for an empty chain.
 */
export async function chainHead(env) {
  const row = await env.DB.prepare("SELECT seq, hash FROM ledger_entries ORDER BY seq DESC LIMIT 1").first();
  return row ? { seq: row.seq, hash: row.hash } : { seq: 0, hash: GENESIS };
}

/**
 * Make the body of a promise entry from a row of the promises table.
 */
export async function promiseBody(seq, row) {
  const statement = JSON.parse(row.statement);
  return {
    type: "promise",
    seq,
    promise_id: row.id,
    shop: row.shop,
    demo: row.demo === 1,
    item: statement.item,
    price: statement.price,
    delivery_date: statement.delivery_date,
    issued_at: statement.issued_at,
    expires_at: statement.expires_at,
    recorded_at: row.recorded_at,
    signed_sha256: await signedSha256(row.signature, statement),
  };
}

function outcomeBody(seq, { promiseId, shop, outcome, source, answeredAt, evidenceSha256, recordedAt }) {
  return {
    type: "outcome",
    seq,
    promise_id: promiseId,
    shop,
    outcome,
    source,
    answered_at: answeredAt,
    evidence_sha256: evidenceSha256,
    recorded_at: recordedAt,
  };
}

function insertEntry(env, seq, body, hash, createdAt) {
  return env.DB.prepare("INSERT INTO ledger_entries (seq, body, hash, created_at) VALUES (?1, ?2, ?3, ?4)").bind(
    seq,
    canonicalJson(body),
    hash,
    createdAt,
  );
}

/**
 * Add chain entries for the rows that have no promise entry, in id order. Such rows exist
 * after migration 0003 (the rows from before the chain) and when an older Worker recorded a
 * promise during a deploy. A row with an outcome gets its outcome entry right after its
 * promise entry. When another request adds entries at the same time, this one stops: the
 * next call finds what is still missing.
 */
export async function ensureChain(env) {
  // Read the head first. When another request adds the same entries after this read, the
  // batch below fails on the seq of the head, so no promise gets two entries. The unique
  // index ledger_promise_entry (migration 0003) refuses a second promise entry in any case.
  const head = await chainHead(env);
  const { results } = await env.DB.prepare(
    `SELECT id, shop, statement, signature, recorded_at, demo, outcome, outcome_source, outcome_at, outcome_evidence
     FROM promises
     WHERE id NOT IN (SELECT json_extract(body, '$.promise_id') FROM ledger_entries WHERE json_extract(body, '$.type') = 'promise')
     ORDER BY id`,
  ).all();
  if (results.length === 0) return;
  const now = new Date().toISOString();
  const statements = [];
  let { seq, hash } = head;
  for (const row of results) {
    seq += 1;
    const body = await promiseBody(seq, row);
    hash = await entryHash(hash, body);
    statements.push(insertEntry(env, seq, body, hash, now));
    if (row.outcome !== null) {
      seq += 1;
      const outcome = outcomeBody(seq, {
        promiseId: row.id,
        shop: row.shop,
        outcome: row.outcome,
        source: row.outcome_source ?? (row.signature === "" ? "demo" : "signed_answer"),
        answeredAt: row.outcome_at ?? null,
        evidenceSha256: row.outcome_evidence ? await envelopeSha256(JSON.parse(row.outcome_evidence)) : null,
        recordedAt: row.recorded_at,
      });
      hash = await entryHash(hash, outcome);
      statements.push(insertEntry(env, seq, outcome, hash, now));
      statements.push(env.DB.prepare("UPDATE promises SET outcome_seq = ?1 WHERE id = ?2").bind(seq, row.id));
    }
  }
  try {
    await env.DB.batch(statements);
    log("ledger_chain_filled", { from: head.seq + 1, to: seq });
  } catch (error) {
    if (!isConflict(error)) throw error;
  }
}

/**
 * Record a verified promise and its chain entry.
 *
 * :param row: { shop, ref, statement (object), signature, recordedAt, demo }. demo is true for
 *   a promise of a demo item (DEMO_ITEMS in ledger.js).
 * :returns: { id, duplicate: false }, or { id, duplicate: true, statement } when the shop and ref are
 *   already recorded. statement is the recorded one, which can differ from row.statement: a
 *   shop can sign the same ref again.
 */
export async function appendPromise(env, row) {
  await ensureChain(env);
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const existing = await env.DB.prepare("SELECT id, statement FROM promises WHERE shop = ?1 AND ref = ?2").bind(row.shop, row.ref).first();
    if (existing) return { id: existing.id, duplicate: true, statement: JSON.parse(existing.statement) };
    const head = await chainHead(env);
    const { next } = await env.DB.prepare("SELECT COALESCE(MAX(id), 0) + 1 AS next FROM promises").first();
    const stored = {
      id: next,
      shop: row.shop,
      statement: JSON.stringify(row.statement),
      signature: row.signature,
      recorded_at: row.recordedAt,
      demo: row.demo ? 1 : 0,
    };
    const seq = head.seq + 1;
    const body = await promiseBody(seq, stored);
    const hash = await entryHash(head.hash, body);
    try {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO promises (id, shop, ref, statement, signature, recorded_at, demo) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        ).bind(next, row.shop, row.ref, stored.statement, row.signature, row.recordedAt, stored.demo),
        insertEntry(env, seq, body, hash, row.recordedAt),
      ]);
      return { id: next, duplicate: false };
    } catch (error) {
      if (!isConflict(error)) throw error;
    }
  }
  throw new Error(`No free chain position after ${MAX_ATTEMPTS} attempts.`);
}

/**
 * Decide if a new outcome replaces the current outcome of a promise.
 * - A record that the operator added (no signature) gets no new outcome.
 * - The watchdog sets an outcome only where there is none, not on a demo promise, and not after
 *   the shop reported the delivery.
 * - A signed answer replaces no outcome and an outcome of the watchdog.
 * - A signed "broken" is final. The shop sets answered_at itself, so a signed answer with an
 *   earlier time must not erase a refusal that the shop signed.
 * - A signed "broken" with an earlier answered_at replaces a signed "kept": the answer with
 *   the earliest time decides, also when it comes later.
 */
export function replaces(row, { outcome, source, at }) {
  if (row.signature === "") return false;
  if (source === "watchdog") return row.outcome === null && row.demo !== 1 && !row.delivered_on;
  if (source !== "signed_answer") return false;
  if (row.outcome === null) return true;
  if (row.outcome_source !== "signed_answer") return true;
  if (row.outcome === "broken") return false;
  return outcome === "broken" && Date.parse(at) < Date.parse(row.outcome_at);
}

/**
 * Set the outcome of a promise and add its chain entry, in one transaction. The POST of a
 * signed answer and the watchdog both use this function.
 *
 * :param promiseId: The id of the promise.
 * :param outcome: "kept", "broken" or "overdue_unknown".
 * :param source: "signed_answer" or "watchdog".
 * :param at: The time of the evidence as an ISO time (answered_at of the answer), or null.
 * :param evidence: The signed answer envelope, or null. The ledger keeps it and publishes only its hash.
 * :returns: { changed, outcome }: the outcome after the call.
 */
export async function appendOutcome(env, { promiseId, outcome, source, at = null, evidence = null }) {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    // The promise must have its entry before its outcome gets one.
    await ensureChain(env);
    const row = await env.DB.prepare(
      "SELECT id, shop, signature, demo, outcome, outcome_source, outcome_at, outcome_seq, delivered_on FROM promises WHERE id = ?1",
    )
      .bind(promiseId)
      .first();
    if (!row) throw new Error(`No promise ${promiseId}.`);
    if (!replaces(row, { outcome, source, at })) return { changed: false, outcome: row.outcome };
    const head = await chainHead(env);
    const seq = head.seq + 1;
    const recordedAt = new Date().toISOString();
    const body = outcomeBody(seq, {
      promiseId,
      shop: row.shop,
      outcome,
      source,
      answeredAt: at,
      evidenceSha256: evidence ? await envelopeSha256(evidence) : null,
      recordedAt,
    });
    const hash = await entryHash(head.hash, body);
    let results;
    try {
      // The UPDATE changes the row only when outcome_seq is still as read and the promise has
      // its chain entry. A delivery that came after the read stops the mark of the watchdog.
      // The entry is added only when the row has the new outcome_seq, so a lost race adds no
      // entry.
      results = await env.DB.batch([
        env.DB.prepare(
          `UPDATE promises SET outcome = ?1, outcome_source = ?2, outcome_at = ?3, outcome_evidence = ?4, outcome_seq = ?5
           WHERE id = ?6 AND outcome_seq IS ?7 AND (?2 <> 'watchdog' OR delivered_on IS NULL)
             AND EXISTS (SELECT 1 FROM ledger_entries
                         WHERE json_extract(body, '$.type') = 'promise' AND json_extract(body, '$.promise_id') = ?6)`,
        ).bind(outcome, source, at, evidence ? JSON.stringify(evidence) : null, seq, promiseId, row.outcome_seq),
        env.DB.prepare(
          `INSERT INTO ledger_entries (seq, body, hash, created_at)
           SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM promises WHERE id = ?5 AND outcome_seq = ?1)`,
        ).bind(seq, canonicalJson(body), hash, recordedAt, promiseId),
      ]);
    } catch (error) {
      if (!isConflict(error)) throw error;
      continue;
    }
    if (results[1].meta.changes === 1) {
      log("ledger_outcome_recorded", { id: promiseId, outcome, source, seq });
      return { changed: true, outcome };
    }
  }
  throw new Error(`No free chain position after ${MAX_ATTEMPTS} attempts.`);
}

/**
 * Record the shop's verified report of a delivery and add its chain entry, in one transaction.
 * The first report is final. The stock outcome of the promise does not change.
 *
 * :param promiseId: The id of the promise.
 * :param report: The shop's signed report as an envelope { statement, signature, kid }. The
 *   ledger keeps it and publishes only its hash.
 * :returns: { changed, seq, deliveredOn }: the report that the ledger has after the call.
 */
export async function appendDelivery(env, { promiseId, report }) {
  const { statement } = report;
  const evidence = await envelopeSha256(report);
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    // The promise must have its entry before its delivery gets one.
    await ensureChain(env);
    const row = await env.DB.prepare("SELECT shop, delivered_on, delivery_seq FROM promises WHERE id = ?1").bind(promiseId).first();
    if (!row) throw new Error(`No promise ${promiseId}.`);
    if (row.delivery_seq !== null) return { changed: false, seq: row.delivery_seq, deliveredOn: row.delivered_on };
    const head = await chainHead(env);
    const seq = head.seq + 1;
    const recordedAt = new Date().toISOString();
    const body = {
      type: "delivery",
      seq,
      promise_id: promiseId,
      shop: row.shop,
      delivered_on: statement.delivered_on,
      source: statement.source,
      reported_at: statement.reported_at,
      evidence_sha256: evidence,
      recorded_at: recordedAt,
    };
    const hash = await entryHash(head.hash, body);
    let results;
    try {
      // As in appendOutcome: a lost race changes no row and adds no entry.
      results = await env.DB.batch([
        env.DB.prepare(
          `UPDATE promises SET delivered_on = ?1, delivery_source = ?2, delivery_reported_at = ?3, delivery_evidence = ?4, delivery_seq = ?5
           WHERE id = ?6 AND delivery_seq IS NULL
             AND EXISTS (SELECT 1 FROM ledger_entries
                         WHERE json_extract(body, '$.type') = 'promise' AND json_extract(body, '$.promise_id') = ?6)`,
        ).bind(statement.delivered_on, statement.source, statement.reported_at, JSON.stringify(report), seq, promiseId),
        env.DB.prepare(
          `INSERT INTO ledger_entries (seq, body, hash, created_at)
           SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM promises WHERE id = ?5 AND delivery_seq = ?1)`,
        ).bind(seq, canonicalJson(body), hash, recordedAt, promiseId),
      ]);
    } catch (error) {
      if (!isConflict(error)) throw error;
      continue;
    }
    if (results[1].meta.changes === 1) {
      log("ledger_delivery_recorded", { id: promiseId, source: statement.source, seq });
      return { changed: true, seq, deliveredOn: statement.delivered_on };
    }
  }
  throw new Error(`No free chain position after ${MAX_ATTEMPTS} attempts.`);
}

/**
 * Add a verified stock change of a demo item to the chain (type demo_stock_change). It belongs
 * to no promise and changes no count.
 *
 * :param change: The shop's signed change as an envelope { statement, signature, kid }.
 * :returns: { seq, duplicate }. duplicate is true when the chain already has this signed change.
 */
export async function appendStockChange(env, change) {
  const { statement } = change;
  const evidence = await envelopeSha256(change);
  await ensureChain(env);
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    // Read the head first. Another write after this read makes the insert fail, so the check
    // for a duplicate below is still true when the insert succeeds.
    const head = await chainHead(env);
    const existing = await env.DB.prepare(
      `SELECT seq FROM ledger_entries
       WHERE json_extract(body, '$.type') = 'demo_stock_change' AND json_extract(body, '$.evidence_sha256') = ?1`,
    )
      .bind(evidence)
      .first();
    if (existing) return { seq: existing.seq, duplicate: true };
    const recordedAt = new Date().toISOString();
    const body = {
      type: "demo_stock_change",
      seq: head.seq + 1,
      shop: statement.shop,
      item_id: statement.item_id,
      stock: statement.stock,
      source: statement.source,
      changed_at: statement.changed_at,
      evidence_sha256: evidence,
      recorded_at: recordedAt,
    };
    try {
      await insertEntry(env, body.seq, body, await entryHash(head.hash, body), recordedAt).run();
      log("ledger_stock_change_recorded", { shop: body.shop, stock: body.stock, seq: body.seq });
      return { seq: body.seq, duplicate: false };
    } catch (error) {
      if (!isConflict(error)) throw error;
    }
  }
  throw new Error(`No free chain position after ${MAX_ATTEMPTS} attempts.`);
}

/**
 * Read chain entries after a seq. Return { entries: [{ seq, hash, body }], next }.
 * next is the seq to give as "after" for the next page, or null after the last page.
 */
export async function readEntries(env, after, limit) {
  await ensureChain(env);
  const { results } = await env.DB.prepare("SELECT seq, body, hash FROM ledger_entries WHERE seq > ?1 ORDER BY seq LIMIT ?2")
    .bind(after, limit)
    .all();
  const entries = results.map((row) => ({ seq: row.seq, hash: row.hash, body: JSON.parse(row.body) }));
  return { entries, next: entries.length === limit ? entries[entries.length - 1].seq : null };
}
