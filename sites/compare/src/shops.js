// The shops that the comparison site asks. The build replaces each {{origin:…}} token
// with the shop's origin for the environment. The page reads offers only from these
// origins, never from an address in the model's text.
// A signing shop has a second network, optionsNetwork, for the delivery options round
// (options-networks.js).
// demoItems: the items whose delivery a visitor can report on the page of the shop, as in
// demo-items.js of the shop (delivery-link.js).
// The page adds a "not asked" row for a listed shop that the assistant left out
// (unasked-shops.js), except for a shop with expected: false.

export const SHOPS = [
  { id: "volta", name: "Volta Audio", origin: "{{origin:volta}}", network: "volta_audio", optionsNetwork: "volta_delivery_options", demoItems: ["echo-mini"] },
  { id: "northbeam", name: "Northbeam Electronics", origin: "{{origin:northbeam}}", network: "northbeam_electronics", optionsNetwork: "northbeam_delivery_options" },
  { id: "corner", name: "Corner Gadget", origin: "{{origin:corner}}", network: "corner_gadget" },
];
