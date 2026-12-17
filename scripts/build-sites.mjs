// Build each site into sites/<site>/dist for one environment.
//
// Usage: node scripts/build-sites.mjs [--env local|test|prod]
//
// For each site in sites.config.json the script:
// 1. Copies sites/<site>/src/ into dist/ and replaces each {{origin:<name>}} token in text
//    files with the origin of <name> for the environment.
// 2. Copies the vendored runtime into dist/runtime/ without changes. A site with
//    "shared": true in sites.config.json also gets the modules of shared/ in dist/shared/.
// 3. Adds the manifest fields that build_network.mjs at the pinned commit requires
//    (llm_router.byok_router, linking, agent_mcp, actions.bridge), when the site has a manifest.
// 4. Runs build_network.mjs for each network in the manifest.
// 5. Writes links.json (when src/ has none) and _headers.

import { spawnSync } from "node:child_process";
import { access, cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { SKILL_DIR } from "./runtime-pin.mjs";

const TEXT_EXTENSIONS = new Set([".html", ".js", ".mjs", ".json", ".hocon", ".css", ".txt", ".md"]);
const TOKEN = /\{\{origin:([a-z0-9_-]+)\}\}/g;
const DEFAULT_BYOK_ROUTER = "https://api.otari.ai/api/v1";
const BRIDGE = "./bridge/action-bridge.html";
const SANDBOX_CSP = "default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'";

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

function parseArgs(argv) {
  const options = { env: "local" };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--env") {
      options.env = argv[i + 1];
      i += 1;
    } else if (argv[i].startsWith("--env=")) {
      options.env = argv[i].slice("--env=".length);
    } else {
      throw new Error(`Unknown argument: ${argv[i]}`);
    }
  }
  return options;
}

/**
 * Replace each {{origin:<name>}} token. Stop with an error when the name has no origin.
 */
function substitute(text, origins, file) {
  return text.replace(TOKEN, (_, name) => {
    const origin = origins[name];
    if (typeof origin !== "string" || origin === "") {
      throw new Error(`${file}: the environment has no origin for "${name}".`);
    }
    return origin;
  });
}

async function copySource(srcDir, distDir, origins) {
  const entries = await readdir(srcDir, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const from = path.join(entry.parentPath, entry.name);
    const rel = path.relative(srcDir, from);
    const to = path.join(distDir, rel);
    await mkdir(path.dirname(to), { recursive: true });
    if (TEXT_EXTENSIONS.has(path.extname(entry.name)) || entry.name === "_headers") {
      await writeFile(to, substitute(await readFile(from, "utf8"), origins, path.join(srcDir, rel)));
    } else {
      await cp(from, to);
    }
  }
}

/**
 * Add the manifest fields that build_network.mjs needs. Values that src/ sets stay unchanged.
 */
function completeManifest(manifest, protocol) {
  const networks = Array.isArray(manifest.networks) ? manifest.networks : [];
  const first = networks[0] ?? {};
  manifest.llm_router = { ...(manifest.llm_router ?? {}) };
  manifest.llm_router.byok_router ??= DEFAULT_BYOK_ROUTER;
  manifest.linking ??= {
    protocol: `${protocol}-link/v1`,
    exports: networks.map((network) => ({
      network: network.name,
      front_man: network.front_man,
      aliases: [network.name, network.front_man],
      url: network.name,
    })),
    imports: [],
    link_updates: { mode: "browser-local" },
  };
  manifest.agent_mcp ??= {
    protocol: `${protocol}-agent-mcp/v1`,
    network: first.name,
    front_man: first.front_man,
    available: false,
    reason: "This is a static bundle; a public MCP facade requires an application host.",
  };
  if (manifest.actions) {
    manifest.actions.bridge = BRIDGE;
  }
  return manifest;
}

function headersFor(manifest) {
  const corsPaths = ["/agent-manifest.json", "/links.json", "/agent-mcp.json", "/.well-known/*"];
  for (const network of manifest?.networks ?? []) {
    corsPaths.push(`/${network.name}.network.json`);
  }
  const lines = [];
  for (const p of corsPaths) {
    lines.push(p, "  Access-Control-Allow-Origin: *");
  }
  lines.push("/runtime/sandbox-worker.js", `  Content-Security-Policy: ${SANDBOX_CSP}`);
  return `${lines.join("\n")}\n`;
}

async function buildSite(name, site, origins) {
  const siteDir = site.dir;
  const srcDir = path.join(siteDir, "src");
  const distDir = path.join(siteDir, "dist");
  await rm(distDir, { recursive: true, force: true });
  await mkdir(distDir, { recursive: true });

  const hasSource = await exists(srcDir);
  if (hasSource) {
    await copySource(srcDir, distDir, origins);
  }
  await cp(path.join(SKILL_DIR, "runtime"), path.join(distDir, "runtime"), { recursive: true });
  if (site.shared === true) {
    await cp("shared", path.join(distDir, "shared"), { recursive: true });
  }

  const manifestFile = path.join(distDir, "agent-manifest.json");
  let manifest = null;
  if (await exists(manifestFile)) {
    manifest = completeManifest(JSON.parse(await readFile(manifestFile, "utf8")), site.protocol);
    await writeFile(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
    for (const network of manifest.networks ?? []) {
      const hocon = path.join(distDir, `${network.name}.hocon`);
      if (!(await exists(hocon))) {
        throw new Error(`${name}: the manifest names network "${network.name}", but ${srcDir}/${network.name}.hocon does not exist.`);
      }
      const result = spawnSync(
        process.execPath,
        [path.resolve(SKILL_DIR, "scripts/build_network.mjs"), `${network.name}.hocon`, "--manifest", "agent-manifest.json"],
        { cwd: distDir, encoding: "utf8" },
      );
      process.stdout.write(result.stdout);
      process.stderr.write(result.stderr);
      if (result.status !== 0) {
        throw new Error(`${name}: build_network.mjs failed for ${network.name} with exit code ${result.status}.`);
      }
    }
  } else {
    console.log(
      `NOTE: ${name}: ${hasSource ? `${srcDir} has no agent-manifest.json` : `${srcDir} does not exist`}. ` +
        "The build copied the runtime only and did not run build_network.mjs.",
    );
  }

  const linksFile = path.join(distDir, "links.json");
  if (!(await exists(linksFile))) {
    const networks = Object.fromEntries((manifest?.networks ?? []).map((network) => [network.name, {}]));
    await writeFile(linksFile, `${JSON.stringify({ version: 1, networks }, null, 2)}\n`);
  }

  const headersFile = path.join(distDir, "_headers");
  const ownHeaders = (await exists(headersFile)) ? await readFile(headersFile, "utf8") : "";
  await writeFile(headersFile, headersFor(manifest) + ownHeaders);
  console.log(`Built ${name} into ${distDir}.`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const config = JSON.parse(await readFile("sites.config.json", "utf8"));
  const origins = config.environments[options.env];
  if (!origins) {
    throw new Error(`Unknown environment "${options.env}". Use one of: ${Object.keys(config.environments).join(", ")}.`);
  }
  for (const [name, site] of Object.entries(config.sites)) {
    await buildSite(name, site, origins);
  }
}

try {
  await main();
} catch (error) {
  console.error(`Build failed: ${error.message}`);
  process.exit(1);
}
