#!/usr/bin/env node
// Send full comparison requests with the key of a visitor, and keep a record of each run.
//
// EACH RUN COSTS MONEY on the account of the key: about 13 model calls for one request.
//
// Usage: node scripts/byok-runs.mjs --out <runs.jsonl> [--runs 3] [--env prod|local|test]
//          [--model <name>] [--product "Halo H3"] [--city Kyiv] [--headed] [--stub]
//
// The key comes from a prompt that does not show it, or from the standard input of a pipe.
// Never give it as an argument or in an environment variable: the shell history and the process
// list keep them. JUDGE_KEY works only with --stub, for a key that is not real.
// The script types the key into the settings of the runtime, as a visitor does. So the runtime
// selects the provider and the model by the form of the key. --model replaces the model.
//
// Where the key is:
// - in the memory of this process and of one private browser context. The context is closed at the end.
// - not in the records, the console output or the repository. There is no Playwright trace, no
//   video and no screenshot. The script removes the key from each text of a record, and it writes
//   nothing when the key is still there. It does not start with DEBUG or PWDEBUG, because the
//   Playwright log shows the text that goes into a field.
// - on a local site, the runtime also keeps the key in a cookie for localhost (runtime/byok.js).
//   On the production site it does not. Use --env prod for a key of value.
//
// Before the first request the script makes sure that the page does not use the router that
// the site pays for. So a run never uses the free allowance of the site.
//
// --stub answers the model calls with the scripted model of the tests. It costs nothing, and it
// shows which provider and model a key selects. Use a key that is not real. The script stops each
// model call that the scripted model does not answer.
// After the runs: node scripts/number-audit.mjs <runs.jsonl>

import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";
import { readRun, sendForm } from "../tests/e2e/run-record.js";
import { installStubModel } from "../tests/e2e/stub-model.js";
import { auditRun, summarize } from "./number-audit.mjs";
import { environmentOrigins } from "./origins.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Read one line from the standard input. On a terminal, show the question and no character of the answer. */
function readKey() {
  const terminal = process.stdin.isTTY === true;
  if (terminal) process.stderr.write("Key (hidden): ");
  const silent = new Writable({ write: (chunk, encoding, done) => done() });
  const prompt = readline.createInterface({ input: process.stdin, output: silent, terminal });
  return new Promise((resolve) => {
    let line = "";
    prompt.once("line", (text) => {
      line = text.trim();
      prompt.close();
    });
    prompt.once("SIGINT", () => prompt.close());
    prompt.once("close", () => {
      if (terminal) process.stderr.write("\n");
      resolve(line);
    });
  });
}

const { values: options } = parseArgs({
  options: {
    out: { type: "string" },
    runs: { type: "string", default: "3" },
    env: { type: "string", default: "prod" },
    model: { type: "string" },
    product: { type: "string", default: "Halo H3" },
    city: { type: "string", default: "Kyiv" },
    headed: { type: "boolean", default: false },
    stub: { type: "boolean", default: false },
  },
});
const runs = Number(options.runs);
if (!options.out || !Number.isInteger(runs) || runs < 1 || runs > 20) {
  console.error("Give --out <runs.jsonl>, and --runs from 1 to 20.");
  process.exit(2);
}
if (process.env.DEBUG || process.env.PWDEBUG) {
  console.error("Unset DEBUG and PWDEBUG first: the Playwright log shows the key.");
  process.exit(2);
}
if (process.env.JUDGE_KEY && !options.stub) {
  console.error("JUDGE_KEY works only with --stub. Unset it, and type the key in the prompt or give it on the standard input.");
  process.exit(2);
}
// Make sure that the record can be written before a run costs money.
appendFileSync(options.out, "", { mode: 0o600 });
const config = JSON.parse(readFileSync(path.join(ROOT, "sites.config.json"), "utf8"));
const origin = environmentOrigins(config, options.env).compare;

process.stderr.write(options.stub ? "Scripted model: no cost.\n" : `${runs} full requests on ${origin}. The account of the key pays for them.\n`);
const key = (process.env.JUDGE_KEY ?? "").trim() || (await readKey());
if (key.length < 8) {
  console.error("No key.");
  process.exit(2);
}
const keyForms = [key, encodeURIComponent(key), Buffer.from(key).toString("base64")];
const hasKey = (text) => keyForms.some((form) => text.includes(form));
const withoutKey = (text) => keyForms.reduce((rest, form) => rest.split(form).join("[key removed]"), String(text));

/** Enter the key in the settings panel, as a visitor does. Return the router and the model in use. */
async function useKey(page) {
  const settings = page.locator("#agent-app details.ns-settings");
  if (!(await settings.evaluate((element) => element.open))) await settings.locator("summary").first().click();
  await page.locator("#ns-key").fill(key);
  if (options.model) {
    await page.locator(".ns-settings-advanced").evaluate((element) => {
      element.open = true;
    });
    await page.locator("#ns-model").fill(options.model);
  }
  // The page loads again when the settings are good. Otherwise the panel says what is wrong,
  // for example that the account of the key has no access to the model.
  const loaded = page.waitForEvent("load", { timeout: 15_000 }).then(() => true, () => false);
  await page.locator("#ns-apply").click();
  if (!(await loaded)) throw new Error(`The settings panel refused the key or the model: ${await page.locator("#ns-profile-hint").textContent()}`);
  await ready(page);
  const used = await page.evaluate(() => ({ router: window.__nsweb.engine.userRouter, model: window.__nsweb.engine.modelOverride || "the model of the site" }));
  if (used.router.publisherFunded || used.router.mock) throw new Error("The page still uses the router of the site. No request was sent.");
  return { router: used.router.baseUrl, model: used.model };
}

async function ready(page) {
  await page.locator("#assistant-status", { hasText: "Assistant connected to this page." }).waitFor({ timeout: 30_000 });
}

const records = [];
const browser = await chromium.launch({ headless: !options.headed, ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) });
try {
  for (let run = 1; run <= runs; run += 1) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const info = { label: "", run, at: new Date().toISOString(), env: options.env, stub: options.stub, product: options.product, city: options.city };
    const requestBytes = [];
    const consoleErrors = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/chat/completions")) requestBytes.push(request.postDataBuffer()?.length ?? 0);
    });
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    let record;
    try {
      if (options.stub) {
        // The routes of the page come first, so this route gets only the calls that the stub leaves.
        await context.route(/\/chat\/completions(\?|$)/, (route) => route.abort());
        await installStubModel(page, { product: options.product, city: options.city });
        // Without a model list, the settings panel accepts the model of any provider.
        await page.route(/\/models$/, (route) => route.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" }, body: "" }));
      }
      await page.goto(`${origin}/`);
      await ready(page);
      const used = await useKey(page);
      Object.assign(info, used, { label: `${options.stub ? "stub " : ""}${new URL(used.router).host} ${used.model}` });
      const started = Date.now();
      await sendForm(page, options);
      record = { ...(await readRun(page, info)), total_ms: Date.now() - started };
    } catch (error) {
      record = { ...info, error: String(error?.message ?? error) };
    } finally {
      await context.close();
    }
    const line = JSON.stringify({ ...record, request_bytes: requestBytes, console_errors: consoleErrors }, (name, value) => (typeof value === "string" ? withoutKey(value) : value));
    if (hasKey(line)) throw new Error("The record holds the key. Nothing was written.");
    appendFileSync(options.out, `${line}\n`, { mode: 0o600 });
    const saved = JSON.parse(line);
    records.push(saved);
    const rows = (saved.rows ?? []).map((row) => `${new URL(row.shop).host} ${row.state}${row.reason ? ` (${row.reason})` : ""}`);
    const failed = (saved.model_calls ?? []).filter((item) => item.status === "error").map((item) => `${item.http_status ?? ""} ${item.error}`);
    console.log(`run ${run} ${saved.label}: ${saved.error ?? rows.join(", ")}; ${requestBytes.length} model calls, ${requestBytes.reduce((sum, size) => sum + size, 0)} request bytes, ${saved.total_ms ?? "-"} ms${failed.length ? `; errors: ${[...new Set(failed)].join(" | ")}` : ""}`);
    if (!saved.error) for (const item of auditRun(saved).shown) console.log(`  SHOWN ${item.where} ${item.kind} ${item.value}`);
  }
} finally {
  await browser.close();
}
console.log(JSON.stringify(summarize(records)));
process.exit(records.some((record) => record.error) ? 1 : 0);
