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

const isIpv6 = (value: string): boolean => {
  if (!/^[0-9a-f:.]+$/i.test(value) || value.includes(":::")) return false;
  const halves = value.split("::");
  if (halves.length > 2) return false;
  const compressed = halves.length === 2;
  const groups = halves.flatMap((half) => (half === "" ? [] : half.split(":")));
  // A single colon at an edge ("1::2:" or ":1:2") leaves an empty group behind.
  if (groups.includes("")) return false;
  let count = 0;
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i] as string;
    const last = i === groups.length - 1;
    if (last && group.includes(".")) {
      if (!IPV4.test(group)) return false;
      count += 2;
    } else {
      if (!HEX_GROUP.test(group)) return false;
      count += 1;
    }
  }
  return compressed ? count <= 7 : count === 8;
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
    return isIpv6(value) && value.length <= MAX_LENGTH ? value.toLowerCase() : undefined;
  }
  if (value.length > MAX_LENGTH) return undefined;
  const colons = value.split(":").length - 1;
  if (colons === 1) {
    const [host, port] = value.split(":") as [string, string];
    return IPV4.test(host) && validPort(port) ? host : undefined;
  }
  if (colons === 0) return IPV4.test(value) ? value : undefined;
  return isIpv6(value) ? value.toLowerCase() : undefined;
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
