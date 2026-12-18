// Unit tests for scripts/origins.mjs: the API origin is the origin of the comparison site.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { environmentOrigins } from "../../scripts/origins.mjs";

const CONFIG = JSON.parse(readFileSync(new URL("../../sites.config.json", import.meta.url), "utf8"));

test("in each environment of sites.config.json the API origin is the comparison site", () => {
  for (const env of Object.keys(CONFIG.environments)) {
    const origins = environmentOrigins(CONFIG, env);
    assert.equal(origins.api, CONFIG.environments[env].compare, env);
  }
  assert.equal(environmentOrigins(CONFIG, "prod").api, "https://firm-offer.pages.dev");
});

test("an environment that sets its own API origin, or has no comparison site, is an error", () => {
  assert.throws(() => environmentOrigins({ environments: { x: { compare: "https://a.example", api: "https://b.example" } } }, "x"), /sets "api"/);
  assert.throws(() => environmentOrigins({ environments: { x: { volta: "https://v.example" } } }, "x"), /no origin for "compare"/);
  assert.throws(() => environmentOrigins(CONFIG, "nope"), /Unknown environment "nope"/);
});
