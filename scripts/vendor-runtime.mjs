// Copy the agentify-website skill from a clone of the contest repository into vendor/.
//
// Usage: node scripts/vendor-runtime.mjs <path-to-clone>
//
// The script refuses a clone whose HEAD is not the pinned commit. It copies
// skills/agentify-website/ without changes, writes vendor/agentic-web/SOURCE and writes
// vendor/agentic-web/checksums.json with the SHA-256 of each copied file.

import { execFileSync } from "node:child_process";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { PINNED_COMMIT, REPOSITORY_URL, SKILL_PATH, VENDOR_ROOT, hashTree } from "./runtime-pin.mjs";

async function main() {
  const clone = process.argv[2];
  if (!clone) {
    console.error("Usage: node scripts/vendor-runtime.mjs <path-to-clone>");
    process.exit(2);
  }

  const head = execFileSync("git", ["-C", clone, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  if (head !== PINNED_COMMIT) {
    console.error(`The clone HEAD is ${head}. The pinned commit is ${PINNED_COMMIT}.`);
    process.exit(1);
  }

  const status = execFileSync("git", ["-C", clone, "status", "--porcelain", "--", SKILL_PATH], { encoding: "utf8" });
  if (status.trim() !== "") {
    console.error(`The clone has local changes in ${SKILL_PATH}:\n${status}`);
    process.exit(1);
  }

  const target = path.join(VENDOR_ROOT, SKILL_PATH);
  await rm(VENDOR_ROOT, { recursive: true, force: true });
  await mkdir(path.dirname(target), { recursive: true });
  await cp(path.join(clone, SKILL_PATH), target, { recursive: true });

  const files = await hashTree(VENDOR_ROOT, [SKILL_PATH]);
  await writeFile(
    path.join(VENDOR_ROOT, "SOURCE"),
    `repository: ${REPOSITORY_URL}\ncommit: ${PINNED_COMMIT}\npath: ${SKILL_PATH}\nchanges: none\n`,
  );
  await writeFile(
    path.join(VENDOR_ROOT, "checksums.json"),
    `${JSON.stringify({ repository: REPOSITORY_URL, commit: PINNED_COMMIT, algorithm: "sha256", files }, null, 2)}\n`,
  );
  console.log(`Copied ${Object.keys(files).length} files from ${PINNED_COMMIT} into ${VENDOR_ROOT}.`);
}

await main();
