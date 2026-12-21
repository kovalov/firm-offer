import test from "node:test";
import assert from "node:assert/strict";
import { installOptionsNetworks } from "../../sites/compare/src/options-networks.js";

const SHOPS = [
  { origin: "https://a.example", network: "a_offers", optionsNetwork: "a_options" },
  { origin: "https://b.example", network: "b_offers" },
];

function page() {
  const front = {
    tools: ["https://a.example/a_offers", "https://b.example/b_offers", "website_check_offers"],
    instructions: "Call a_offers and b_offers. For options call a_offers. Do not change a_offers_old.",
  };
  const network = {
    linkLabels: { "https://a.example/a_offers": "Shop A", "https://b.example/b_offers": "Shop B" },
    getAgentSpec: () => front,
  };
  return { front, network, before: structuredClone(front) };
}

test("round 2 changes the network and its name in the instructions, for a shop that has two", () => {
  const { front, network } = page();
  installOptionsNetworks({ network, frontAgent: "front", shops: SHOPS })(2);
  assert.deepEqual(front.tools, ["https://a.example/a_options", "https://b.example/b_offers", "website_check_offers"]);
  assert.equal(front.instructions, "Call a_options and b_offers. For options call a_options. Do not change a_offers_old.");
  assert.equal(network.linkLabels["https://a.example/a_options"], "Shop A");
});

test("round 1 gives the agent its first tools and instructions again", () => {
  const { front, network, before } = page();
  const setRound = installOptionsNetworks({ network, frontAgent: "front", shops: SHOPS });
  assert.deepEqual(front, before, "the agent does not change before the first message");
  setRound(2);
  setRound(1);
  assert.deepEqual(front, before);
});

test("a shop network that the agent does not have is an error", () => {
  const { front, network } = page();
  front.tools = ["https://b.example/b_offers"];
  assert.throws(() => installOptionsNetworks({ network, frontAgent: "front", shops: SHOPS }), /found no tool https:\/\/a\.example\/a_offers/);
});
