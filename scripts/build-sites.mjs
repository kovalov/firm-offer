// Build each site into sites/<site>/dist for one environment.
//
// Usage: node scripts/build-sites.mjs [--env local|test|prod]
//
// For each site in sites.config.json the script:
// 1. Copies sites/<site>/src/ into dist/ and replaces each {{origin:<name>}} token in text
//    files with the origin of <name> for the environment. A site with "shopSite": [<layer>, …]
//    in sites.config.json first gets the shared shop code of shop-site/<layer>/ in the same
//    way. Its own src/ comes last, so a file in src/ replaces a shared file of the same name.
//    The shared code reads the shop's name and catalog address from src/shop-config.js.
//    The layer "signing" needs the layer "common" (the shop window loads its shop.css).
// 2. Copies the vendored runtime into dist/runtime/ without changes. A site with
//    "shared": true in sites.config.json also gets the modules of shared/ in dist/shared/.
// 3. Adds the manifest fields that build_network.mjs at the pinned commit requires
//    (llm_router.byok_router, linking, agent_mcp, actions.bridge), when the site has a manifest.
// 4. Runs build_network.mjs for each network in the manifest. A site can have
//    two networks with different actions of actions.agentTools (buildNetwork).
// 5. Writes links.json (when src/ has none) and _headers.
//
// In the "test" environment, a site with "testShops": true in sites.config.json (the
// comparison site) also gets the test shops of the top-level "testShops" list: a tool of
// its front agent for each, their link labels, their origins in allowed_peers and their
// entries in shops.js. build_network.mjs refuses a tool whose origin is not in
// allowed_peers. So a shop with "allowedPeer": false is in allowed_peers for the build only,
// and the script removes it from the manifest after the build. The runtime must then refuse
// that tool. Other environments never get the test shops.

import { spawnSync } from "node:child_process";
import { access, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { environmentOrigins } from "./origins.mjs";
import { SKILL_DIR } from "./runtime-pin.mjs";
import { parseHocon } from "../vendor/agentic-web/skills/agentify-website/runtime/hocon.js";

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

/**
 * Run build_network.mjs for one network of a site.
 *
 * build_network.mjs builds only the first network of a manifest, and it refuses an action in
 * actions.agentTools that no agent of this network lists. So a site with two networks builds
 * each one in a copy of dist/, with a manifest that has this network only and the actions that
 * its agents list. The first network gives all files of the build. From another network, only
 * <network>.network.json goes into dist/. The published manifest keeps all networks and actions,
 * and checkAgentTools makes sure that an agent of some network lists each action.
 *
 * Return the names of the tools that the agents of the network list.
 */
async function buildNetwork(name, protocol, distDir, network, source, first) {
  const hocon = `${network.name}.hocon`;
  const config = parseHocon(await readFile(path.join(distDir, hocon), "utf8"));
  const listed = new Set((config.tools ?? []).flatMap((agent) => agent.tools ?? []));
  const many = source.networks.length > 1;
  const buildDir = many ? await mkdtemp(path.join(os.tmpdir(), "firm-offer-build-")) : distDir;
  try {
    if (many) {
      await cp(distDir, buildDir, { recursive: true });
      const manifest = structuredClone(source);
      manifest.networks = [network];
      if (manifest.actions?.agentTools) {
        manifest.actions.agentTools = manifest.actions.agentTools.filter((action) => listed.has(`website_${action}`));
      }
      await writeFile(path.join(buildDir, "agent-manifest.json"), `${JSON.stringify(completeManifest(manifest, protocol), null, 2)}\n`);
    }
    const result = spawnSync(
      process.execPath,
      [path.resolve(SKILL_DIR, "scripts/build_network.mjs"), hocon, "--manifest", "agent-manifest.json"],
      { cwd: buildDir, encoding: "utf8" },
    );
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    if (result.status !== 0) {
      throw new Error(`${name}: build_network.mjs failed for ${network.name} with exit code ${result.status}.`);
    }
    if (many && first) {
      const published = await readFile(path.join(distDir, "agent-manifest.json"));
      await cp(buildDir, distDir, { recursive: true });
      await writeFile(path.join(distDir, "agent-manifest.json"), published);
      // build_network.mjs copies manifest.linking to this file. It must name all networks too.
      const { linking } = JSON.parse(published);
      await writeFile(path.join(distDir, `.well-known/${protocol}.json`), `${JSON.stringify(linking, null, 2)}\n`);
    } else if (many) {
      await cp(path.join(buildDir, `${network.name}.network.json`), path.join(distDir, `${network.name}.network.json`));
    }
  } finally {
    if (many) await rm(buildDir, { recursive: true, force: true });
  }
  return listed;
}

/** Stop when no agent of any network lists an action of actions.agentTools. */
function checkAgentTools(name, manifest, listedByNetwork) {
  for (const action of manifest.actions?.agentTools ?? []) {
    if (!listedByNetwork.some((listed) => listed.has(`website_${action}`))) {
      throw new Error(`${name}: actions.agentTools lists ${action}, but no agent of any network lists website_${action} in its tools.`);
    }
  }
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

/**
 * Add the test shops to the copied sources of the comparison site in dist/.
 * The network file becomes JSON, which is also valid HOCON.
 */
async function addTestShops(distDir, testShops) {
  const manifestFile = path.join(distDir, "agent-manifest.json");
  const manifest = JSON.parse(await readFile(manifestFile, "utf8"));
  const network = manifest.networks[0];
  manifest.allowed_peers = [...(manifest.allowed_peers ?? []), ...testShops.map((shop) => shop.origin)];
  await writeFile(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);

  const hoconFile = path.join(distDir, `${network.name}.hocon`);
  const config = parseHocon(await readFile(hoconFile, "utf8"));
  const front = config.tools.find((agent) => agent.name === network.front_man);
  if (!front) throw new Error(`${hoconFile}: no agent named ${network.front_man}.`);
  const refs = testShops.map((shop) => `${shop.origin}/${shop.network}`);
  const firstOwnTool = front.tools.findIndex((tool) => !/^https?:/.test(tool));
  front.tools.splice(firstOwnTool < 0 ? front.tools.length : firstOwnTool, 0, ...refs);
  config.link_labels = { ...(config.link_labels ?? {}) };
  for (const shop of testShops) config.link_labels[`${shop.origin}/${shop.network}`] = shop.name;
  const line = /The shop tools are: ([^.]*)\./;
  if (!line.test(front.instructions)) throw new Error(`${hoconFile}: the instructions have no "The shop tools are:" line.`);
  front.instructions = front.instructions.replace(line, (_, names) => `The shop tools are: ${[names, ...testShops.map((shop) => shop.network)].join(", ")}.`);
  await writeFile(hoconFile, `${JSON.stringify(config, null, 2)}\n`);

  // expected: false: most tests do not ask these shops, so the page does not report them.
  const shopsFile = path.join(distDir, "shops.js");
  const entries = testShops.map(({ id, name, origin, network: shopNetwork }) => ({ id, name, origin, network: shopNetwork, expected: false }));
  await writeFile(
    shopsFile,
    `${await readFile(shopsFile, "utf8")}\n// Test shops of the "test" environment (scripts/build-sites.mjs).\nSHOPS.push(...${JSON.stringify(entries, null, 2)});\n`,
  );
}

/**
 * After build_network.mjs: remove the test shops with "allowedPeer": false from
 * allowed_peers of the built manifest.
 */
async function removeOutsiders(distDir, testShops) {
  const manifestFile = path.join(distDir, "agent-manifest.json");
  const manifest = JSON.parse(await readFile(manifestFile, "utf8"));
  const outsiders = new Set(testShops.filter((shop) => shop.allowedPeer !== true).map((shop) => shop.origin));
  manifest.allowed_peers = manifest.allowed_peers.filter((origin) => !outsiders.has(origin));
  await writeFile(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
}

async function buildSite(name, site, origins, testShops = []) {
  const siteDir = site.dir;
  const srcDir = path.join(siteDir, "src");
  const distDir = path.join(siteDir, "dist");
  await rm(distDir, { recursive: true, force: true });
  await mkdir(distDir, { recursive: true });

  for (const layer of site.shopSite ?? []) {
    const layerDir = path.join("shop-site", layer);
    if (!(await exists(layerDir))) throw new Error(`${name}: the shared shop layer ${layerDir} does not exist.`);
    await copySource(layerDir, distDir, origins);
  }
  const hasSource = await exists(srcDir);
  if (hasSource) {
    await copySource(srcDir, distDir, origins);
  }
  if ((site.shopSite ?? []).length > 0 && !(await exists(path.join(distDir, "shop-config.js")))) {
    throw new Error(`${name}: a site with shared shop layers needs ${srcDir}/shop-config.js.`);
  }
  if (site.testShops === true && testShops.length > 0) {
    await addTestShops(distDir, testShops);
  }
  await cp(path.join(SKILL_DIR, "runtime"), path.join(distDir, "runtime"), { recursive: true });
  if (site.shared === true) {
    await cp("shared", path.join(distDir, "shared"), { recursive: true });
  }

  const manifestFile = path.join(distDir, "agent-manifest.json");
  let manifest = null;
  if (await exists(manifestFile)) {
    const source = JSON.parse(await readFile(manifestFile, "utf8"));
    manifest = completeManifest(structuredClone(source), site.protocol);
    await writeFile(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
    const listedByNetwork = [];
    for (const [index, network] of (source.networks ?? []).entries()) {
      const hocon = path.join(distDir, `${network.name}.hocon`);
      if (!(await exists(hocon))) {
        throw new Error(`${name}: the manifest names network "${network.name}", but ${distDir}/${network.name}.hocon does not exist after the copy of ${srcDir} and its shop layers.`);
      }
      listedByNetwork.push(await buildNetwork(name, site.protocol, distDir, network, source, index === 0));
    }
    checkAgentTools(name, manifest, listedByNetwork);
  } else {
    console.log(
      `NOTE: ${name}: ${hasSource ? `${srcDir} has no agent-manifest.json` : `${srcDir} does not exist`}. ` +
        "The build copied the runtime only and did not run build_network.mjs.",
    );
  }

  if (site.testShops === true && testShops.length > 0) {
    await removeOutsiders(distDir, testShops);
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
  const origins = environmentOrigins(config, options.env);
  const testShops = options.env === "test" ? (config.testShops ?? []) : [];
  for (const [name, site] of Object.entries(config.sites)) {
    await buildSite(name, site, origins, testShops);
  }
}

try {
  await main();
} catch (error) {
  console.error(`Build failed: ${error.message}`);
  process.exit(1);
}
