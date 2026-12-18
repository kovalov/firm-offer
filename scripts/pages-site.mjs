// Arguments for "wrangler pages dev" that the site's wrangler.toml cannot give.
//
// wrangler 4.175 "pages dev" reads the project name and the output folder from
// wrangler.toml, but it does not apply the [vars] and [[d1_databases]] of the file.
// So scripts/dev.mjs and the HTTP tests give the D1 binding on the command line. The
// database id must be the id in wrangler.toml: "wrangler d1 execute --local" uses that
// id, and both commands must open the same local database file.

import { access, readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Return ["--d1", "<binding>=<database_id>", ...] for each D1 database in the site's
 * wrangler.toml, or [] when the site has no wrangler.toml.
 */
export async function d1Args(siteDir) {
  const file = path.join(siteDir, "wrangler.toml");
  try {
    await access(file);
  } catch {
    return [];
  }
  const text = await readFile(file, "utf8");
  const args = [];
  for (const block of text.split(/^\[\[d1_databases\]\]\s*$/m).slice(1)) {
    const binding = block.match(/^binding\s*=\s*"([^"]+)"/m)?.[1];
    const id = block.match(/^database_id\s*=\s*"([^"]+)"/m)?.[1];
    if (!binding || !id) throw new Error(`${file}: each [[d1_databases]] needs binding and database_id.`);
    args.push("--d1", `${binding}=${id}`);
  }
  return args;
}

/**
 * Return ["--service", "<binding>=<service>", ...] for each [[services]] block in the site's
 * wrangler.toml, or [] when the site has no wrangler.toml. "wrangler pages dev" finds the
 * service in the local dev registry, so the Worker must run in "wrangler dev" on the same
 * computer. "wrangler pages deploy" reads the same blocks from wrangler.toml.
 */
export async function serviceArgs(siteDir) {
  const file = path.join(siteDir, "wrangler.toml");
  try {
    await access(file);
  } catch {
    return [];
  }
  const text = await readFile(file, "utf8");
  const args = [];
  for (const block of text.split(/^\[\[services\]\]\s*$/m).slice(1)) {
    const binding = block.match(/^binding\s*=\s*"([^"]+)"/m)?.[1];
    const service = block.match(/^service\s*=\s*"([^"]+)"/m)?.[1];
    if (!binding || !service) throw new Error(`${file}: each [[services]] needs binding and service.`);
    args.push("--service", `${binding}=${service}`);
  }
  return args;
}
