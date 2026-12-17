// Canonical JSON: the exact text that a shop signs and that the comparison site checks.
// Object keys are sorted by UTF-16 code unit at each level. The text has no spaces.
// This module runs in the browser, in Pages Functions and in Node.

function write(value, parents) {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) throw new TypeError(`canonicalJson: ${value} is not a finite number`);
      return JSON.stringify(value);
    case "string":
      return JSON.stringify(value);
    case "object":
      break;
    default:
      throw new TypeError(`canonicalJson: a ${typeof value} is not a JSON value`);
  }

  if (parents.has(value)) throw new TypeError("canonicalJson: the value contains a cycle");
  parents.add(value);
  let text;
  if (Array.isArray(value)) {
    const items = [];
    for (let i = 0; i < value.length; i += 1) {
      if (!Object.hasOwn(value, i)) throw new TypeError(`canonicalJson: the array has no item at index ${i}`);
      items.push(write(value[i], parents));
    }
    text = `[${items.join(",")}]`;
  } else {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new TypeError("canonicalJson: only plain objects are JSON objects");
    }
    // The default sort compares UTF-16 code units, which is the canonical order.
    const keys = Object.keys(value).sort();
    text = `{${keys.map((key) => `${JSON.stringify(key)}:${write(value[key], parents)}`).join(",")}}`;
  }
  parents.delete(value);
  return text;
}

/**
 * Write a JSON value as canonical JSON. Throw TypeError for a value that JSON cannot hold.
 */
export function canonicalJson(value) {
  return write(value, new Set());
}
