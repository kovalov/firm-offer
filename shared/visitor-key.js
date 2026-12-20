// The visitor of a request, for the limits of the model proxy (worker/src/proxy.js) and of
// "Shop owner (demo)" (shop-server/demo-stock.js).

/**
 * Return the part of the address that identifies a visitor: the full IPv4 address, or
 * the first four groups (the /64 prefix) of an IPv6 address.
 */
export function visitorKey(ip) {
  if (!ip.includes(":")) return ip;
  // An IPv4-mapped IPv6 address, such as ::ffff:203.0.113.9, is one IPv4 visitor.
  if (ip.includes(".")) return ip.slice(ip.lastIndexOf(":") + 1);
  const [head, tail = ""] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right] : left;
  return groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":") + "::/64";
}
