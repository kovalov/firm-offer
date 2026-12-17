// Compare each runtime copy in the built sites with vendor/agentic-web/checksums.json.
//
// Usage: node scripts/check-runtime.mjs
//
// Exit code 0: the vendored files and every dist/runtime copy match the pinned commit.
// Exit code 1: a file is changed, missing or extra, or the script found no runtime copy.

import { access, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { PINNED_COMMIT, RUNTIME_PREFIX, SHORT_COMMIT, VENDOR_ROOT, listFiles, sha256File } from "./runtime-pin.mjs";

const FIXTURE_SITES = "tests/e2e/fixtures/sites";

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function runtimeCopies() {
  const config = JSON.parse(await readFile("sites.config.json", "utf8"));
  const dirs = Object.values(config.sites).map((site) => path.join(site.dir, "dist", "runtime"));
  if (await exists(FIXTURE_SITES)) {
    for (const entry of await readdir(FIXTURE_SITES, { withFileTypes: true })) {
      if (entry.isDirectory()) dirs.push(path.join(FIXTURE_SITES, entry.name, "dist", "runtime"));
    }
  }
  const found = [];
  for (const dir of dirs) {
    if (await exists(dir)) found.push(dir);
  }
  return found;
}

async function compareTree(label, dir, expected, ignored = []) {
  const problems = [];
  const actual = new Set((await listFiles(dir)).filter((rel) => !ignored.includes(rel)));
  for (const [rel, hash] of Object.entries(expected)) {
    const file = path.join(dir, rel);
    if (!actual.has(rel)) {
      problems.push(`missing: ${file}`);
    } else if ((await sha256File(file)) !== hash) {
      problems.push(`changed: ${file}`);
    }
    actual.delete(rel);
  }
  for (const rel of actual) {
    problems.push(`extra: ${path.join(dir, rel)}`);
  }
  if (problems.length === 0) console.log(`ok: ${label}`);
  return problems;
}

async function main() {
  const checksums = JSON.parse(await readFile(path.join(VENDOR_ROOT, "checksums.json"), "utf8"));
  if (checksums.commit !== PINNED_COMMIT) {
    console.error(`checksums.json names commit ${checksums.commit}. The pinned commit is ${PINNED_COMMIT}.`);
    return 1;
  }

  // The vendor script writes SOURCE and checksums.json. They have no checksum.
  const problems = await compareTree(VENDOR_ROOT, VENDOR_ROOT, checksums.files, ["SOURCE", "checksums.json"]);

  const runtime = Object.fromEntries(
    Object.entries(checksums.files)
      .filter(([key]) => key.startsWith(RUNTIME_PREFIX))
      .map(([key, hash]) => [key.slice(RUNTIME_PREFIX.length), hash]),
  );
  if (Object.keys(runtime).length === 0) {
    console.error(`checksums.json has no files below ${RUNTIME_PREFIX}.`);
    return 1;
  }

  const copies = await runtimeCopies();
  if (copies.length === 0) {
    console.error("No runtime copy found. Run: npm run build -- --env local");
    return 1;
  }
  for (const dir of copies) {
    problems.push(...(await compareTree(dir, dir, runtime)));
  }

  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    console.error(`runtime copies do not match ${SHORT_COMMIT}: ${problems.length} problem(s)`);
    return 1;
  }
  console.log(`runtime copies match ${SHORT_COMMIT} (${copies.length} copies, ${Object.keys(runtime).length} files each)`);
  return 0;
}

process.exitCode = await main();
