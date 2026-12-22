// Status claims: what a text says about the state of a shop, for example "Corner Gadget is
// confirmed". explain-guard.js compares these claims with the rows. This module is pure and
// reads English only.
//
// It reads a claim only from a sentence form that it knows: a shop, or a number of shops, and
// a status phrase in the same clause. It gives no claim for a condition ("if ...", "would
// ..."), a question, or a form that it does not know. So a usual text stays, and a false claim
// in unusual words can pass. The table on the page does not depend on this check.
//
// There are three kinds of claim:
// - "confirmed": "is confirmed", "gave a firm offer", "has it in stock";
// - "unconfirmed": "is not confirmed", "gave no signed offer";
// - "out_of_stock": "is out of stock", "is sold out".

const words = (text) => new Set(text.split(" "));

const BE = words("is are was were be been being remains remain stays stay");
const GIVE = words("gave give gives giving given made make makes has have had signed sign signs sent send sends provided provide provides offered offers offer issued issue issues returned return returns submitted submit submits show shows showed with got received promised promises presented presents holds");
const NEGATIVE = words("not no never neither nor none nothing nobody without failed fails unable refused refuses missing lacks lacked");
const HEDGE = words("if whether unless until would could can may might should must once when to");
// A condition can stand before the shop: "If Corner Gadget is confirmed later".
const CONDITION = words("if whether unless until when once");
const REPORT = words("writes wrote says said say claims claimed claim states stated tells told insists insisted reports reported according calls called");
const PRONOUN = words("it its they their them this that he she");
const ADJECTIVE = words("firm signed confirmed verified checked valid");
const OFFER = words("offer offers promise promises commitment commitments quote quotes");
const SHOP_NOUN = words("shop shops store stores seller sellers retailer retailers");
// "The signed answer of Northbeam Electronics is confirmed": also correct for "out of stock".
const ANSWER = words("answer answers statement statements reply replies signature signatures");
const NEW_SUBJECT = words("shops stores sellers retailers others other another none nobody nothing everyone everything rest");
const CLAUSE_BREAK = words("but while whereas however although though because so since ; ? . !");
const PUNCTUATION = words(", : ( ) | - > ; ? . !");
const ADVERB = words("now also both all each fully currently already indeed still therefore thus only officially then today shown listed marked as here clearly definitely really yet");
// The words that can stand between two statuses of the same shop: "is confirmed and has a firm offer".
const SAME_SUBJECT = words(", : ( and or also is are was were has have had made gave signed a an the its it with that their they both now therefore thus not no still");
// The words between a status and the shop after it: "confirmed offers in your limits: ...".
const STATUS_TAIL = words("offer offers promise promises shop shops store stores one ones in inside outside within your the a limits limit table page here today on this only both come comes came now stock price availability of");
const CONNECTOR = words("from by at of for with is are was were include includes : ( - |");
const LIMIT_WORDS = words("limit limits budget deadline maximum time date");
// A reason after a signed offer: "gave a signed offer, but it expired". Such a row is unconfirmed,
// and the words are correct.
const FAILED_OFFER = /\b(?:expired|expires|mismatch|invalid|forged|fake|failed|fails|not|no|wrong|different|another (?:city|item|product|shop|delivery))\b/;

// The number of words after an offer that can give the reason.
const REASON_LENGTH = 30;

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const COUNT_FILLER = new Set([...BE, ...GIVE, ...ADJECTIVE, ...OFFER, ...SHOP_NOUN, ...words("of the them these those a an its their now all both also have in stock it item us you")]);

const FIRST = 0xe000;
const LAST = 0xf8ff;
const PRIVATE_USE = /[\ue000-\uf8ff]/g;

const isShop = (token) => token !== undefined && token.length === 1 && token.charCodeAt(0) >= FIRST && token.charCodeAt(0) <= LAST;
const isPunctuation = (token) => PUNCTUATION.has(token);

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Put one private-use character in the place of each shop name. Two shops can have the same
 * name, so the result has a list of shop indexes for each character.
 */
function maskShops(text, shops) {
  const byName = new Map();
  const add = (name, index) => {
    if (!byName.has(name)) byName.set(name, new Set());
    byName.get(name).add(index);
  };
  shops.forEach(({ names }, index) => names.forEach((name) => name.trim() && add(name.trim().toLowerCase(), index)));
  const names = [...byName.keys()].sort((a, b) => b.length - a.length).slice(0, LAST - FIRST);
  const masks = [];
  const maskFor = (indexes) => String.fromCharCode(FIRST + masks.push([...indexes]) - 1);
  let rest = text.replace(PRIVATE_USE, " ");
  for (const name of names) {
    const mask = maskFor(byName.get(name));
    rest = rest.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])/?`, "giu"), ` ${mask} `);
  }
  // The first word of a name of two words or more, with its capital letter: "Volta".
  const short = new Map();
  shops.forEach(({ names: [name = ""] }, index) => {
    const first = /^(\p{Lu}[\p{L}\p{N}]{3,})\s/u.exec(name.trim())?.[1];
    if (first) short.set(first, [...(short.get(first) ?? []), index]);
  });
  for (const [name, indexes] of short) {
    if (indexes.length > 1 || masks.length > LAST - FIRST) continue;
    const mask = maskFor(indexes);
    rest = rest.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])(?! \\p{Lu})`, "gu"), ` ${mask} `);
  }
  return { rest, masks };
}

/** Split a text into sentences of lowercase words, shop characters and punctuation. */
function sentencesOf(text) {
  const plain = text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2010-\u2015\u2192=]+/g, " - ")
    .replace(/\s-+>?\s/g, " - ")
    .replace(/n't\b/gi, " not")
    .replace(/\bcannot\b/gi, "can not")
    .replace(/'s\b/gi, "")
    .replace(/\ball but\b|\bother than\b|\b(?:apart|aside) from\b/gi, "except")
    .replace(/\bout[\s-]+of[\s-]+stock\b|\bsold[\s-]+out\b/gi, "outofstock")
    .replace(/\bin[\s-]+stock\b/gi, "instock")
    .replace(/\bno longer\b/gi, "not")
    .replace(/\bnot (?:just|only|merely)\b/gi, "only");
  return plain
    .split(/\n+|(?<=[.!?])(?=\s|$)/)
    .map((sentence) => sentence.toLowerCase().match(/[\ue000-\uf8ff]|[\p{L}\p{N}]+|[,:()|;?.!-]/gu) ?? [])
    .filter((tokens) => tokens.length > 0 && tokens.at(-1) !== "?");
}

/** Read "A", "A and B" or "A, B and C" from a position. Return the shops and the next position. */
function groupAt(tokens, start, { commas = false } = {}) {
  const members = [];
  let at = start;
  let joinedByWord = false;
  let end = start;
  let lastStart = start;
  while (isShop(tokens[at])) {
    members.push(tokens[at]);
    lastStart = at;
    at += 1;
    end = at;
    let next = at;
    let word = false;
    while (["," , "and", "or", "nor", "&", "as", "well", "both"].includes(tokens[next])) {
      word ||= tokens[next] !== ",";
      next += 1;
    }
    if (next === at || !isShop(tokens[next])) break;
    // "Ask Corner Gadget, Volta Audio is confirmed": commas alone make a list only after a status.
    joinedByWord ||= word;
    at = next;
  }
  if (members.length > 1 && !joinedByWord && !commas) return { shops: members.slice(-1), start: lastStart, end };
  return { shops: members, start, end };
}

/** Return true when the shop at this position is not a subject: "cheaper than Corner Gadget". */
function isAside(tokens, at) {
  for (let i = at - 1; i >= Math.max(0, at - 5); i -= 1) {
    if (["than", "unlike", "except", "over", "after", "before", "besides", "instead", "against"].includes(tokens[i])) return true;
    if (isPunctuation(tokens[i]) || isShop(tokens[i]) || BE.has(tokens[i]) || tokens[i] === "and") return false;
  }
  return false;
}

/** Find the status phrases of a clause: { kind, start, end, giving }. */
function statusesOf(tokens) {
  const found = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === "outofstock") found.push({ kind: "out_of_stock", start: i, end: i + 1 });
    else if ((token === "confirm" || token === "verify") && (isShop(tokens[i + 1]) || (tokens[i + 1] === "the" && OFFER.has(tokens[i + 2])))) {
      // "The page did not confirm Corner Gadget."
      found.push({ kind: "confirmed", verb: true, start: i, end: i + 1 });
    } else if (token === "passed" && tokens.slice(i + 1, i + 5).some((next) => next === "check" || next === "checks")) {
      found.push({ kind: "confirmed", verb: true, start: i, end: i + 1 });
    } else if (token === "instock") found.push({ kind: "confirmed", stock: true, start: i, end: i + 1 });
    else if (ADJECTIVE.has(token) || token === "unconfirmed" || token === "unverified" || token === "offer") {
      // "a firm offer", "signed, confirmed offers", "signed an offer".
      let end = i;
      while (end < tokens.length && end - i < 5 && (ADJECTIVE.has(tokens[end]) || ["and", ",", "delivery"].includes(tokens[end]))) end += 1;
      if (token === "signed" && ["a", "an", "its", "the", "their", "no"].includes(tokens[end]) && OFFER.has(tokens[end + 1])) {
        found.push({ kind: "confirmed", offer: true, verb: true, no: tokens[end] === "no", start: i, end: end + 2 });
        i = end + 1;
      } else if (OFFER.has(tokens[end]) && end > i && token !== "unconfirmed" && token !== "unverified") {
        found.push({ kind: "confirmed", offer: true, start: i, end: end + 1 });
        i = end;
      } else if (token.startsWith("un")) {
        found.push({ kind: "unconfirmed", start: i, end: i + 1 });
      } else if (token === "confirmed" || token === "verified") {
        // "confirmed the stock", "confirmed its offer": the shop does it.
        const active = ["the", "its", "their", "stock"].includes(tokens[i + 1]) && !BE.has(tokens[i - 1]) && !BE.has(tokens[i - 2]);
        found.push({ kind: "confirmed", ...(active ? { verb: true } : {}), start: i, end: i + 1 });
      }
    }
  }
  // "Northbeam confirmed that the item is out of stock" is about the stock.
  return found.filter((status, n) => {
    const next = found[n + 1];
    if (status.kind !== "confirmed" || !next || next.kind !== "out_of_stock") return true;
    const between = tokens.slice(status.end, next.start);
    return !(between.length < 9 && !between.some((token) => isShop(token) || token === "and" || token === "," || token === "or"));
  });
}

/** Return true when the words before a status make it a statement: "is confirmed", "gave a firm offer". */
function isStated(tokens, status, from) {
  if (status.verb) return true;
  const before = tokens.slice(from, status.start);
  if (status.offer) return before.some((token) => GIVE.has(token) || NEGATIVE.has(token)) || [":", "(", "-", "|"].includes(before.at(-1));
  if (status.stock) return before.some((token) => BE.has(token) || GIVE.has(token)) || [":", "(", "-", "|"].includes(before.at(-1));
  let at = before.length - 1;
  while (at >= 0 && (ADVERB.has(before[at]) || NEGATIVE.has(before[at]) || ADJECTIVE.has(before[at]) || ["and", "a", "an", "the", "one", "of", "two", "three", "unconfirmed", "outofstock", ",", "or"].includes(before[at]))) {
    if (before[at] === "as") return true;
    at -= 1;
  }
  if (at < 0) return false;
  return BE.has(before[at]) || [":", "(", "-", "|"].includes(before[at]) || GIVE.has(before[at]);
}

/** Give the kind after the words before it: "not confirmed" is "unconfirmed". null: not a claim. */
function polarity(status, before) {
  const negatives = before.filter((token) => NEGATIVE.has(token)).length + (status.no ? 1 : 0);
  if (negatives > 1) return null;
  if (negatives === 1) return status.stock ? "out_of_stock" : status.kind === "confirmed" ? "unconfirmed" : null;
  return before.some((token) => HEDGE.has(token)) ? null : status.kind;
}

/** Cut the words before a status at the last "and", comma or colon that starts a new predicate. */
function lastPredicate(before) {
  for (let i = before.length - 1; i >= 0; i -= 1) {
    if (![",", ":", "and"].includes(before[i])) continue;
    if (before[i] === ":" || before.slice(i + 1).some((token) => BE.has(token) || GIVE.has(token))) return before.slice(i + 1);
  }
  return before;
}

/** Return true for "It is not true that", but not for "There is no doubt that". */
function isDenied(before) {
  const from = Math.max(...[",", "and", ":", "-", "|", "(", ")"].map((token) => before.lastIndexOf(token))) + 1;
  const words = before.slice(from);
  return words.some((token) => NEGATIVE.has(token)) && !words.includes("doubt");
}

/** Read a number of shops before a status: "two shops made firm offers", "no shop is confirmed". */
function countBefore(tokens, from, start) {
  for (let i = start - 1; i >= from; i -= 1) {
    const token = tokens[i];
    const previous = tokens[i - 1];
    const number = /^\d{1,3}$/.test(token) ? Number(token) : NUMBER_WORDS.indexOf(token);
    if (number >= 0) {
      if (["other", "another", "only", "first", "next", "of", "least", "most", "than"].includes(previous)) return null;
      // "One of the two confirmed shops": the first number counts.
      return { count: number };
    }
    if (["none", "nobody"].includes(token) || (["no", "neither"].includes(token) && ["shop", "shops", "store", "seller", "of", "one"].includes(tokens[i + 1]))) return { count: 0 };
    if (token === "all" || token === "every" || token === "each") {
      const next = tokens[i + 1];
      const aboutShops = SHOP_NOUN.has(next) || next === "of" || BE.has(next) || GIVE.has(next) || (next === "the" && SHOP_NOUN.has(tokens[i + 2]));
      if (aboutShops && !isShop(previous) && previous !== "not") return { all: true };
      continue;
    }
    if (token === "both" && !isShop(previous)) return { count: 2 };
    if (!COUNT_FILLER.has(token)) return null;
  }
  return null;
}

/** Return true for "in your limits" after a status. Then "no firm offer" can be correct. */
function hasLimitAfter(tokens, end) {
  const after = tokens.slice(end, end + 8);
  return after.some((token) => LIMIT_WORDS.has(token)) && after.some((token) => token === "your" || token === "the");
}

/**
 * Read the status claims of a text.
 *
 * shops: one { names } for each shop. The first name is the shop name.
 * Return a list of claims. A claim has a kind and one of these:
 * - shops: the indexes of the shops that the name can mean;
 * - count: a number of shops that have a confirmed offer;
 * - all: true for "all shops".
 * It can also have limited (the text speaks about the limits of the buyer), offer (the claim is
 * about an offer that failed the check later), reported (the words are the shop's own words) and
 * answer (the claim is about the answer or the signature of the shop).
 *
 * @param {string} text
 * @param {{ names: string[] }[]} shops
 */
export function statusClaims(text, shops) {
  // A Markdown link becomes its label. "https://" before a shop host is not a word.
  const flat = text.replace(/\]\([^()\s]*\)/g, " ").replace(/\[/g, " ");
  const { rest, masks } = maskShops(flat, shops);
  const claims = [];
  // The last subject of the text, for "It is confirmed."
  let subject = [];
  for (const sentence of sentencesOf(rest)) {
    let from = 0;
    for (let at = 0; at <= sentence.length; at += 1) {
      if (at < sentence.length && !CLAUSE_BREAK.has(sentence[at])) continue;
      // "and so is Corner Gadget"
      if (sentence[at] === "so" && (BE.has(sentence[at + 1]) || ["does", "did", "has"].includes(sentence[at + 1]))) continue;
      const clause = sentence.slice(from, at);
      if (clause.length > 0) subject = readClause(clause, sentence.slice(at, at + REASON_LENGTH), subject, claims);
      from = at + 1;
    }
  }
  return claims.map(({ shop, ...claim }) => (shop === undefined ? claim : { ...claim, shops: masks[shop.charCodeAt(0) - FIRST] }));
}

/** Add the claims of one clause to the list. Return its subject for the next clause. */
function readClause(tokens, afterClause, earlier, claims) {
  const statuses = statusesOf(tokens);
  let boundary = 0;
  let current = null;
  let last = null;

  statuses.forEach((status, n) => {
    const add = (shops, kind, extra = {}) => {
      if (kind === null || tokens.slice(boundary, status.start).some((token) => CONDITION.has(token))) return;
      const limited = hasLimitAfter(tokens, status.end);
      for (const shop of shops) claims.push({ shop, kind, ...(limited ? { limited } : {}), ...extra });
    };
    const nextStart = statuses[n + 1]?.start ?? tokens.length;

    // The nearest shop before the status, after the last status.
    let group = null;
    for (let i = boundary; i < status.start; i += 1) {
      if (!isShop(tokens[i])) continue;
      const read = groupAt(tokens, i);
      if (!isAside(tokens, read.start)) group = read;
      i = read.end - 1;
    }
    const gap = tokens.slice(group ? group.end : boundary, status.start);

    // The shops after the status: "a firm offer from Volta Audio", "Confirmed: Volta Audio".
    let at = status.end;
    while (at < nextStart && STATUS_TAIL.has(tokens[at]) && !(CONNECTOR.has(tokens[at]) && (isShop(tokens[at + 1]) || isShop(tokens[at + 2])))) at += 1;
    const connector = CONNECTOR.has(tokens[at]) ? tokens[at] : null;
    let forward = null;
    if (connector !== null) {
      let first = at + 1;
      while (["both", "the", "only", "shop", "shops"].includes(tokens[first])) first += 1;
      if (isShop(tokens[first]) && first < nextStart && !(isPunctuation(connector) && group)) {
        forward = groupAt(tokens, first, { commas: true });
        // "Confirmed: Volta Audio, Corner Gadget: not confirmed": the last name starts a new item.
        if ([":", "-", "|", "("].includes(tokens[forward.end]) && forward.shops.length > 1) forward.shops.pop();
      }
    } else if (!group && !status.offer && isShop(tokens[at]) && tokens[at - 1] !== "table") {
      // "The page confirmed Volta Audio."
      forward = groupAt(tokens, at);
    } else if (!group && tokens[at] === "," && isShop(tokens[at + 1])) {
      // "Only one shop is confirmed, Volta Audio."
      const list = groupAt(tokens, at + 1, { commas: true });
      if (list.end === tokens.length) forward = list;
    }

    let kind = null;
    if (forward) {
      let before = tokens.slice(group ? group.end : boundary, status.start);
      before = lastPredicate(before);
      const after = tokens.slice(forward.end, nextStart);
      const denied = after.slice(0, 6).some((token) => NEGATIVE.has(token)) && !["and", ",", ":"].includes(after[0]);
      kind = polarity(status, before);
      const heading = isPunctuation(connector ?? "");
      if (!denied || heading) add(forward.shops, kind, { ...(status.offer ? { offer: failedAfter(tokens.slice(forward.end, forward.end + REASON_LENGTH), afterClause) } : {}) });
      // "Volta Audio asked for a firm offer from Corner Gadget" says nothing about Volta Audio.
      current = forward.shops;
    } else if (group) {
      const blocked = gap.length > 12 || gap.some((token) => NEW_SUBJECT.has(token));
      if (!blocked && isStated(tokens, status, group.end)) {
        const neither = tokens[group.start - 1] === "neither" || (tokens[group.start - 1] === "not" && tokens[group.start - 2] !== "is");
        const before = lastPredicate(gap);
        kind = polarity(status, neither ? ["not", ...before] : before);
        // "It is not true that Corner Gadget is confirmed" is no claim.
        if (!neither && isDenied(tokens.slice(boundary, group.start))) kind = null;
        const reported = gap.some((token) => REPORT.has(token));
        add(group.shops, kind, {
          ...(status.offer ? { offer: failedAfter(tokens.slice(status.end, nextStart), afterClause) } : {}),
          ...(reported ? { reported } : {}),
          ...(gap.some((token) => ANSWER.has(token)) ? { answer: true } : {}),
        });
      } else if (blocked) {
        kind = countClaim(tokens, status, group.end, claims);
      }
      current = group.shops;
    } else if (current && n > 0 && gap.every((token) => SAME_SUBJECT.has(token))) {
      // "Volta Audio is confirmed and has a firm offer."
      if (isStated(tokens, status, boundary)) {
        kind = polarity(status, gap);
        add(current, kind, status.offer ? { offer: failedAfter([], afterClause) } : {});
      }
    } else if (!current && earlier.length > 0 && gap.length < 8 && (PRONOUN.has(gap[0]) || (gap[0] === "and" && PRONOUN.has(gap[1])) || ((BE.has(gap[0]) || GIVE.has(gap[0])) && gap.length > 0))) {
      // "Corner Gadget answered. It is confirmed."
      if (isStated(tokens, status, boundary) && !gap.some((token) => NEW_SUBJECT.has(token))) {
        kind = polarity(status, gap);
        add(earlier, kind, {
          ...(status.offer ? { offer: failedAfter([], afterClause) } : {}),
          ...(gap.some((token) => ANSWER.has(token)) ? { answer: true } : {}),
        });
      }
    } else {
      kind = countClaim(tokens, status, boundary, claims);
    }
    if (kind !== null) last = { kind, end: forward ? forward.end : status.end };
    boundary = forward ? forward.end : status.end;
  });

  // "Volta Audio is confirmed, and so is Corner Gadget." "Corner Gadget is not." "but not Volta Audio".
  const known = last ?? (statuses.length === 0 ? claims.at(-1) : null);
  if (known) {
    const tail = tokens.slice(last ? last.end : 0);
    const also = tail.findIndex((token, i) => (token === "so" || token === "as" || token === "like" || token === "does") && (isShop(tail[i + 1]) || (BE.has(tail[i + 1]) && isShop(tail[i + 2])) || (["does", "did", "has"].includes(tail[i + 1]) && isShop(tail[i + 2]))));
    if (also >= 0 && last) {
      const first = isShop(tail[also + 1]) ? also + 1 : also + 2;
      for (const shop of groupAt(tail, first).shops) claims.push({ shop, kind: known.kind });
    }
    if (known.kind === "confirmed") {
      const first = tail.findIndex(isShop);
      if (first >= 0) {
        const read = groupAt(tail, first);
        const after = tail.slice(read.end).join(" ");
        const before = tail.slice(0, first).join(" ");
        if (/^(?:is|are|did|does|has|was) not$/.test(after) || (after === "" && /^(?:, )?(?:and )?not$/.test(before))) {
          for (const shop of read.shops) claims.push({ shop, kind: "unconfirmed" });
        }
      }
    }
  }

  const named = tokens.filter(isShop);
  if (named.length === 0) return earlier;
  if (current) return current;
  return new Set(named).size === 1 ? [named[0]] : [];
}

/** Return true when the words after an offer say that the offer is not good. */
function failedAfter(rest, afterClause) {
  const all = [...rest, ...afterClause];
  const stop = all.findIndex(isShop);
  return FAILED_OFFER.test((stop < 0 ? all : all.slice(0, stop)).join(" "));
}

/** Add a claim about a number of shops. Return the kind of the status, or null. */
function countClaim(tokens, status, from, claims) {
  if (!isStated(tokens, status, from)) return null;
  const quantity = countBefore(tokens, from, status.start);
  if (quantity === null || tokens.slice(Math.max(0, from - 12), status.end + 12).includes("except")) return null;
  const before = tokens.slice(from, status.start);
  if (before.some((token) => HEDGE.has(token))) return null;
  const negative = before.some((token) => NEGATIVE.has(token)) && quantity.count !== 0;
  const kind = negative && status.kind === "confirmed" ? "unconfirmed" : status.kind;
  if (negative && status.kind !== "confirmed") return null;
  const limited = hasLimitAfter(tokens, status.end);
  claims.push({ kind, ...quantity, ...(limited ? { limited } : {}) });
  // "None of the shops is confirmed, and Volta Audio is not": no known last state.
  return quantity.count === 0 ? null : kind;
}
