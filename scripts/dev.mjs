// Start every built site and the API Worker on the local origins of sites.config.json.
//
// Usage: node scripts/dev.mjs [--env local|test]
//   Run "npm run build -- --env <same environment>" first. The default is local.
//   With --env test the script also serves the test shops of "testShops" in
//   sites.config.json with the runtime's serve_site.mjs (static files, no build). The
//   signing shops then start from a new local D1 state in a temporary folder, so the
//   reservations of an earlier test run do not use up their stock.
//
// Each site runs with "wrangler pages dev" from its own folder, so Pages Functions in
// sites/<site>/functions/ and the bindings in sites/<site>/wrangler.toml apply.
// A signing shop (a site with data/catalog.json) first gets its local D1 tables and
// catalog (scripts/shop-db.mjs) and, when it has no .dev.vars, a local signing key
// (scripts/gen-shop-key.mjs). "wrangler pages dev" does not apply the D1 binding of
// wrangler.toml, so the script gives it with --d1 (scripts/pages-site.mjs).
// The Worker runs with "wrangler dev" from worker/ on the port of "worker" in sites.config.json.
// The comparison site gets the service binding of its wrangler.toml with --service and finds
// the Worker in the local dev registry by its name. All commands are local and use no
// Cloudflare account. The script waits until each origin answers, then keeps running
// until you stop it with Ctrl+C.

import { spawn, spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { access, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { d1Args, serviceArgs } from "./pages-site.mjs";
import { SKILL_DIR } from "./runtime-pin.mjs";
import { newSigningJwk } from "./gen-shop-key.mjs";
import { seedShop } from "./shop-db.mjs";

const WRANGLER = path.resolve("node_modules/.bin/wrangler");
const START_TIMEOUT_MS = 60_000;
// Each wrangler process needs its own inspector port. The default 9229 is often in use.
const FIRST_INSPECTOR_PORT = 9330;
const children = [];

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

function parseEnv(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--env") return argv[i + 1];
    if (argv[i].startsWith("--env=")) return argv[i].slice("--env=".length);
    throw new Error(`Unknown argument: ${argv[i]}`);
  }
  return "local";
}

/**
 * Write a new local ledger key to an env file in a temporary folder. Remove the folder at exit.
 */
async function localLedgerKeyFile() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "firm-offer-ledger-key-"));
  process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "ledger.env");
  await writeFile(file, `LEDGER_SIGNING_JWK='${JSON.stringify(await newSigningJwk())}'\n`, { mode: 0o600 });
  return file;
}

function start(label, cwd, args, command = WRANGLER) {
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const prefix = (chunk) => chunk.toString().replace(/^(?=.)/gm, `[${label}] `);
  child.stdout.on("data", (chunk) => process.stdout.write(prefix(chunk)));
  child.stderr.on("data", (chunk) => process.stderr.write(prefix(chunk)));
  child.on("exit", (code) => {
    console.log(`[${label}] stopped with exit code ${code}`);
  });
  children.push(child);
  return child;
}

async function waitFor(label, origin, child) {
  const end = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < end) {
    if (child.exitCode !== null) {
      throw new Error(`${label}: wrangler stopped with exit code ${child.exitCode} before ${origin} answered.`);
    }
    try {
      const response = await fetch(origin, { redirect: "manual" });
      console.log(`[${label}] ${origin} answered ${response.status}`);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw new Error(`${label}: ${origin} did not answer in ${START_TIMEOUT_MS / 1000} seconds.`);
}

function stopAll() {
  for (const child of children) {
    if (child.exitCode === null) child.kill("SIGTERM");
  }
}

async function main() {
  const config = JSON.parse(await readFile("sites.config.json", "utf8"));
  const env = parseEnv(process.argv.slice(2));
  if (env !== "local" && env !== "test") throw new Error(`dev runs only the local or test environment, not "${env}".`);
  const origins = config.environments[env];
  const waits = [];
  let inspectorPort = FIRST_INSPECTOR_PORT;
  let persistTo = null;
  if (env === "test") {
    persistTo = await mkdtemp(path.join(os.tmpdir(), "firm-offer-test-"));
    process.once("exit", () => rmSync(persistTo, { recursive: true, force: true }));
  }

  for (const [name, site] of Object.entries(config.sites)) {
    if (!(await exists(path.join(site.dir, "dist")))) {
      throw new Error(`${site.dir}/dist does not exist. Run: npm run build -- --env local`);
    }
    if (await exists(path.join(site.dir, "data/catalog.json"))) {
      await seedShop(name, { persistTo: persistTo ? path.join(persistTo, name) : undefined });
      if (!(await exists(path.join(site.dir, ".dev.vars")))) {
        const result = spawnSync(process.execPath, ["scripts/gen-shop-key.mjs", name], { stdio: "inherit" });
        if (result.status !== 0) throw new Error(`${name}: gen-shop-key.mjs failed.`);
      }
    }
    const url = new URL(origins[name]);
    const child = start(name, site.dir, [
      "pages", "dev", "dist", "--ip", url.hostname, "--port", url.port, "--inspector-port", String(inspectorPort++),
      ...(await d1Args(site.dir)),
      // The comparison site forwards the API routes to the Worker through a service binding.
      ...(await serviceArgs(site.dir)),
      // All end-to-end tests come from one address, so the limits for one visitor must not stop them.
      ...(env === "test"
        ? ["RESERVATIONS_PER_VISITOR=1000", "VISITOR_WRITES_PER_MINUTE=100000", "VISITOR_WRITES_PER_DAY=100000"].flatMap((value) => ["--binding", value])
        : []),
      // Each site gets its own state folder, so two shops never share one D1 file.
      ...(persistTo ? ["--persist-to", path.join(persistTo, name)] : []),
    ]);
    waits.push(waitFor(name, origins[name], child));
  }

  if (await exists(path.join(config.worker.dir, "wrangler.toml"))) {
    // The local D1 tables of the Worker (ledger and model proxy). Applying them again changes nothing.
    const migrate = spawnSync(WRANGLER, ["d1", "migrations", "apply", "DB", "--local"], {
      cwd: config.worker.dir,
      env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
      stdio: "inherit",
    });
    if (migrate.status !== 0) throw new Error("api: wrangler d1 migrations apply failed.");
    // The Worker has its own local origin. The public API origin (origins.api) is the
    // comparison site, which forwards the API routes to the Worker by its name.
    const workerOrigin = `http://127.0.0.1:${config.worker.port}`;
    const url = new URL(workerOrigin);
    const child = start("api", config.worker.dir, [
      "dev", "--ip", url.hostname, "--port", url.port, "--inspector-port", String(inspectorPort++),
      "--show-interactive-dev-session=false",
      // The local shops use http://127.0.0.1, so the ledger may get their keys over http.
      "--var", "ALLOW_LOCAL_HTTP_SHOPS:true",
      ...(env === "test" ? ["--var", "VISITOR_WRITES_PER_MINUTE:100000", "--var", "VISITOR_WRITES_PER_DAY:100000"] : []),
      // The Agent Card names the API on the local origin of the comparison site.
      "--var", `PUBLIC_ORIGIN:${origins.compare}`,
      // A new local ledger key for each start: it signs the Agent Card and the ledger
      // checkpoint, as the secret does in production. It is not the production key. It goes
      // in an env file, so wrangler shows it as a hidden secret and not in the log. With
      // --env-file, wrangler does not read worker/.dev.vars by itself, so give that file first
      // (later files win): it can hold OTARI_API_KEY for the local model proxy.
      ...((await exists(path.join(config.worker.dir, ".dev.vars"))) ? ["--env-file", path.resolve(config.worker.dir, ".dev.vars")] : []),
      "--env-file", await localLedgerKeyFile(),
    ]);
    waits.push(waitFor("api", workerOrigin, child));
  }

  if (env === "test") {
    const serveSite = path.resolve(SKILL_DIR, "scripts/serve_site.mjs");
    for (const shop of config.testShops ?? []) {
      const url = new URL(shop.origin);
      const child = start(shop.id, ".", [serveSite, shop.dir, "--host", url.hostname, "--port", url.port], process.execPath);
      waits.push(waitFor(shop.id, shop.origin, child));
    }
  }

  await Promise.all(waits);
  console.log("All local origins answer. Press Ctrl+C to stop.");
}

process.on("SIGINT", () => {
  stopAll();
  process.exit(130);
});
process.on("SIGTERM", () => {
  stopAll();
  process.exit(143);
});

try {
  await main();
} catch (error) {
  console.error(`dev failed: ${error.message}`);
  stopAll();
  process.exit(1);
}
