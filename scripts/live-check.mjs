#!/usr/bin/env node
// Daily check of the production sites during judging (12.01 to 18.01.2027, and 11.01 after
// the submission).
//
// Usage: node scripts/live-check.mjs [--env prod|test] [--conformance <folder>] [--chrome <path>] [--spend] [--live-model] [--smoke] [--out <folder>]
//
// The default run costs nothing. It makes no model call, so it does not use the daily
// model allowance of the IP address that runs it:
//   1. Each of the four sites, its agent-manifest.json and its links.json answer 200.
//   2. The ledger answers 200 with JSON for each shop. The A2A Agent Card has a signature
//      that the ledger key at its jku verifies (scripts/verify-agent-card.mjs).
//   3. The model proxy answers a CORS preflight from the comparison site, and refuses a
//      model that it does not pay for with 400 text/plain. The proxy checks the model before
//      it counts a call or reads the spend, so these two requests are free.
//   4. check_partner.mjs (the pinned runtime copy): the comparison site can call each shop.
//   5. The contest check (conformance/check_site.mjs) with --scripted-only on the four
//      sites. The check comes from a new clone of cognizant-ai-labs/agentic-web main, as the
//      judges run it. The report names the commit of that clone.
//   6. Each page of the comparison site starts in a real browser without an error. For some
//      minutes after a deploy, a site can serve old and new files together. Each file then
//      answers 200, but the scripts do not fit together and the page stops.
//
// --env <name>  The environment of sites.config.json. The default is prod. With test or local,
//               check_site gets --local-site, so the script can be tried on "npm run dev".
// --conformance <folder>  Use this clone of agentic-web, and do not make a new clone.
// --chrome <path>  Use this Chrome or Chromium for check_site and for the pages. Without it, they
//               use an installed Chrome.
// --spend       Read the spend of the proxy from the production D1 database with
//               "npx wrangler d1 execute --remote" (personal Cloudflare account). It warns
//               at SPEND_WARN_USD. This number can differ from the real spend, because a
//               stopped call counts with an estimate: the Otari dashboard has the true number.
// --live-model  Also run the contest check without --scripted-only on the comparison site.
//               This makes one real model request through the production proxy: about
//               USD 0.001, and it uses the daily allowance of this IP address. Only this
//               mode shows an Otari key without credit. The proxy then answers 200 with the
//               allowance message, so check_site says PASS. This script finds the message in the
//               output and records a FAIL. A WARN also counts as a failure.
// --smoke       Also run tests/e2e/smoke-prod.spec.js: one full request on the live sites,
//               11 to 13 model calls (about USD 0.003). Prod only. When a signing shop gets
//               an unconfirmed row, the runtime trace goes to <out>/traces (or test-results).
// --out <folder>  Also write the report as JSON to <folder>/live-check-<UTC time>.json.
//
// Exit code: 0 when no check failed, 1 when a check failed, 2 on a bad argument.

import { spawnSync } from "node:child_process";
import { checkAgentCard as checkSignedCard } from "./verify-agent-card.mjs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { quotesAllowance } from "../shared/model-allowance.js";
import { environmentOrigins } from "./origins.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = JSON.parse(readFileSync(path.join(ROOT, "sites.config.json"), "utf8"));
let PROD = environmentOrigins(CONFIG, "prod");
let LOCAL = false;
let CHROME = null;
const NETWORKS = {
  compare: "firm_offer_desk",
  volta: "volta_audio",
  northbeam: "northbeam_electronics",
  corner: "corner_gadget",
};
// The second network of each signing shop, for the delivery options round.
const OPTIONS_NETWORKS = { volta: "volta_delivery_options", northbeam: "northbeam_delivery_options" };
const SHOPS = ["volta", "northbeam", "corner"];
const SPEND_WARN_USD = 15;
const CHECK_PARTNER = path.join(ROOT, "vendor/agentic-web/skills/agentify-website/scripts/check_partner.mjs");
const CONTEST_REPO = "https://github.com/cognizant-ai-labs/agentic-web.git";

function parseArgs(argv) {
  const options = { env: "prod", conformance: null, chrome: null, spend: false, liveModel: false, smoke: false, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--spend") options.spend = true;
    else if (arg === "--live-model") options.liveModel = true;
    else if (arg === "--smoke") options.smoke = true;
    else if (arg === "--env") {
      options.env = argv[i + 1];
      if (!CONFIG.environments[options.env]) usage(`Unknown environment: ${options.env}`);
      i += 1;
    } else if (arg === "--conformance" || arg === "--out" || arg === "--chrome") {
      const value = argv[i + 1];
      if (!value) usage(`${arg} needs a value.`);
      options[arg.slice(2)] = path.resolve(value);
      i += 1;
    } else usage(`Unknown argument: ${arg}`);
  }
  return options;
}

function usage(message) {
  console.error(message);
  console.error("Usage: node scripts/live-check.mjs [--env prod|test] [--conformance <folder>] [--chrome <path>] [--spend] [--live-model] [--smoke] [--out <folder>]");
  process.exit(2);
}

const results = [];

function record(name, ok, detail, level = ok ? "PASS" : "FAIL") {
  results.push({ name, level, detail });
  console.log(`${level.padEnd(4)}  ${name}${detail ? `  ${detail}` : ""}`);
}

async function request(url, init = {}) {
  try {
    const response = await fetch(url, { redirect: "follow", ...init, signal: AbortSignal.timeout(20_000) });
    const text = await response.text();
    return { status: response.status, headers: response.headers, text };
  } catch (error) {
    return { status: 0, headers: new Headers(), text: String(error.cause ?? error) };
  }
}

async function checkFiles() {
  for (const site of ["compare", ...SHOPS]) {
    for (const file of ["", "agent-manifest.json", "links.json"]) {
      const url = `${PROD[site]}/${file}`;
      const reply = await request(url);
      record(`GET ${url}`, reply.status === 200, `HTTP ${reply.status}`);
    }
  }
}

/**
 * Open each page of the comparison site in a browser. ready is the element that the script of the
 * page fills when it has done its work. No page calls the model before the visitor asks.
 */
async function checkPages() {
  const pages = [
    ["", '#assistant-status[data-ready="true"]'],
    ["promises", '#record-status[data-ok="true"]'],
    ["verify", "h1"],
    ["check-shop", "h1"],
    ["judges", "h1"],
  ];
  let browser;
  try {
    browser = await chromium.launch(CHROME ? { executablePath: CHROME } : { channel: "chrome" });
  } catch (error) {
    record("pages start in a browser", false, String(error.message).split("\n")[0]);
    return;
  }
  try {
    for (const [address, ready] of pages) {
      const page = await browser.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      const url = `${PROD.compare}/${address}`;
      try {
        await page.goto(url, { waitUntil: "load", timeout: 30_000 });
        await page.locator(ready).waitFor({ state: "attached", timeout: 20_000 });
      } catch (error) {
        errors.push(String(error.message).split("\n")[0]);
      }
      record(`page starts ${url}`, errors.length === 0, errors.slice(0, 3).join(" | "));
      await page.close();
    }
  } finally {
    await browser.close();
  }
}

async function checkLedger() {
  for (const shop of SHOPS) {
    const url = `${PROD.api}/ledger/promises?shop=${encodeURIComponent(PROD[shop])}`;
    const reply = await request(url);
    let json = false;
    try {
      JSON.parse(reply.text);
      json = true;
    } catch {}
    record(`GET ledger for ${shop}`, reply.status === 200 && json, `HTTP ${reply.status}${json ? ", JSON" : ", not JSON"}`);
  }
}

/**
 * Check the shop keys that the Worker pins (SHOP_KEYS in worker/wrangler.toml). The ledger
 * uses only the pinned key of such a shop, so an old pinned key makes it refuse every new
 * promise of that shop. Production only: the local shops have their own keys.
 *
 * 1. The pinned keys are the same as the keys that the live shops publish.
 * 2. A write through the comparison site (Pages Function, then the Worker) gets past the key
 *    step. The probe has a false signature, so the ledger refuses it and stores nothing. Any
 *    refusal other than key_unavailable shows that the deployed Worker has the key.
 */
async function checkPinnedKeys() {
  if (LOCAL) return;
  const toml = readFileSync(path.join(ROOT, "worker/wrangler.toml"), "utf8");
  let pinned = {};
  try {
    pinned = JSON.parse(toml.match(/^SHOP_KEYS\s*=\s*'(.*)'\s*$/m)?.[1] ?? "{}");
  } catch {
    record("SHOP_KEYS in worker/wrangler.toml", false, "not JSON");
    return;
  }
  const keyText = (set) =>
    (Array.isArray(set?.keys) ? set.keys : []).map((key) => [key.kid, key.kty, key.crv, key.x].join("|")).sort().join(",");
  for (const shop of SHOPS) {
    const origin = PROD[shop];
    const reply = await request(`${origin}/.well-known/firm-offer-key.json`, { redirect: "manual" });
    let live = null;
    try {
      live = JSON.parse(reply.text);
    } catch {}
    const signs = reply.status === 200 && Array.isArray(live?.keys);
    const has = Object.hasOwn(pinned, origin);
    if (!signs && !has) continue;
    const same = signs && has && keyText(pinned[origin]) === keyText(live);
    record(`pinned key of ${shop} matches its live key`, same, same ? "SHOP_KEYS = /.well-known/firm-offer-key.json" : `pinned ${has ? "yes" : "no"}, live key ${signs ? "yes" : "no"}`);
    if (!has) continue;
    const probe = await request(`${PROD.compare}/ledger/promises`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: PROD.compare },
      body: JSON.stringify({ envelope: { statement: { shop: origin }, kid: "k1", signature: "A".repeat(86) } }),
    });
    let error = null;
    try {
      error = JSON.parse(probe.text).error ?? null;
    } catch {}
    const passed = probe.status === 422 && typeof error === "string" && error !== "key_unavailable";
    record(`ledger write for ${shop} gets past the key step`, passed, `HTTP ${probe.status}, error ${error ?? "none"} (a false signature: nothing is stored)`);
  }
}

async function checkAgentCard() {
  const url = `${PROD.compare}/.well-known/agent-card.json`;
  const result = await checkSignedCard(url);
  record(`Agent Card signature ${url}`, result.ok, result.ok ? `kid ${result.kid}` : result.reason);
}

async function checkProxy() {
  const url = `${PROD.api}/v1/chat/completions`;
  const preflight = await request(url, {
    method: "OPTIONS",
    headers: { Origin: PROD.compare, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" },
  });
  const allowed = preflight.headers.get("access-control-allow-origin") === PROD.compare;
  record("proxy CORS preflight", preflight.status === 204 && allowed, `HTTP ${preflight.status}, allow-origin ${preflight.headers.get("access-control-allow-origin") ?? "none"}`);

  // A model that the proxy does not pay for. The proxy refuses it before it counts the call.
  const refused = await request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: PROD.compare },
    body: JSON.stringify({ model: "live-check/no-such-model", stream: true, messages: [] }),
  });
  const plain = (refused.headers.get("content-type") ?? "").startsWith("text/plain");
  record("proxy refuses an unknown model with 400 text/plain", refused.status === 400 && plain, `HTTP ${refused.status}`);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 600_000, ...options });
  return { code: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

function checkPartners() {
  for (const shop of SHOPS) {
    for (const network of [NETWORKS[shop], OPTIONS_NETWORKS[shop]].filter(Boolean)) {
      const { code, output } = run(process.execPath, [CHECK_PARTNER, `${PROD[shop]}/${network}`, "--origin", PROD.compare]);
      const line = output.trim().split("\n").at(-1) ?? "";
      record(`check_partner ${shop} ${network}`, code === 0, line);
    }
  }
}

/**
 * The environment for code from the contest clone, without the variables that name Cloudflare,
 * wrangler, Otari, model or GitHub and npm credentials. This removes environment variables
 * only: the code runs as the same user, so it can still read files in the home folder, such
 * as the wrangler login. The live model request of check_site goes to the site's own proxy
 * and needs no key.
 */
function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(CLOUDFLARE_|CF_|WRANGLER_|OTARI_|OPENAI_|ANTHROPIC_|CONFORMANCE_|GH_|GITHUB_|NPM_)/.test(name)));
}

function spendCapUsd() {
  const toml = readFileSync(path.join(ROOT, "worker/wrangler.toml"), "utf8");
  return Number(toml.match(/^SPEND_CAP_USD\s*=\s*"([\d.]+)"/m)?.[1]);
}

function checkSmoke(options) {
  const env = { ...process.env, ...(options.out ? { SMOKE_TRACE_DIR: path.join(options.out, "traces") } : {}) };
  const { code, output } = run("npx", ["playwright", "test", "-c", "playwright.prod.config.js"], { cwd: ROOT, env });
  const summary = output.split("\n").filter((line) => /\d+ (passed|failed)|Trace of the unconfirmed row/.test(line)).map((line) => line.trim());
  record("smoke-prod.spec.js (one full request)", code === 0, summary.join(" | "));
}

function contestClone(options) {
  if (options.conformance) return { dir: options.conformance, cleanup: () => {} };
  const parent = mkdtempSync(path.join(os.tmpdir(), "firm-offer-live-check-"));
  const dir = path.join(parent, "agentic-web");
  const { code, output } = run("git", ["clone", "--quiet", "--depth", "1", CONTEST_REPO, dir]);
  if (code !== 0) {
    record("clone agentic-web main", false, output.trim().split("\n").at(-1));
    return null;
  }
  return { dir, cleanup: () => rmSync(parent, { recursive: true, force: true }) };
}

function checkSite(dir, url, scriptedOnly) {
  const args = [path.join(dir, "conformance/check_site.mjs"), url];
  if (scriptedOnly) args.push("--scripted-only");
  if (LOCAL) args.push("--local-site");
  if (CHROME) args.push("--chrome", CHROME);
  const { code, output } = run(process.execPath, args, { cwd: dir, env: cleanEnv() });
  const lines = output.split("\n");
  const result = lines.find((line) => line.startsWith("Result:")) ?? "no Result line";
  const notes = lines.filter((line) => /^(WARN|FAIL)\s/.test(line)).map((line) => line.trim().replace(/\s+/g, " "));
  const pass = code === 0 && result.startsWith("Result: PASS");
  // A WARN is expected on some sites (P4 on a shop with request_offer, S2 and M4 on a local
  // site), so it gives the level WARN. With the real model request, a WARN means that the
  // router did not answer: that is the failure this mode looks for.
  const warned = notes.some((line) => line.startsWith("WARN"));
  // The allowance message is a normal reply for check_site. Its output quotes the text of the
  // reply or, when it read no text, the name of the model.
  const used = !scriptedOnly && quotesAllowance(output);
  if (used) notes.push("The proxy gave the allowance message: the daily limit of this IP address, the spend cap or the Otari credit is used up.");
  const level = !pass || used ? "FAIL" : warned ? (scriptedOnly ? "WARN" : "FAIL") : "PASS";
  record(`check_site ${scriptedOnly ? "--scripted-only " : ""}${url}`, level !== "FAIL", [result, ...notes].join(" | "), level);
  return output;
}

function checkContest(options) {
  const clone = contestClone(options);
  if (!clone) return;
  try {
    const commit = run("git", ["-C", clone.dir, "rev-parse", "HEAD"]).output.trim();
    record("agentic-web commit for check_site", true, commit, "INFO");
    for (const site of ["compare", ...SHOPS]) checkSite(clone.dir, `${PROD[site]}/`, true);
    if (options.liveModel) checkSite(clone.dir, `${PROD.compare}/`, false);
  } finally {
    clone.cleanup();
  }
}

function checkSpend() {
  const { code, output } = run(
    "npx",
    ["wrangler", "d1", "execute", "DB", "--remote", "--json", "--command", "SELECT total_micro_usd FROM spend WHERE id = 1"],
    { cwd: path.join(ROOT, "worker") },
  );
  const match = output.match(/"total_micro_usd"\s*:\s*(\d+)/);
  if (code !== 0 || !match) {
    record("proxy spend (D1)", false, `wrangler exit ${code}: ${output.trim().split("\n").at(-1)}`);
    return;
  }
  const usd = Number(match[1]) / 1e6;
  const SPEND_CAP_USD = spendCapUsd();
  if (!Number.isFinite(SPEND_CAP_USD)) {
    record("proxy spend (D1)", false, `USD ${usd.toFixed(4)}, but SPEND_CAP_USD is not found in worker/wrangler.toml.`);
    return;
  }
  const level = usd >= SPEND_CAP_USD ? "FAIL" : usd >= SPEND_WARN_USD ? "WARN" : "PASS";
  record("proxy spend (D1)", level !== "FAIL", `USD ${usd.toFixed(4)} of ${SPEND_CAP_USD}. Compare with the Otari dashboard.`, level);
}

const options = parseArgs(process.argv.slice(2));
PROD = environmentOrigins(CONFIG, options.env);
LOCAL = options.env !== "prod";
CHROME = options.chrome;
const started = new Date();
console.log(`Firm Offer live check (${options.env}), ${started.toISOString()}${options.liveModel ? ", with one real model request" : ", no model calls"}`);
await checkFiles();
await checkPages();
await checkLedger();
await checkPinnedKeys();
await checkAgentCard();
await checkProxy();
checkPartners();
checkContest(options);
if (options.spend) checkSpend();
if (options.smoke) {
  if (LOCAL) record("smoke-prod.spec.js", false, "--smoke works only with --env prod.");
  else checkSmoke(options);
}

const failed = results.filter((result) => result.level === "FAIL");
const warned = results.filter((result) => result.level === "WARN");
console.log(`\n${failed.length === 0 ? "OK" : "FAILED"}: ${results.length} checks, ${failed.length} failed, ${warned.length} warnings.`);
if (options.out) {
  if (!existsSync(options.out)) mkdirSync(options.out, { recursive: true });
  const file = path.join(options.out, `live-check-${started.toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify({ started: started.toISOString(), options, results }, null, 2));
  console.log(`Report: ${file}`);
}
process.exit(failed.length === 0 ? 0 : 1);
