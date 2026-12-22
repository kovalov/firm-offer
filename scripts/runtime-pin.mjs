// The pinned copy of the contest runtime and helpers that the vendor and check scripts share.

import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

export const REPOSITORY_URL = "https://github.com/cognizant-ai-labs/agentic-web.git";
export const PINNED_COMMIT = "a54a1e499ad0f8166752795cb13210b87b4eb0e9";
export const SHORT_COMMIT = PINNED_COMMIT.slice(0, 7);
export const SKILL_PATH = "skills/agentify-website";
export const VENDOR_ROOT = "vendor/agentic-web";
export const SKILL_DIR = path.join(VENDOR_ROOT, SKILL_PATH);
export const RUNTIME_PREFIX = `${SKILL_PATH}/runtime/`;

/**
 * Return the SHA-256 of a file as a hex string.
 */
export async function sha256File(file) {
  return createHash("sha256").update(await readFile(file)).digest("hex");
}

/**
 * List all files below a folder, as paths relative to that folder with "/" separators.
 */
export async function listFiles(root) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();
}

/**
 * Hash each file below root/<sub> for each sub. Keys are paths relative to root.
 */
export async function hashTree(root, subs) {
  const files = {};
  for (const sub of subs) {
    for (const rel of await listFiles(path.join(root, sub))) {
      const key = `${sub}/${rel}`;
      files[key] = await sha256File(path.join(root, key));
    }
  }
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
