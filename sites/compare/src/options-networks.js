// The networks that the front agent asks in each round.
//
// A signing shop publishes two networks: firm offers (network in shops.js) and delivery
// options (optionsNetwork). With one network for both, some shop agents asked for a city that
// the round 1 request gave, and signed no offer. The page knows the round before the message starts, so code
// and not the model selects the network. The checks stay the same: consent and the gate work
// with the shop's host. So "Always allow" in round 1 counts for both networks of the shop.

/**
 * Prepare the tools and the instructions of the front agent for each round.
 *
 * network: the compiled network of this page. frontAgent: the name of its front agent.
 * shops: the list of shops of the page. Call it after installRogueDemo.
 * Return setRound(round): 2 selects the delivery options networks, any other number the
 * usual networks. Call it when a message starts, before the runtime reads the agent.
 */
export function installOptionsNetworks({ network, frontAgent, shops }) {
  const front = network.getAgentSpec(frontAgent);
  const usual = { tools: front.tools, instructions: front.instructions };
  const options = { tools: [...front.tools], instructions: front.instructions };
  for (const shop of shops) {
    if (!shop.optionsNetwork) continue;
    const from = `${shop.origin}/${shop.network}`;
    const to = `${shop.origin}/${shop.optionsNetwork}`;
    if (!options.tools.includes(from)) throw new Error(`The delivery options round found no tool ${from}.`);
    options.tools = options.tools.map((ref) => (ref === from ? to : ref));
    // The runtime makes the tool name from the last part of the network's address.
    options.instructions = options.instructions.replace(new RegExp(`\\b${shop.network}\\b`, "g"), shop.optionsNetwork);
    network.linkLabels[to] = network.linkLabels[from];
  }
  return function setRound(round) {
    Object.assign(front, round === 2 ? options : usual);
  };
}
