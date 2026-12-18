// Links in the explanation: the model often writes Markdown links such as
// "[Volta Audio](https://voltaudio-shop.pages.dev)". The page shows text, never HTML, so
// without this module the buyer sees the raw Markdown.
//
// linkParts splits the text into parts. A Markdown link becomes a link part only when the
// origin of its address is in the list of shop origins. The href is then the origin from
// the list, never the address from the model's text. Any other Markdown link becomes its
// label as text. This module is pure. It runs in the browser and in Node.

// As in CommonMark, the address has no spaces and may hold one level of balanced round
// brackets, such as "javascript:alert(1)". So "([name](address))" keeps its outer brackets.
// An address with an unbalanced bracket is not a link, and its text stays as it is.
const MARKDOWN_LINK = /\[([^\]\n]+)\]\(((?:[^\s()\[\]]|\([^\s()]*\))*)\)/g;

/** Return the origin of an http or https address, or null. */
function originOf(address) {
  try {
    const url = new URL(address);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Split text into parts: { text } or { text, href }.
 *
 * text: the explanation.
 * origins: the shop origins that the table shows, such as "https://voltaudio-shop.pages.dev".
 * Return the parts in order. Neighbouring text parts are joined. An empty text gives [].
 */
export function linkParts(text, origins) {
  const allowed = new Set(origins.map(originOf).filter(Boolean));
  const parts = [];
  const pushText = (value) => {
    if (!value) return;
    const last = parts.at(-1);
    if (last && !last.href) last.text += value;
    else parts.push({ text: value });
  };
  const source = String(text ?? "");
  let at = 0;
  for (const match of source.matchAll(MARKDOWN_LINK)) {
    pushText(source.slice(at, match.index));
    const [, label, address] = match;
    const origin = originOf(address);
    if (origin && allowed.has(origin)) parts.push({ text: label, href: origin });
    else pushText(label);
    at = match.index + match[0].length;
  }
  pushText(source.slice(at));
  return parts;
}
