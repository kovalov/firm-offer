#!/usr/bin/env node
// Check the public promise ledger of Firm Offer.
//
// Usage:
//   node scripts/verify-ledger.mjs [api-base] [--key <file>] [--save <file>] [--since <file>]
//
//   api-base  The site that serves /ledger/*. The default is https://firm-offer.pages.dev.
//   --key     A JWK Set with the ledger's public key. The default is worker/ledger-key.json,
//             when that file exists. The key of the ledger must be this key.
//   --save    Write the signed checkpoint to this file. Keep it: a later run with --since
//             finds out if the ledger changed an entry that this checkpoint covers.
//   --since   A checkpoint that an earlier run saved. The chain must still start with the
//             entries that it covers.
//   --demo-items  The demo items, "<shop origin>#<item id>" separated by commas. The default
//             is DEMO_ITEMS in worker/wrangler.toml. A signed promise that the chain marks as
//             demo must be for one of these items: the demo label must not hide a real promise.
//             Each stock change (demo_stock_change) must be for one of these items too.
//
// The script:
//   1. gets the ledger key and compares it with the pinned key;
//   2. checks the signature of the checkpoint (GET /ledger/checkpoint);
//   3. gets every chain entry (GET /ledger/entries), computes each hash again and checks the
//      order, the links and that each outcome and each delivery belongs to an earlier promise of
//      the same shop, and that the outcomes of a promise follow the rules of the ledger (for
//      example, a signed "broken" is final);
//   4. checks that the checkpoint names the hash of the entry at its size, and that it covers
//      every entry: nobody could prove a later change of an entry that no checkpoint covers;
//   5. replays the chain for each shop and compares it with GET /ledger/promises: so an
//      outcome, or its source, that changes in the database but not in the chain is found too. "On time" and
//      "late" are in no entry: the script compares the promised date with the reported date;
//   6. with --since, checks the old checkpoint against the current chain.
//
// The last line of the output is "OK: <size> entries, head <hash>" (exit code 0) or
// "FAIL: <reason>" (exit code 1).
//
// What the script cannot find: a false delivery date (the shop reports it, and nobody else
// confirms it), a mark of the watchdog that came too early, a change that the operator made before anybody saved a checkpoint, and a
// promise of a shop that has no entry in the chain. It compares each promise only for the 50 newest promises of a shop (the API gives no more), and the counts
// for all of them. The reads are not one snapshot: when the comparison fails or the checkpoint
// does not cover the last entries, the script reads everything again once, because a new
// record between two reads can cause it.

import { access, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GENESIS, replayChain, verifyChain, verifyCheckpoint } from "../shared/ledger-chain.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_BASE = "https://firm-offer.pages.dev";
const DEFAULT_KEY_FILE = path.join(ROOT, "worker/ledger-key.json");
const WRANGLER_FILE = path.join(ROOT, "worker/wrangler.toml");
const PAGE = 500;
const TIMEOUT_MS = 15_000;
// Several new records can come together: wait before the second read.
const SECOND_READ_MS = 2_000;

class Failure extends Error {}

function fail(reason) {
  throw new Failure(reason);
}

function parseArgs(argv) {
  const options = { base: DEFAULT_BASE, key: null, save: null, since: null, "demo-items": null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--key" || arg === "--save" || arg === "--since" || arg === "--demo-items") {
      const value = argv[index + 1];
      if (!value) fail(`usage: ${arg} needs a file`);
      options[arg.slice(2)] = value;
      index += 1;
    } else if (arg.startsWith("--")) {
      fail(`usage: unknown option ${arg}`);
    } else {
      options.base = arg.replace(/\/$/, "");
    }
  }
  return options;
}

async function getJson(base, route) {
  let response;
  try {
    response = await fetch(new URL(route, `${base}/`), { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: "application/json" } });
  } catch (error) {
    fail(`unreachable: ${base}${route} (${error?.cause?.code ?? error?.message ?? error})`);
  }
  if (!response.ok) fail(`status ${response.status} from ${route}`);
  return response.json();
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

// The served key set must have exactly the pinned keys: the same kid, curve and x for each.
function sameKeys(served, pinned) {
  const text = (set) =>
    JSON.stringify((Array.isArray(set?.keys) ? set.keys : []).map((key) => [key?.kid, key?.kty, key?.crv, key?.x]).sort());
  return Array.isArray(pinned?.keys) && pinned.keys.length > 0 && text(served) === text(pinned);
}

// The fields of a promise in GET /ledger/promises that the chain entry of the promise also has.
const PROMISE_FIELDS = ["item", "price", "delivery_date", "issued_at", "expires_at", "recorded_at", "demo"];

// A ledger from before the delivery reports gives no delivery. This counts as "no report", so it
// matches only a chain that has none.
const NO_DELIVERY = { on_time: 0, late: 0, demo: { on_time: 0, late: 0 } };

async function allEntries(base) {
  const entries = [];
  let after = 0;
  for (;;) {
    const page = await getJson(base, `/ledger/entries?after=${after}&limit=${PAGE}`);
    entries.push(...page.entries);
    if (page.next === null) return entries;
    after = page.next;
  }
}

async function demoItems(option) {
  let text = option;
  if (text === null) {
    const toml = await readFile(WRANGLER_FILE, "utf8");
    text = toml.match(/^DEMO_ITEMS\s*=\s*"([^"]*)"/m)?.[1] ?? "";
  }
  return new Set(text.split(",").map((item) => item.trim()).filter(Boolean));
}

function headAt(entries, size) {
  return size === 0 ? GENESIS : entries[size - 1]?.hash;
}

async function main(argv) {
  const options = parseArgs(argv);
  const { base } = options;

  // 1. The key. With a pinned key, every signature check below uses the pinned key.
  const served = await getJson(base, "/ledger/key");
  let keys = served;
  const keyFile = options.key ?? ((await exists(DEFAULT_KEY_FILE)) ? DEFAULT_KEY_FILE : null);
  if (keyFile) {
    const pinned = JSON.parse(await readFile(keyFile, "utf8"));
    if (!sameKeys(served, pinned)) fail("key_mismatch");
    keys = pinned;
    console.log(`Key: the same as ${path.relative(process.cwd(), keyFile) || keyFile}.`);
  } else {
    console.log("Key: no pinned key file. The check trusts the key that the ledger gives.");
  }

  // 2. The checkpoint.
  const checkpoint = await getJson(base, "/ledger/checkpoint");
  const signed = await verifyCheckpoint(checkpoint, keys);
  if (!signed.ok) fail(`checkpoint ${signed.reason}`);
  const { size, head } = signed.statement;
  console.log(`Checkpoint: ${size} entries, signed at ${signed.statement.issued_at}.`);

  // 3. The chain.
  const entries = await allEntries(base);
  const chain = await verifyChain(entries);
  if (!chain.ok) fail(`${chain.reason} at seq ${chain.seq}`);
  console.log(`Chain: ${entries.length} entries, each hash computed again.`);

  // A signed promise with the demo label must be for a listed demo item.
  const listed = await demoItems(options["demo-items"]);
  for (const { seq, body } of entries) {
    if (body.type === "promise" && body.demo === true && body.signed_sha256 !== null && !listed.has(`${body.shop}#${body.item?.id}`)) {
      fail(`unlisted_demo at seq ${seq}`);
    }
    if (body.type === "demo_stock_change" && !listed.has(`${body.shop}#${body.item_id}`)) fail(`unlisted_demo at seq ${seq}`);
  }

  // 4. The checkpoint names the hash at its size.
  if (size > entries.length || headAt(entries, size) !== head) fail("checkpoint_mismatch");
  if (size < entries.length) fail(`checkpoint_behind (it covers ${size} of ${entries.length} entries)`);

  // 5. The chain and the promises API tell the same.
  const shops = replayChain(entries);
  const bodies = new Map(entries.filter((entry) => entry.body.type === "promise").map((entry) => [entry.body.promise_id, entry.body]));
  for (const [shop, replay] of shops) {
    const answer = await getJson(base, `/ledger/promises?shop=${encodeURIComponent(shop)}`);
    const counts = (value) => JSON.stringify([value.count, value.kept, value.broken, value.overdue, value.demo, value.delivery ?? NO_DELIVERY]);
    // The API gives the latest promises, newest first, at most MAX_PROMISES (50).
    const ids = answer.promises.map((promise) => promise.id);
    const expectedIds = [...replay.outcomes.keys()].sort((a, b) => b - a).slice(0, 50);
    const promisesMatch =
      JSON.stringify(ids) === JSON.stringify(expectedIds) &&
      answer.promises.every((promise) => {
        const body = bodies.get(promise.id);
        return (
          replay.outcomes.get(promise.id) === promise.outcome &&
          replay.sources.get(promise.id) === promise.outcome_source &&
          JSON.stringify(replay.deliveries.get(promise.id)) === JSON.stringify(promise.delivery ?? null) &&
          PROMISE_FIELDS.every((field) => JSON.stringify(body[field]) === JSON.stringify(promise[field]))
        );
      });
    if (counts(answer) !== counts(replay) || !promisesMatch) fail(`api_mismatch for ${shop}`);
  }
  const reported = [...shops.values()].flatMap((shop) => [...shop.deliveries.values()]).filter(Boolean);
  const late = reported.filter((delivery) => delivery.result === "late").length;
  console.log(`Deliveries: ${reported.length} reported by the shops, ${reported.length - late} on time and ${late} late by the signed dates.`);
  console.log(`Promises API: the same counts, outcomes, sources and deliveries as the chain for ${shops.size} shop(s).`);

  // 6. An older checkpoint.
  if (options.since) {
    const old = JSON.parse(await readFile(options.since, "utf8"));
    const oldSigned = await verifyCheckpoint(old, keys);
    if (!oldSigned.ok) fail(`since checkpoint ${oldSigned.reason}`);
    const oldSize = oldSigned.statement.size;
    if (oldSize > entries.length || headAt(entries, oldSize) !== oldSigned.statement.head) fail(`since_mismatch at seq ${oldSize}`);
    console.log(`Since: the chain still starts with the ${oldSize} entries of the saved checkpoint.`);
  }

  if (options.save) await writeFile(options.save, `${JSON.stringify(checkpoint, null, 2)}\n`);
  console.log(`OK: ${entries.length} entries, head ${head}`);
}

async function run(argv) {
  try {
    await main(argv);
  } catch (error) {
    if (!(error instanceof Failure) || !/^(api_mismatch|checkpoint_behind)/.test(error.message)) throw error;
    console.log(`${error.message}: reading the ledger again once.`);
    await new Promise((resolve) => setTimeout(resolve, SECOND_READ_MS));
    await main(argv);
  }
}

run(process.argv.slice(2)).catch((error) => {
  console.log(`FAIL: ${error instanceof Failure ? error.message : `error ${error?.message ?? error}`}`);
  process.exitCode = 1;
});
