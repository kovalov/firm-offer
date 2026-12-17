// Create the tables of a signing shop in its local D1 database and add its catalog.
//
// Usage: node scripts/shop-db.mjs <site> [--persist-to <dir>]
//   <site>        a site name from sites.config.json that has data/catalog.json, such as volta
//   --persist-to  the local state folder that "wrangler pages dev --persist-to" uses
//
// The script runs "wrangler d1 execute DB --local" from the site folder, so the
// d1_databases binding of the site's wrangler.toml applies. It is local only.
// Each run is safe to repeat. It creates missing tables, adds new items, applies changed
// titles, prices, delivery days and alternatives, and removes items that are no longer
// in the catalog. It keeps the live stock of each item that is already in the database.

import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WRANGLER = path.join(ROOT, "node_modules/.bin/wrangler");
export const CITIES = ["Kyiv", "Lviv", "Odesa", "Warsaw", "Berlin"];

function sqlText(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/**
 * Check one catalog item. Throw an error that names the item and the field.
 */
function checkItem(item, index) {
  const where = `catalog item ${index} (${item?.id ?? "no id"})`;
  if (typeof item?.id !== "string" || !/^[a-z0-9-]{1,64}$/.test(item.id)) throw new Error(`${where}: bad id`);
  if (typeof item.title !== "string" || item.title.trim() === "") throw new Error(`${where}: bad title`);
  if (!Number.isSafeInteger(item.price_minor) || item.price_minor <= 0) throw new Error(`${where}: bad price_minor`);
  if (!Number.isSafeInteger(item.stock) || item.stock < 0) throw new Error(`${where}: bad stock`);
  for (const city of CITIES) {
    const days = item.delivery_days?.[city];
    if (!Number.isSafeInteger(days) || days < 0) throw new Error(`${where}: bad delivery_days.${city}`);
  }
  if (item.alternative_id !== null && typeof item.alternative_id !== "string") {
    throw new Error(`${where}: bad alternative_id`);
  }
}

/**
 * Return the SQL that creates the tables and adds the catalog items.
 */
export async function seedSql(catalog) {
  if (!Array.isArray(catalog) || catalog.length === 0) throw new Error("The catalog must be a list of items.");
  catalog.forEach(checkItem);
  const ids = new Set(catalog.map((item) => item.id));
  if (ids.size !== catalog.length) throw new Error("Two catalog items have the same id.");
  for (const item of catalog) {
    if (item.alternative_id !== null && !ids.has(item.alternative_id)) {
      throw new Error(`catalog item ${item.id}: alternative_id ${item.alternative_id} is not in the catalog`);
    }
  }
  const schema = await readFile(path.join(ROOT, "shop-server/schema.sql"), "utf8");
  const rows = catalog.map((item) => {
    const days = JSON.stringify(Object.fromEntries(CITIES.map((city) => [city, item.delivery_days[city]])));
    const alternative = item.alternative_id === null ? "NULL" : sqlText(item.alternative_id);
    // A new item gets the catalog stock. An existing item keeps its live stock and gets
    // the catalog's title, price, delivery days and alternative.
    return (
      "INSERT INTO items (id, title, price_minor, stock, delivery_days, alternative_id) VALUES " +
      `(${sqlText(item.id)}, ${sqlText(item.title)}, ${item.price_minor}, ${item.stock}, ${sqlText(days)}, ${alternative}) ` +
      "ON CONFLICT(id) DO UPDATE SET title = excluded.title, price_minor = excluded.price_minor, " +
      "delivery_days = excluded.delivery_days, alternative_id = excluded.alternative_id;"
    );
  });
  // Remove the items that are no longer in the catalog. Stored offers keep their envelopes.
  const remove = `DELETE FROM items WHERE id NOT IN (${catalog.map((item) => sqlText(item.id)).join(", ")});`;
  return `${schema}\n${rows.join("\n")}\n${remove}\n`;
}

/**
 * Create the tables and add the catalog in the local D1 database of one site.
 */
export async function seedShop(siteName, { persistTo } = {}) {
  const config = JSON.parse(await readFile(path.join(ROOT, "sites.config.json"), "utf8"));
  const site = config.sites[siteName];
  if (!site) throw new Error(`Unknown site "${siteName}".`);
  const siteDir = path.join(ROOT, site.dir);
  const catalog = JSON.parse(await readFile(path.join(siteDir, "data/catalog.json"), "utf8"));
  const tmp = await mkdtemp(path.join(os.tmpdir(), "shop-db-"));
  try {
    const file = path.join(tmp, "seed.sql");
    await writeFile(file, await seedSql(catalog));
    const args = ["d1", "execute", "DB", "--local", "--file", file];
    if (persistTo) args.push("--persist-to", path.resolve(persistTo));
    const result = spawnSync(WRANGLER, args, {
      cwd: siteDir,
      encoding: "utf8",
      env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
    });
    if (result.status !== 0) {
      throw new Error(`wrangler d1 execute failed with exit code ${result.status}:\n${result.stdout}\n${result.stderr}`);
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

async function main(argv) {
  let siteName;
  let persistTo;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--persist-to") {
      persistTo = argv[i + 1];
      i += 1;
    } else if (!siteName) {
      siteName = argv[i];
    } else {
      throw new Error(`Unknown argument: ${argv[i]}`);
    }
  }
  if (!siteName) throw new Error("Usage: node scripts/shop-db.mjs <site> [--persist-to <dir>]");
  await seedShop(siteName, { persistTo });
  console.log(`Seeded the local D1 database of ${siteName}.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(`shop-db failed: ${error.message}`);
    process.exit(1);
  }
}
