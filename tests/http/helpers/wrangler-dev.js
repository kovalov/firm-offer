// Start the firm-offer-api Worker with "wrangler dev" for an HTTP test.
//
// Each call gets its own free port, inspector port and local D1 folder, so tests can run
// next to "npm run dev" and next to each other. The D1 migrations are applied to that
// folder before the Worker starts. Nothing here uses a Cloudflare account.

import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const WORKER_DIR = path.join(ROOT, "worker");
const WRANGLER = path.join(ROOT, "node_modules/.bin/wrangler");
const START_TIMEOUT_MS = 60_000;

export async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(WRANGLER, args, {
      cwd: WORKER_DIR,
      env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("exit", (code) => (code === 0 ? resolve(output) : reject(new Error(`wrangler ${args[0]} failed:\n${output}`))));
  });
}

/**
 * Start the Worker.
 *
 * :param vars: The Worker variables for this test. They replace the [vars] of wrangler.toml.
 *   All tests come from one address, so the write limits for one visitor are high by default.
 * :param options.migrate: Apply the D1 migrations before the start. The default is true.
 *   Use false to get a database without tables, as after a deploy without migrations.
 * :param options.name: Optional. A Worker name other than the name in wrangler.toml. The
 *   local dev registry finds a Worker by its name, so a test that binds to this Worker
 *   uses a unique name. Then a Worker of "npm run dev" with the same name cannot get the calls.
 * :param options.testScheduled: Optional. When true, the Worker starts with --test-scheduled,
 *   and trigger(nowMs) runs its scheduled handler with scheduledTime = nowMs.
 * :returns: { origin, persistDir, log(), query(sql), runFile(file), trigger(nowMs), stop() }.
 */
export async function startWorker(vars, { migrate = true, name, testScheduled = false } = {}) {
  const persistDir = await mkdtemp(path.join(os.tmpdir(), "firm-offer-api-test-"));
  if (migrate) await run(["d1", "migrations", "apply", "DB", "--local", "--persist-to", persistDir]);

  const port = await freePort();
  const inspectorPort = await freePort();
  const varArgs = Object.entries({ VISITOR_WRITES_PER_MINUTE: "100000", VISITOR_WRITES_PER_DAY: "100000", ...vars }).flatMap(([key, value]) => ["--var", `${key}:${value}`]);
  const child = spawn(
    WRANGLER,
    [
      "dev", "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", String(inspectorPort),
      "--persist-to", persistDir, "--show-interactive-dev-session=false", ...varArgs,
      ...(name ? ["--name", name] : []),
      ...(testScheduled ? ["--test-scheduled"] : []),
    ],
    { cwd: WORKER_DIR, env: { ...process.env, WRANGLER_SEND_METRICS: "false" }, stdio: ["ignore", "pipe", "pipe"] },
  );
  let log = "";
  child.stdout.on("data", (chunk) => (log += chunk));
  child.stderr.on("data", (chunk) => (log += chunk));

  const origin = `http://127.0.0.1:${port}`;
  const end = Date.now() + START_TIMEOUT_MS;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`wrangler dev stopped with exit code ${child.exitCode}:\n${log}`);
    try {
      await fetch(origin);
      break;
    } catch {
      if (Date.now() > end) {
        child.kill("SIGTERM");
        throw new Error(`wrangler dev did not answer in ${START_TIMEOUT_MS / 1000} seconds:\n${log}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  return {
    origin,
    persistDir,
    log: () => log,
    /** Run one SQL statement on the local D1 database and return its rows. */
    async query(sql) {
      const output = await run(["d1", "execute", "DB", "--local", "--persist-to", persistDir, "--json", "--command", sql]);
      // Wrangler can print a colored warning first, and a color code also has a "[".
      return JSON.parse(output.slice(output.search(/^\[/m)))[0].results;
    },
    /**
     * Run the scheduled handler once, as the Cron Trigger "17 * * * *" does at the time nowMs.
     * Return the result of the local route, such as { outcome: "ok", noRetry: false }.
     */
    async trigger(nowMs) {
      if (!testScheduled) throw new Error("Start the Worker with testScheduled: true to use trigger().");
      const response = await fetch(`${origin}/cdn-cgi/local/scheduled?cron=17+*+*+*+*&format=json&time=${nowMs}`);
      return response.json();
    },
    /** Run an SQL file on the local D1 database, as "wrangler d1 execute --file" does. */
    async runFile(file) {
      await run(["d1", "execute", "DB", "--local", "--persist-to", persistDir, "--file", file]);
    },
    async stop() {
      if (child.exitCode === null) {
        const exited = new Promise((resolve) => child.on("exit", resolve));
        child.kill("SIGTERM");
        await exited;
      }
      await rm(persistDir, { recursive: true, force: true });
    },
  };
}
