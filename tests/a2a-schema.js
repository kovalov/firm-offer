// The JSON Schema of A2A 1.0.1 for tests.
//
// tests/fixtures/a2a-v1.0.1.schema.json is the JSON Schema bundle that the A2A project
// publishes at https://a2a-protocol.org/v1.0.1/spec/a2a.json (SHA-256 ba4b702b…55d8dd,
// copied 18.12.2026). The tests do not download it.
//
// The $ref values of the bundle name files, such as "lf.a2a.v1.AgentSkill.jsonschema.json",
// but the bundle keeps the schemas under titles, such as "Agent Skill". validatorFor gives
// each schema the $id that the references use, so that every reference resolves.

import { readFileSync } from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";

const SCHEMA = JSON.parse(readFileSync(new URL("./fixtures/a2a-v1.0.1.schema.json", import.meta.url), "utf8"));
const PROTOBUF_TYPES = ["Struct", "Value", "Timestamp", "ListValue", "NullValue"];

/** Return a validator for one schema of the bundle, with every $ref resolved. */
export function validatorFor(title) {
  const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
  for (const [key, schema] of Object.entries(SCHEMA.definitions)) {
    const name = key.replace(/\s+/g, "");
    const prefix = PROTOBUF_TYPES.includes(name) ? "google.protobuf" : "lf.a2a.v1";
    ajv.addSchema({ ...schema, $id: `${prefix}.${name}.jsonschema.json` });
  }
  return ajv.getSchema(`lf.a2a.v1.${title.replace(/\s+/g, "")}.jsonschema.json`);
}
