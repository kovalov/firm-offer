#!/usr/bin/env node
// Save the signed checkpoints of the promise ledger in a folder, one file for each new size.
//
// Usage: node scripts/ledger-witness.mjs <folder> [options of scripts/verify-ledger.mjs]
//
// The workflow .github/workflows/ledger-witness.yml runs this script on a schedule and commits
// the folder to the branch "ledger-checkpoints". One run:
//   1. finds the newest checkpoint in the folder (the file with the largest size);
//   2. runs scripts/verify-ledger.mjs, with --since for that checkpoint: the chain must still
//      start with the entries that it covers;
//   3. saves the current checkpoint as <size>.json (12 digits) when its size is new.
//
// Each checkpoint is checked against the one before it. So when all runs pass, the current
// chain starts with the entries of every saved checkpoint.
//
// The script never replaces or deletes a saved file. When the check fails, it saves nothing,
// and every later run fails too, until the ledger agrees with the newest saved checkpoint.
//
// Exit codes: 0 the ledger passed; 1 the ledger failed the check; 2 the check did not finish,
// for example because the site did not answer. Code 2 says nothing about the ledger. The
// script tries MAX_ATTEMPTS times before it gives code 2.

import { execFile } from "node:child_process";
import { copyFile, constants, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VERIFY_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "verify-ledger.mjs");
const MAX_ATTEMPTS = 3;
const RETRY_MS = 20_000;
const FILE_NAME = /^(\d{12})\.json$/;
// The FAIL lines of verify-ledger.mjs that say only that the check did not finish.
const NOT_FINISHED = /^FAIL: (unreachable|status|error)\b/;

function runVerify(args) {
  return new Promise((resolve) => {
    execFile(process.execPath, [VERIFY_SCRIPT, ...args], (error, stdout, stderr) => {
      resolve({ ok: !error, output: `${stdout}${stderr}`.trimEnd(), last: stdout.trim().split("\n").at(-1) });
    });
  });
}

/** Return the path of the saved checkpoint with the largest size, or null. */
async function newestCheckpoint(folder) {
  const names = (await readdir(folder)).filter((name) => FILE_NAME.test(name)).sort();
  return names.length === 0 ? null : path.join(folder, names.at(-1));
}

/**
 * Check the ledger against the newest saved checkpoint and save the current one.
 *
 * :param folder: The folder with the checkpoints. The function makes it when it does not exist.
 * :param verifyArgs: Arguments for verify-ledger.mjs, without --save and --since.
 * :param options.verify: Runs the check: (args) => { ok, output, last }. For tests.
 * :param options.retryMs: The wait between two attempts.
 * :param options.print: Gets each line of the output.
 * :returns: { code, saved }: the exit code, and the path of the new file or null.
 */
export async function witness(folder, verifyArgs = [], { verify = runVerify, retryMs = RETRY_MS, print = console.log } = {}) {
  if (verifyArgs.includes("--save") || verifyArgs.includes("--since")) throw new Error("The witness sets --save and --since itself.");
  await mkdir(folder, { recursive: true });
  const since = await newestCheckpoint(folder);
  print(since ? `Newest saved checkpoint: ${path.basename(since)}.` : "No saved checkpoint: this is the first one.");
  const temporary = await mkdtemp(path.join(os.tmpdir(), "ledger-witness-"));
  try {
    const current = path.join(temporary, "checkpoint.json");
    const args = [...verifyArgs, "--save", current, ...(since ? ["--since", since] : [])];
    let result;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await new Promise((resolve) => setTimeout(resolve, retryMs));
      result = await verify(args);
      print(result.output);
      if (result.ok || !NOT_FINISHED.test(result.last)) break;
    }
    if (!result.ok) {
      const finished = !NOT_FINISHED.test(result.last);
      print(finished ? "The ledger failed the check. No checkpoint saved." : "The check did not finish. No checkpoint saved.");
      return { code: finished ? 1 : 2, saved: null };
    }
    const { statement } = JSON.parse(await readFile(current, "utf8"));
    const target = path.join(folder, `${String(statement.size).padStart(12, "0")}.json`);
    if (since === target) {
      print("No new entries. The saved checkpoint is still the newest.");
      return { code: 0, saved: null };
    }
    await copyFile(current, target, constants.COPYFILE_EXCL);
    print(`Saved ${path.basename(target)}: ${statement.size} entries, head ${statement.head}, signed at ${statement.issued_at}.`);
    return { code: 0, saved: target };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [folder, ...verifyArgs] = process.argv.slice(2);
  if (!folder || folder.startsWith("--")) {
    console.log("Usage: node scripts/ledger-witness.mjs <folder> [options of scripts/verify-ledger.mjs]");
    process.exitCode = 2;
  } else {
    process.exitCode = (await witness(folder, verifyArgs)).code;
  }
}
