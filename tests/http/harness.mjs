// Start one shop site with "wrangler pages dev" for HTTP tests.
//
// Each start builds the sites for the local environment, creates a new local D1 state in
// a temporary folder, adds the shop's catalog, and gives the server a new signing key.
// So each test run starts from the same data, and the developer's local state and
// .dev.vars are not used.

import { spawn, spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { newSigningJwk } from "../../scripts/gen-shop-key.mjs";
import { d1Args, serviceArgs } from "../../scripts/pages-site.mjs";
import { seedShop } from "../../scripts/shop-db.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WRANGLER = path.join(ROOT, "node_modules/.bin/wrangler");
const START_TIMEOUT_MS = 60_000;

let built = false;

function buildSites() {
  if (built) return;
  const result = spawnSync(process.execPath, ["scripts/build-sites.mjs", "--env", "local"], { cwd: ROOT, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`The build failed:\n${result.stdout}\n${result.stderr}`);
  built = true;
}

async function answers(origin) {
  try {
    await fetch(origin, { redirect: "manual" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Start a shop. Return { origin, catalog, stop }.
 *
 * :param site: The site name in sites.config.json, such as "volta".
 * :param inspectorPort: A free port for the wrangler inspector.
 * :param port: Optional. A port other than the port in sites.config.json. Use it when two
 *   test files start the same shop. SHOP_ORIGIN follows the port.
 * :param testClock: Optional. When true, the server reads its time from the x-test-now
 *   header (TEST_CLOCK=1). Only tests use it.
 * :param ledger: Optional. The name of a Worker in "wrangler dev" (startWorker option "name")
 *   for the service binding LEDGER. Without it the shop has no ledger binding.
 * :param writeLimits: Optional. { minute, day }: how many offers one visitor can ask for. All tests
 *   come from one address, so the default is high.
 */
export async function startShop(site, { inspectorPort, port, testClock = false, ledger, writeLimits = { minute: 100000, day: 100000 } } = {}) {
  const config = JSON.parse(await readFile(path.join(ROOT, "sites.config.json"), "utf8"));
  const configured = new URL(config.environments.local[site]);
  if (port !== undefined) configured.port = String(port);
  const origin = configured.origin;
  const siteDir = path.join(ROOT, config.sites[site].dir);
  const url = new URL(origin);
  if (await answers(origin)) {
    throw new Error(`${origin} already answers. Stop the server on port ${url.port} first.`);
  }

  buildSites();
  const persistTo = await mkdtemp(path.join(os.tmpdir(), `shop-${site}-`));
  try {
    await seedShop(site, { persistTo });
  } catch (failure) {
    await rm(persistTo, { recursive: true, force: true });
    throw failure;
  }
  const jwk = await newSigningJwk();
  const catalog = JSON.parse(await readFile(path.join(siteDir, "data/catalog.json"), "utf8"));

  const args = [
    "pages", "dev",
    "--ip", url.hostname, "--port", url.port, "--inspector-port", String(inspectorPort),
    "--persist-to", persistTo,
    ...(await d1Args(siteDir)),
    "--binding", `OFFER_SIGNING_JWK=${JSON.stringify(jwk)}`,
    "--binding", `SHOP_ORIGIN=${origin}`,
    "--binding", "OFFER_TTL_MINUTES=30",
    "--binding", "RESERVATION_HOLD_MINUTES=15",
    "--binding", `VISITOR_WRITES_PER_MINUTE=${writeLimits.minute}`,
    "--binding", `VISITOR_WRITES_PER_DAY=${writeLimits.day}`,
    ...(testClock ? ["--binding", "TEST_CLOCK=1"] : []),
    ...(ledger ? ["--service", `LEDGER=${ledger}`] : []),
    "--show-interactive-dev-session=false",
  ];
  let log = "";
  // detached: the child leads its own process group, so stop() also stops workerd.
  const child = spawn(WRANGLER, args, {
    cwd: siteDir,
    detached: true,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => (log += chunk));
  child.stderr.on("data", (chunk) => (log += chunk));

  const signalGroup = (signal) => {
    try {
      process.kill(-child.pid, signal);
    } catch {
      // The group stopped already.
    }
  };
  const waitForExit = (ms) =>
    new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve(true);
      const timer = setTimeout(() => resolve(false), ms);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  // The child leads its own group, so Ctrl+C on the test run does not reach it.
  // Stop the group when the test process stops for any reason.
  const killOnExit = () => {
    signalGroup("SIGKILL");
    rmSync(persistTo, { recursive: true, force: true });
  };
  // process.exit() runs killOnExit, which also removes the state folder.
  const killOnSignal = (signal) => process.exit(signal === "SIGINT" ? 130 : 143);
  process.once("exit", killOnExit);
  process.once("SIGINT", killOnSignal);
  process.once("SIGTERM", killOnSignal);

  const stop = async () => {
    process.off("exit", killOnExit);
    process.off("SIGINT", killOnSignal);
    process.off("SIGTERM", killOnSignal);
    signalGroup("SIGTERM");
    if (!(await waitForExit(5_000))) {
      signalGroup("SIGKILL");
      await waitForExit(5_000);
    }
    // workerd is a grandchild in the same group. Stop it before the state folder goes.
    signalGroup("SIGKILL");
    await rm(persistTo, { recursive: true, force: true });
  };

  const end = Date.now() + START_TIMEOUT_MS;
  while (!(await answers(origin))) {
    if (child.exitCode !== null || Date.now() > end) {
      await stop();
      throw new Error(`wrangler pages dev did not start on ${origin}:\n${log}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return { origin, catalog, stop, log: () => log };
}

/**
 * Start the comparison site with "wrangler pages dev" on a free port, with the Pages
 * Functions of sites/compare/functions/ and the service bindings of its wrangler.toml.
 * The Worker that a binding names must already run in "wrangler dev" (see
 * helpers/wrangler-dev.js): "pages dev" finds it in the local dev registry by its name.
 * Return { origin, stop, log }.
 *
 * :param inspectorPort: A free port for the wrangler inspector.
 * :param port: A free port for the site.
 * :param service: Optional. The name of the Worker for the binding API, in place of the name
 *   in wrangler.toml. Give the unique name of the test Worker (startWorker option "name").
 */
export async function startCompare({ inspectorPort, port, service }) {
  const config = JSON.parse(await readFile(path.join(ROOT, "sites.config.json"), "utf8"));
  const siteDir = path.join(ROOT, config.sites.compare.dir);
  const origin = `http://127.0.0.1:${port}`;
  if (await answers(origin)) throw new Error(`${origin} already answers. Stop the server on port ${port} first.`);
  buildSites();

  const args = [
    "pages", "dev", "dist",
    "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", String(inspectorPort),
    ...(service ? ["--service", `API=${service}`] : await serviceArgs(siteDir)),
    "--show-interactive-dev-session=false",
  ];
  let log = "";
  const child = spawn(WRANGLER, args, {
    cwd: siteDir,
    detached: true,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => (log += chunk));
  child.stderr.on("data", (chunk) => (log += chunk));

  const signalGroup = (signal) => {
    try {
      process.kill(-child.pid, signal);
    } catch {
      // The group stopped already.
    }
  };
  const killOnExit = () => signalGroup("SIGKILL");
  process.once("exit", killOnExit);
  const stop = async () => {
    process.off("exit", killOnExit);
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      signalGroup("SIGTERM");
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5_000))]);
    }
    // workerd is a grandchild in the same group.
    signalGroup("SIGKILL");
  };

  const end = Date.now() + START_TIMEOUT_MS;
  while (!(await answers(origin))) {
    if (child.exitCode !== null || Date.now() > end) {
      await stop();
      throw new Error(`wrangler pages dev did not start on ${origin}:\n${log}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return { origin, stop, log: () => log };
}
