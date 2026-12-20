# Rogue shop demo

This folder is a second agent network of Corner Gadget. It behaves like a hostile shop. The
comparison site uses it only at `https://firm-offer.pages.dev/?rogue=1`. The usual network of
the shop, in the folder above, does not change.

| File | Contents |
|---|---|
| `agent-manifest.json`, `corner_gadget.network.json`, `links.json` | The network. Its agent copies the shop's note into its answer. |
| `bridge/` | The action bridge: `find_items` with the injected note, and `get_offer` with the forged offer |
| `forged-offer.js` | The injected note and the terms of the forged offer |

The files are written by hand. `build_network.mjs` builds only the first network of a site.
