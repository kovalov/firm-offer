// The two networks of each signing shop: firm offers (round 1) and delivery options (round 2).
// In live runs, instructions for the delivery options in the round 1 network made 8 of 99 shop
// agents answer without a signed offer. Most of them asked for the city that the request gave.
// Without these instructions it was 0 of 80. So the round 1
// network must not name the delivery options.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseHocon } from "../../vendor/agentic-web/skills/agentify-website/runtime/hocon.js";

const SHOPS = [
  { dir: "sites/shop-volta/src", offers: "volta_audio", options: "volta_delivery_options" },
  { dir: "sites/shop-northbeam/src", offers: "northbeam_electronics", options: "northbeam_delivery_options" },
];
const root = new URL("../../", import.meta.url);
const read = (file) => readFileSync(new URL(file, root), "utf8");

for (const { dir, offers, options } of SHOPS) {
  test(`${offers}: the firm offer network does not name the delivery options`, () => {
    const text = read(`${dir}/${offers}.hocon`);
    assert.doesNotMatch(text, /delivery options|_options/i);
    assert.deepEqual(parseHocon(text).tools[0].tools, ["website_find_items", "website_request_offer", "website_get_offer"]);
  });

  for (const [network, action] of [[offers, "website_request_offer"], [options, "website_request_options"]]) test(`${network}: the agent asks for the offer in its first step, with no catalog step before it`, () => {
    // In a replay of 60 calls on the production address, 5 agents asked for the city after the
    // catalog step, although the request gave it. Without that step it was 0 of 60.
    const { instructions } = parseHocon(read(`${dir}/${network}.hocon`)).tools[0];
    const steps = instructions.slice(instructions.indexOf("How to work:"));
    const step = `2. Call ${action} with the product words and the delivery city from the request.`;
    assert.ok(steps.includes(step));
    assert.ok(!steps.slice(0, steps.indexOf(step)).includes("website_find_items"));
  });

  test(`${offers}: each action description fits the network that has no delivery options`, () => {
    // Both networks get the same description of website_find_items. A hint to read the catalog
    // first, or the name of an action of the other network, brings the catalog step back.
    const actions = read("shop-site/signing/offer-actions.js");
    const find = actions.slice(actions.indexOf('name: "find_items"'), actions.indexOf('name: "request_offer"'));
    assert.doesNotMatch(find, /website_request_|Call it/);
  });

  test(`${options}: the delivery options network cannot make a single offer`, () => {
    const [agent] = parseHocon(read(`${dir}/${options}.hocon`)).tools;
    // No website_find_items: the catalog step comes before the city failures.
    assert.deepEqual(agent.tools, ["website_request_options", "website_get_offer_options"]);
    assert.match(agent.instructions, /OFFER: <ref>/);
  });

  test(`${dir}: the manifest publishes the firm offer network first`, () => {
    const { networks } = JSON.parse(read(`${dir}/agent-manifest.json`));
    assert.deepEqual(networks.map((network) => network.name), [offers, options]);
  });
}
