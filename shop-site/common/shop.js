// Show the shop's catalog. CATALOG_URL in shop-config.js gives its address: the live
// stock from the shop server, or a static file for a shop without a server.

import { CATALOG_URL } from "./shop-config.js";

const PRICE = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" });

function cell(text) {
  const td = document.createElement("td");
  td.textContent = text;
  return td;
}

export async function showCatalog() {
  const status = document.querySelector("#catalog-status");
  try {
    const response = await fetch(CATALOG_URL);
    if (!response.ok) throw new Error(`The shop server answered ${response.status}.`);
    const { items } = await response.json();
    const rows = document.querySelector("#catalog-rows");
    rows.replaceChildren(
      ...items.map((item) => {
        const tr = document.createElement("tr");
        tr.dataset.stock = item.stock > 0 ? "in" : "out";
        tr.append(cell(item.title), cell(PRICE.format(item.price_eur)), cell(item.stock > 0 ? "In stock" : "Out of stock"));
        return tr;
      }),
    );
    document.querySelector("#catalog").hidden = false;
    status.textContent = `${items.length} models.`;
  } catch (error) {
    status.textContent = "The catalog could not load. Try again later.";
    console.warn("Catalog load failed", error);
  }
}

showCatalog();
