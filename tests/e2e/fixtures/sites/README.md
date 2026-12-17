# Test shops for the failure tests (Task 8)

These static sites take part only in the `test` environment. `node scripts/dev.mjs --env test`
serves each folder with the runtime's `serve_site.mjs` on the port in `sites.config.json`
(`testShops`). `npm run build -- --env test` adds them to the comparison site: tools of
`firm_offer_assistant`, link labels, `allowed_peers` (not for the outsider shop) and `shops.js`.

| Folder | Port | Network | What it tests |
|---|---|---|---|
| `broken-shop` | 8794 | `fixture_broken` | The network has no agents, so the runtime finds no front agent. |
| `loop-shop` | 8795 | `fixture_loop` | The agent lists its own network as a tool. The runtime removes it (`composition_skip`). |
| `outsider-shop` | 8796 | `fixture_outsider` | The comparison site lists the tool, but not the origin in `allowed_peers`. |
| `echo-two-shop` | 8797 | `fixture_echo_two` | Answers with text and gives no offer. |
| `echo-three-shop` | 8798 | `fixture_echo_three` | Answers with text and gives no offer. |

The network files are written by hand, not by `build_network.mjs`: the build refuses a network
with no front agent. The sites share no actions, so they need no bridge. The network names
differ, because the runtime names a partner tool by the path of its URL.
