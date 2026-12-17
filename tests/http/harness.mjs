// Start one shop site with "wrangler pages dev" for HTTP tests.
//
// Each start builds the sites for the local environment, creates a new local D1 state in
// a temporary folder, adds the shop's catalog, and gives the server a new signing key.
// So each test run starts from the same data, and the developer's local state and
// .dev.vars are not used.

import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { newSigningJwk } from "../../scripts/gen-shop-key.mjs";
import { d1Args } from "../../scripts/pages-site.mjs";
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
 */
export async function startShop(site, { inspectorPort }) {
  const config = JSON.parse(await readFile(path.join(ROOT, "sites.config.json"), "utf8"));
  const origin = config.environments.local[site];
  const siteDir = path.join(ROOT, config.sites[site].dir);
  const url = new URL(origin);
  if (await answers(origin)) {
    throw new Error(`${origin} already answers. Stop the server on port ${url.port} first.`);
  }

  buildSites();
  const persistTo = await mkdtemp(path.join(os.tmpdir(), `shop-${site}-`));
  await seedShop(site, { persistTo });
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

  const stop = async () => {
    if (child.exitCode === null) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        // The group stopped already.
      }
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 5_000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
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
