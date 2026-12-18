// The A2A Agent Card of the comparison site (Task 24, step 2) against the A2A 1.0.1 schema.
//
// The schema and its validator are in tests/a2a-schema.js. The schema has no "required"
// lists. The proto (specification/a2a.proto at v1.0.1) marks the required fields with
// field_behavior REQUIRED, so this test checks those fields itself.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { environmentOrigins } from "../../scripts/origins.mjs";
import { validatorFor } from "../a2a-schema.js";

const CARD_SOURCE = readFileSync(new URL("../../sites/compare/src/.well-known/agent-card.json", import.meta.url), "utf8");
const CONFIG = JSON.parse(readFileSync(new URL("../../sites.config.json", import.meta.url), "utf8"));
const PROD = environmentOrigins(CONFIG, "prod");

// Fields with field_behavior REQUIRED in a2a.proto v1.0.1.
const REQUIRED = {
  card: ["name", "description", "supportedInterfaces", "version", "capabilities", "defaultInputModes", "defaultOutputModes", "skills"],
  interface: ["url", "protocolBinding", "protocolVersion"],
  skill: ["id", "name", "description", "tags"],
};

/** Return the names of the required fields that the object does not have, or has empty. */
function missing(object, fields) {
  return fields.filter((field) => {
    const value = object?.[field];
    return value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);
  });
}

function buildCard(environment) {
  const text = CARD_SOURCE.replace(/\{\{origin:([a-z0-9_-]+)\}\}/g, (_, name) => environment[name]);
  return JSON.parse(text);
}

const validateCard = validatorFor("Agent Card");

describe("A2A Agent Card", () => {
  test("the validator resolves the references and refuses a card that breaks the schema", () => {
    assert.equal(validateCard({ name: "x", capabilities: { streaming: "yes" } }), false);
    assert.ok(validateCard.errors.some((error) => error.instancePath === "/capabilities/streaming"), JSON.stringify(validateCard.errors));
    assert.equal(validateCard({ name: "x", url: "https://agent.example" }), false, "a field of A2A 0.3 is refused");
    assert.deepEqual(missing({}, REQUIRED.card), REQUIRED.card);
  });

  test("the card of the production build passes the A2A 1.0.1 schema", () => {
    const card = buildCard(PROD);
    assert.equal(validateCard(card), true, JSON.stringify(validateCard.errors, null, 2));
  });

  test("the card has every field that a2a.proto marks as required", () => {
    const card = buildCard(PROD);
    assert.deepEqual(missing(card, REQUIRED.card), []);
    for (const entry of card.supportedInterfaces) assert.deepEqual(missing(entry, REQUIRED.interface), [], JSON.stringify(entry));
    for (const skill of card.skills) assert.deepEqual(missing(skill, REQUIRED.skill), [], JSON.stringify(skill));
  });

  test("the preferred interface is the JSON-RPC binding of A2A 1.0 at /a2a of the API Worker over HTTPS", () => {
    const [preferred] = buildCard(PROD).supportedInterfaces;
    assert.deepEqual(preferred, { url: `${PROD.api}/a2a`, protocolBinding: "JSONRPC", protocolVersion: "1.0" });
    assert.equal(new URL(preferred.url).protocol, "https:");
  });

  test("the card claims no streaming, push notifications or extended card, because /a2a has none", () => {
    assert.deepEqual(buildCard(PROD).capabilities, { streaming: false, pushNotifications: false, extendedAgentCard: false });
  });

  test("the card source has only origin tokens of sites.config.json", () => {
    for (const [, name] of CARD_SOURCE.matchAll(/\{\{origin:([a-z0-9_-]+)\}\}/g)) assert.ok(name in PROD, name);
    assert.doesNotMatch(JSON.stringify(buildCard(PROD)), /127\.0\.0\.1|localhost|\{\{/);
  });
});
