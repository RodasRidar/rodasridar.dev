/**
 * Resolves the client IP the chat rate limit is keyed on.
 *
 * TRUST BOUNDARY. This module validates nothing about where the header came from. It trusts a guarantee
 * made by the platform, and that guarantee is the only thing making the result a safe rate-limit key.
 * Vercel's documentation (https://vercel.com/docs/headers/request-headers) says of x-forwarded-for:
 * "Vercel overwrites this header and does not forward external IPs to prevent IP spoofing." x-real-ip is
 * documented as identical. The trust is therefore valid ONLY while the request reached this handler
 * through Vercel's edge. Under `next dev`, `next start`, a self-hosted deployment, or behind any other
 * proxy, x-forwarded-for is whatever the client chose to send, a route handler cannot tell the difference
 * by inspecting the request, and the rate limit becomes decorative: rotate the header, get a fresh bucket.
 * Anyone moving this endpoint off Vercel must re-read this paragraph and re-establish the guarantee first.
 *
 * It takes the Request, not just Headers, because that is what the route handler holds and a plain
 * Request is trivial to build in an offline test.
 *
 * Returns undefined, never a placeholder such as "unknown". A shared placeholder would put every
 * unidentified visitor in one rate-limit bucket, so a single one of them would exhaust the limit for all.
 * What to do with undefined is the caller's decision (refuse, or apply a stricter shared policy on
 * purpose), and the signature forces that decision to be made explicitly.
 *
 * The RESULT IS A CANONICAL FORM, not the text that arrived. It is used as a rate-limit bucket key, and one
 * address has many spellings: `2001:db8::1`, `2001:0db8::1` and `2001:db8:0:0:0:0:0:1` are the same client.
 * Keyed on the raw text, that client gets a fresh ten messages for each spelling. Found by the independent
 * verifier of 006de2f, which measured three distinct keys for one address. So IPv6 is expanded to eight
 * four-digit groups, and an IPv4-mapped address (`::ffff:1.2.3.4`) resolves to the IPv4 it represents,
 * because it IS that client and belongs in that client's bucket. The expanded form is deliberately not
 * re-compressed: one deterministic spelling is what a key needs, and a full RFC 5952 compressor is more
 * code to get wrong than the problem is worth. `::1.2.3.4`, the deprecated IPv4-COMPATIBLE notation, is
 * left as an IPv6 address: it is not how any real client is addressed, and conflating it with the mapped
 * form would be guessing.
 */

// Leftmost entry: in a proxy chain each hop appends the address it received the request from, so the
// leftmost is the original client. On Vercel the header holds a single overwritten value anyway.
// Only the first entry is ever examined: skipping a malformed one to reach a later, valid one would let
// a client pick which entry is read.

// Plausibility check, not an RFC validator. It accepts dotted-quad IPv4 (0-255, no leading zeros) and
// IPv6 in compressed or full form, including an embedded IPv4 tail (::ffff:1.2.3.4). It strips a port
// from IPv4 ("1.2.3.4:5678") and from bracketed IPv6 ("[::1]:443"). It rejects hostnames, zone ids
// ("fe80::1%eth0"), decimal or hex integer forms, anything over 45 characters, and any character outside
// the IP alphabet, so control characters, whitespace inside a value, and key-separator or command text
// can never become a bucket key. It does NOT reject reserved, private or loopback ranges, and it does not
// check every IPv6 corner case (for example the exact group count of a compressed address). An
// unbracketed IPv6 address is never treated as having a port, because that is ambiguous.
const MAX_LENGTH = 45;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const HEX_GROUP = /^[0-9a-f]{1,4}$/i;

const validPort = (port: string): boolean => /^\d{1,5}$/.test(port) && Number(port) <= 65535;

/**
 * Tokens to four-digit hex groups. An embedded IPv4 tail counts as two groups and must be the last token of
 * the WHOLE address, which is why `allowIpv4Tail` is passed in rather than inferred here.
 */
const toGroups = (tokens: string[], allowIpv4Tail: boolean): string[] | undefined => {
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] as string;
    if (token.includes(".")) {
      if (i !== tokens.length - 1 || !allowIpv4Tail || !IPV4.test(token)) return undefined;
      const [a, b, c, d] = token.split(".").map(Number) as [number, number, number, number];
      out.push((a * 256 + b).toString(16).padStart(4, "0"), (c * 256 + d).toString(16).padStart(4, "0"));
    } else {
      if (!HEX_GROUP.test(token)) return undefined;
      out.push(token.toLowerCase().padStart(4, "0"));
    }
  }
  return out;
};

/** The eight groups of a valid IPv6 address, zero-padded and lowercased, or undefined if it is not one. */
const parseIpv6 = (value: string): string[] | undefined => {
  if (!/^[0-9a-f:.]+$/i.test(value) || value.includes(":::")) return undefined;
  const halves = value.split("::");
  if (halves.length > 2) return undefined;
  const compressed = halves.length === 2;
  const left = halves[0] === "" ? [] : (halves[0] as string).split(":");
  const right = !compressed || halves[1] === "" ? [] : (halves[1] as string).split(":");
  // A single colon at an edge ("1::2:" or ":1:2") leaves an empty token behind.
  if (left.includes("") || right.includes("")) return undefined;
  const head = toGroups(left, !compressed || right.length === 0);
  const tail = toGroups(right, true);
  if (head === undefined || tail === undefined) return undefined;
  const count = head.length + tail.length;
  if (!compressed) return count === 8 ? head : undefined;
  // "::" stands for one group of zeros at least, so a compressed address with eight written groups is not
  // a valid one.
  if (count > 7) return undefined;
  return [...head, ...Array.from({ length: 8 - count }, () => "0000"), ...tail];
};

/** The one spelling this address is keyed on. See the module note on why the result is canonical. */
const canonicalIpv6 = (value: string): string | undefined => {
  const groups = parseIpv6(value);
  if (groups === undefined) return undefined;
  const mapped =
    groups.slice(0, 5).every((group) => group === "0000") && groups[5] === "ffff" ? groups.slice(6) : undefined;
  if (mapped !== undefined) {
    const [high, low] = mapped.map((group) => Number.parseInt(group, 16)) as [number, number];
    return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
  }
  return groups.join(":");
};

const normalize = (raw: string): string | undefined => {
  let value = raw.trim();
  if (value.length === 0 || value.length > MAX_LENGTH + 8) return undefined;
  if (value.startsWith("[")) {
    const close = value.indexOf("]");
    if (close === -1) return undefined;
    const rest = value.slice(close + 1);
    if (rest !== "" && !(rest.startsWith(":") && validPort(rest.slice(1)))) return undefined;
    value = value.slice(1, close);
    return value.length <= MAX_LENGTH ? canonicalIpv6(value) : undefined;
  }
  if (value.length > MAX_LENGTH) return undefined;
  const colons = value.split(":").length - 1;
  if (colons === 1) {
    const [host, port] = value.split(":") as [string, string];
    return IPV4.test(host) && validPort(port) ? host : undefined;
  }
  if (colons === 0) return IPV4.test(value) ? value : undefined;
  return canonicalIpv6(value);
};

export function clientIp(request: { headers: Pick<Headers, "get"> }): string | undefined {
  // x-real-ip is consulted only when x-forwarded-for is absent or blank, not when it is malformed: a
  // malformed primary header is a sign of tampering, and falling through would let it be bypassed.
  const forwarded = request.headers.get("x-forwarded-for");
  const first = forwarded?.split(",")[0];
  if (first !== undefined && first.trim() !== "") return normalize(first);
  const real = request.headers.get("x-real-ip");
  return real === null ? undefined : normalize(real);
}

/**
 * The rate-limit bucket for a resolved address, which is NOT always the address itself.
 *
 * Raised by the independent verifier of 006de2f: an IPv6 client can rotate addresses freely. A residential
 * subscriber is normally delegated a /64 or wider, so they can source requests from 2^64 addresses that are
 * all theirs — and per-address keying hands each one a fresh ten messages. That is not an edge case, it is
 * how IPv6 is assigned, and it is why production limiters key IPv6 on the prefix rather than the address.
 *
 * So IPv6 is bucketed on its /64, the first four groups. IPv4 is bucketed on the full address, because
 * there a single address is already the scarce thing being shared.
 *
 * THE COST, stated plainly: everyone behind one /64 shares one window of ten messages. A /64 is normally a
 * single household or subscriber, so that is the intended reading and not a bug — but on a network that
 * puts many unrelated visitors in one /64, the first ten of them spend it for the rest. For a portfolio
 * that trade is right: a shared household limit is a small annoyance, while an unbounded bill on a paid
 * endpoint is the failure S7 exists to prevent. Revisit it if real traffic shows legitimate visitors being
 * refused, which T14's instrumentation is what would reveal.
 */
export function ipBucket(ip: string): string {
  // An IPv4 address, including one an IPv4-mapped form resolved to, has no colons.
  if (!ip.includes(":")) return ip;
  return `${ip.split(":").slice(0, 4).join(":")}::/64`;
}
