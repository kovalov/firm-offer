// Read the whole hash chain of the public ledger and check it in the browser.

import { verifyChain, verifyCheckpoint } from "./shared/ledger-chain.js";

const ORIGIN = "{{origin:api}}";
const PAGE = 500;

async function readJson(path) {
  const response = await fetch(new URL(path, ORIGIN), { cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`The ledger answered ${response.status}.`);
  return response.json();
}

/** Read every entry of the ledger, from entry 1. */
export async function readEntries() {
  const entries = [];
  for (;;) {
    const page = await readJson(`/ledger/entries?after=${entries.length}&limit=${PAGE}`);
    entries.push(...page.entries);
    if (page.entries.length < PAGE) return entries;
  }
}

/**
 * Check the entries: compute each hash again, then compare the chain with the checkpoint that
 * the ledger signed. Return { ok: true, size, head, signed } or { ok: false, reason }.
 * signed is false when the ledger gave no checkpoint.
 */
export async function checkEntries(entries) {
  const chain = await verifyChain(entries);
  if (!chain.ok) return { ok: false, reason: `entry ${chain.seq} does not match (${chain.reason})` };
  let checkpoint;
  let keys;
  try {
    [checkpoint, keys] = await Promise.all([readJson("/ledger/checkpoint"), readJson("/ledger/key")]);
  } catch {
    return { ...chain, signed: false };
  }
  const result = await verifyCheckpoint(checkpoint, keys);
  if (!result.ok) return { ok: false, reason: `the signature of the ledger is not valid (${result.reason})` };
  const { size, head } = result.statement;
  // A new entry can come between the two reads. Then the checkpoint is longer than the list.
  if (size < chain.size) return { ok: false, reason: "the signed size is smaller than the list" };
  if (size === chain.size && head !== chain.head) return { ok: false, reason: "the signed head is different" };
  return { ...chain, signed: size === chain.size };
}
