// The shops that the comparison site asks. The build replaces each {{origin:…}} token
// with the shop's origin for the environment. The page reads offers only from these
// origins, never from an address in the model's text.
// The page adds a "not asked" row for a listed shop that the assistant left out
// (unasked-shops.js), except for a shop with expected: false.

export const SHOPS = [
  { id: "volta", name: "Volta Audio", origin: "{{origin:volta}}", network: "volta_audio" },
  { id: "northbeam", name: "Northbeam Electronics", origin: "{{origin:northbeam}}", network: "northbeam_electronics" },
  { id: "corner", name: "Corner Gadget", origin: "{{origin:corner}}", network: "corner_gadget" },
];
