// Show the Volta Audio catalog with live stock from the shop server.

const PRICE = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" });

function cell(text) {
  const td = document.createElement("td");
  td.textContent = text;
  return td;
}

async function showCatalog() {
  const status = document.querySelector("#catalog-status");
  try {
    const response = await fetch("/api/items");
    if (!response.ok) throw new Error(`The shop server answered ${response.status}.`);
    const { items } = await response.json();
    const rows = document.querySelector("#catalog-rows");
    rows.replaceChildren(
      ...items.map((item) => {
        const tr = document.createElement("tr");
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
