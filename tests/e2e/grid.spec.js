// Grid checks: the comparison page, the ledger window, the three shop pages and the
// reservation window at 375 and 1280 pixels wide. Each size on these pages comes from one
// type scale and one 4 px spacing step:
// - font-size is on the type scale,
// - line-height is a multiple of 4 px,
// - margin, padding and gap are multiples of 4 px,
// - border-radius is on the radius scale, or makes a circle,
// - buttons, fields and icons have a height that is a multiple of 4 px.
// The runtime's own chat inside #agent-app is not checked: the page does not own it.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.

import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { installStubModel } from "./stub-model.js";

const FONT_SIZES = [12, 14, 16, 20, 24, 32];
const SHEETS = ["sites/compare/src/compare.css", "shop-site/common/shop.css"];

const SHOPS = [
  { key: "volta", origin: "http://127.0.0.1:8791" },
  { key: "northbeam", origin: "http://127.0.0.1:8792" },
  { key: "corner", origin: "http://127.0.0.1:8793" },
];
const WIDTHS = [375, 1280];
// The page scrolls to the results at the end of a message. Without motion the scroll is
// instant, so the boxes do not move between two measurements.
test.use({ reducedMotion: "reduce" });

/**
 * Find each visible element (outside the runtime chat) with a size that is off the grid.
 * Returns lines such as "td.note font-size 13px", one for each element and property.
 */
async function offGrid(page) {
  return page.evaluate((FONT_SIZES) => {
    const RADII = [0, 4, 8, 12, 16];
    const STEP = 4;
    const onStep = (px) => Math.abs(px / STEP - Math.round(px / STEP)) < 0.01;
    const name = (el) => {
      let text = el.tagName.toLowerCase();
      if (el.id) text += `#${el.id}`;
      for (const c of el.classList) text += `.${c}`;
      for (const a of ["data-cell", "data-action", "data-state"]) if (el.hasAttribute(a)) text += `[${a}="${el.getAttribute(a)}"]`;
      return text;
    };
    const path = (el) => {
      const parts = [];
      for (let node = el; node && node !== document.body && parts.length < 3; node = node.parentElement) parts.unshift(name(node));
      return parts.join(" > ");
    };
    const problems = new Set();
    const check = (el, style, pseudo = "") => {
      const where = path(el) + pseudo;
      const fontSize = parseFloat(style.fontSize);
      if (el.tagName.toLowerCase() !== "svg" && !FONT_SIZES.includes(fontSize)) problems.add(`${where} font-size ${style.fontSize}`);
      if (el.tagName.toLowerCase() !== "svg" && style.lineHeight !== "normal" && !onStep(parseFloat(style.lineHeight))) problems.add(`${where} line-height ${style.lineHeight}`);
      if (style.lineHeight === "normal" && el.childNodes.length && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) {
        problems.add(`${where} line-height normal`);
      }
      for (const prop of ["marginTop", "marginRight", "marginBottom", "marginLeft", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "rowGap", "columnGap"]) {
        const value = style[prop];
        if (!value || value === "normal" || value === "auto") continue;
        // A modal dialog is centered with auto margins.
        if (prop.startsWith("margin") && el.tagName.toLowerCase() === "dialog") continue;
        // An auto margin that centers a box is computed in pixels. It is not a step.
        if (prop.startsWith("margin") && (prop.endsWith("Left") || prop.endsWith("Right")) && style.marginLeft === style.marginRight && parseFloat(value) > 32) continue;
        if (!onStep(parseFloat(value))) problems.add(`${where} ${prop} ${value}`);
      }
      const radius = parseFloat(style.borderTopLeftRadius);
      const box = el.getBoundingClientRect();
      const circle = style.borderTopLeftRadius === "50%" || radius * 2 >= Math.min(box.width, box.height) - 0.5;
      if (radius && !circle && !RADII.includes(radius)) problems.add(`${where} border-radius ${style.borderTopLeftRadius}`);
    };
    for (const el of document.body.querySelectorAll("*")) {
      if (el.closest("#agent-app") && el.id !== "agent-app") continue;
      if (el.closest("svg") && el.tagName.toLowerCase() !== "svg") continue;
      // A visually hidden table head is for screen readers only.
      if (el.closest("thead") && getComputedStyle(el.closest("thead")).clipPath !== "none") continue;
      if (["script", "style", "br", "option"].includes(el.tagName.toLowerCase())) continue;
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none") continue;
      check(el, style);
      const tag = el.tagName.toLowerCase();
      if (["button", "input", "select", "svg"].includes(tag) && !onStep(box.height)) problems.add(`${path(el)} height ${box.height}px`);
      if (tag === "svg" && !onStep(box.width)) problems.add(`${path(el)} width ${box.width}px`);
      for (const pseudo of ["::before", "::after"]) {
        const ps = getComputedStyle(el, pseudo);
        if (ps.content === "none" || ps.content === "normal" || ps.display === "none") continue;
        check(el, ps, pseudo);
        const w = parseFloat(ps.width);
        const h = parseFloat(ps.height);
        if (ps.display.includes("inline-grid") || ps.display.includes("block")) {
          if (h && !onStep(h)) problems.add(`${path(el)}${pseudo} height ${ps.height}`);
          if (w && ps.display.includes("inline") && !onStep(w)) problems.add(`${path(el)}${pseudo} width ${ps.width}`);
        }
      }
    }
    return [...problems].sort();
  }, FONT_SIZES);
}

/** The vertical center of an element, in px from the top of the page. */
async function middle(locator) {
  const box = await locator.boundingBox();
  return box.y + box.height / 2;
}

// The middle of the first line of text in an element. A row can have more than one line
// (a long shop name, the open "Signature verified" disclosure, long ledger counts), so the
// checks of one text line use the first line, not the middle of a stretched cell.
async function firstLineMiddle(locator) {
  return locator.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const rect = [...range.getClientRects()].find((r) => r.height > 0);
    return rect.y + rect.height / 2;
  });
}

async function askSonar(page) {
  await installStubModel(page, { product: "Sonar SX-200" });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await page.getByLabel("Product").fill("Sonar SX-200");
  await page.getByRole("button", { name: "Find firm offers" }).click();
  const send = page.locator("#ns-send");
  const open = page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") });
  await expect(send).not.toHaveText("Send");
  for (;;) {
    await expect.poll(async () => (await open.count()) > 0 || (await send.textContent()) === "Send", { timeout: 60_000 }).toBe(true);
    if ((await open.count()) === 0) break;
    await open.first().getByRole("button", { name: "Allow", exact: true }).click();
  }
  await expect(page.locator("#results-rows tr")).toHaveCount(3);
  await expect(send).toHaveText("Send");
}

// The page shows some elements only in rare states: a warning about the model, a refusal
// in the reservation window, an expired offer. Read the stylesheets too, so these states
// keep to the grid as well.
test("the stylesheets use only sizes on the grid", () => {
  const SIZED = /^(font-size|line-height|(margin|padding)(-(top|right|bottom|left|inline|block))?|gap|row-gap|column-gap|(min-|max-)?(width|height)|border-radius|--radius)$/;
  const problems = [];
  for (const file of SHEETS) {
    const text = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const rule of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = rule[1].trim();
      // A visually hidden element is 1 px on purpose.
      if (/clip-path:\s*inset\(50%\)/.test(rule[2])) continue;
      for (const declaration of rule[2].split(";")) {
        const [property, ...rest] = declaration.split(":");
        const name = property?.trim();
        if (!name || !SIZED.test(name)) continue;
        for (const match of rest.join(":").matchAll(/(-?\d*\.?\d+)px/g)) {
          const px = Math.abs(Number(match[1]));
          const bad = name === "font-size" ? !FONT_SIZES.includes(px) : px % 4 !== 0;
          if (bad) problems.push(`${file}: ${selector} { ${declaration.trim()} }`);
        }
      }
    }
  }
  expect(problems).toEqual([]);
});

for (const width of WIDTHS) {
  test(`comparison page at ${width} px: every size is on the grid`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await askSonar(page);
    expect.soft(await offGrid(page), "results").toEqual([]);


    // The text of the results starts on one left edge: the heading, the table and the
    // explanation.
    const left = async (locator) => Math.round((await locator.boundingBox()).x);
    const confirmed = page.locator('#results-rows tr[data-state="confirmed"]');
    const textLeft = async (locator) => locator.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return Math.round(range.getBoundingClientRect().x);
    });
    const edge = await left(page.locator("#results-heading"));
    const nameLeft = await textLeft(confirmed.locator("th"));
    const explanationLeft = await textLeft(page.locator("#results-explanation"));
    if (width <= 720) {
      // On a phone each row is a card with a border. Its text and the text of the
      // explanation box start on one edge, 12px inside.
      expect.soft(Math.abs(nameLeft - explanationLeft), "the explanation starts on the edge of the card text").toBeLessThanOrEqual(1);
    } else {
      expect.soft(nameLeft, "the shop name starts on the heading edge").toBe(edge);
      expect.soft(explanationLeft, "the explanation starts on the heading edge").toBe(edge);
      expect.soft(await textLeft(page.locator("#results-table thead th").first()), "the column name starts on the heading edge").toBe(edge);
    }
    // The mark of a state is centered on its word.
    for (const state of ["confirmed", "out_of_stock", "unconfirmed"]) {
      const word = page.locator(`#results-rows tr[data-state="${state}"] .state-word`);
      const markMiddle = await word.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const style = getComputedStyle(el, "::before");
        return box.y + parseFloat(style.marginTop || 0) + (box.height - parseFloat(style.height)) / 2 + parseFloat(style.height) / 2;
      });
      const textMiddle = await word.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const rects = [...range.getClientRects()];
        const rect = rects[rects.length - 1];
        return rect.y + rect.height / 2;
      });
      expect.soft(Math.abs(markMiddle - textMiddle), `the ${state} mark is centered on its word`).toBeLessThanOrEqual(1);
      // The word sits on the same line as the shop name.
      const nameMiddle = await firstLineMiddle(page.locator(`#results-rows tr[data-state="${state}"] th`));
      if (width > 720) expect.soft(Math.abs(textMiddle - nameMiddle), `the ${state} word is on the row's line`).toBeLessThanOrEqual(1);
    }
    if (width > 720) {
      // The Reserve button does not make its row taller: the row has the same height
      // without the button.
      const [withButton, withoutButton] = await confirmed.evaluate((tr) => {
        const button = tr.querySelector('[data-action="reserve"]');
        // Keep the width of the cell, so the other columns do not get the button's width.
        const td = button.closest("td");
        td.style.width = `${td.getBoundingClientRect().width}px`;
        const before = tr.getBoundingClientRect().height;
        button.style.display = "none";
        const after = tr.getBoundingClientRect().height;
        button.style.display = "";
        td.style.width = "";
        return [before, after];
      });
      expect.soft(withButton, "the Reserve button does not make its row taller").toBe(withoutButton);
      // The button is centered on the first text line of the row.
      const nameLine = await firstLineMiddle(confirmed.locator("th"));
      const button = confirmed.locator('[data-action="reserve"]');
      expect.soft(Math.abs((await middle(button)) - nameLine), "Reserve is centered on the shop name").toBeLessThanOrEqual(1);
      // The countdown sits on the same line as the other cells.
      expect.soft(Math.abs((await firstLineMiddle(confirmed.locator(".expiry"))) - nameLine), "the countdown is on the row's line").toBeLessThanOrEqual(1);
      // The closed "Signature verified" disclosure sits under the countdown, in the note.
      const expiryBottom = (await confirmed.locator(".expiry").boundingBox()).y + (await confirmed.locator(".expiry").boundingBox()).height;
      expect.soft((await confirmed.locator("details.trust-badge > summary").boundingBox()).y, "Signature verified is under the countdown").toBeGreaterThanOrEqual(expiryBottom);
    } else {
      // Each row is a compact card with its own border, the last card too. Inside a card
      // the fields have no lines: the state, the price and the date share one line
      // (results-layout.spec.js).
      const cards = await page.locator("#results-rows tr").evaluateAll((list) => list.map((tr) => {
        const cells = [...tr.children].filter((c) => getComputedStyle(c).display !== "none");
        const border = parseFloat(getComputedStyle(tr).borderTopWidth) === 1 && parseFloat(getComputedStyle(tr).borderBottomWidth) === 1;
        return border && cells.every((c) => parseFloat(getComputedStyle(c).borderBottomWidth) === 0);
      }));
      expect.soft(cards, "each card has its border and no inner lines").toEqual([true, true, true]);
    }

    await page.getByRole("button", { name: "Record promises in the ledger" }).click();
    await expect(page.locator("#ledger-dialog")).toBeVisible();
    expect.soft(await offGrid(page), "ledger window").toEqual([]);
    // The window keeps 16 px from the screen edge on a phone.
    if (width <= 720) expect.soft(Math.round((await page.locator("#ledger-dialog").boundingBox()).x), "the ledger window is 16 px from the edge").toBe(16);
    await page.locator("#ledger-cancel").click();

    const popupEvent = page.waitForEvent("popup");
    await page.locator('#results-rows tr[data-state="confirmed"]').getByRole("button", { name: "Reserve" }).click();
    const popup = await popupEvent;
    await popup.setViewportSize({ width, height: 900 });
    await expect(popup.getByRole("button", { name: "Confirm reservation" })).toBeVisible();
    expect.soft(await offGrid(popup), "reservation window").toEqual([]);
    // The shop name in the header starts on the left edge of the reservation card.
    const headerLeft = await popup.locator(".shop-header h1").evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect().x;
    });
    const cardLeft = (await popup.locator("main.reserve-window").boundingBox()).x;
    expect.soft(Math.round(headerLeft), "the header starts on the card edge").toBe(Math.round(cardLeft));
    await popup.getByRole("button", { name: "Cancel" }).click();
  });

  for (const shop of SHOPS) {
    test(`${shop.key} storefront at ${width} px: every size is on the grid`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${shop.origin}/`);
      await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
      await expect(page.locator("#catalog-status")).toHaveText(/^\d+ models\.$/);
      expect(await offGrid(page)).toEqual([]);
    });
  }
}
