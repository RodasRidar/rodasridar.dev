import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { clientIp, ipBucket } from "../lib/chat/client-ip.ts";

const req = (headers: Record<string, string> = {}) => new Request("https://example.test/api/chat", { headers });
// A real Headers object refuses newlines and null bytes, so hostile values are fed through a stub that
// returns them as-is, which is what a lenient runtime or proxy could hand the handler.
const stub = (name: string, value: string) => ({
  headers: { get: (key: string) => (key === name ? value : null) },
});
const xff = (value: string) => clientIp(stub("x-forwarded-for", value));

describe("resolving a client IP", () => {
  it("returns a single IPv4", () => {
    expect(xff("203.0.113.4")).toBe("203.0.113.4");
  });

  // IPv6 comes back EXPANDED, not as it was written: the result is a rate-limit bucket key, and one address
  // has many spellings. The canonical-form block at the bottom of this file owns that behaviour; here the
  // point is only that a valid IPv6 resolves to something, and to the same thing regardless of case.
  it("returns a single IPv6 in one canonical spelling", () => {
    expect(xff("2001:db8::1")).toBe("2001:0db8:0000:0000:0000:0000:0000:0001");
    expect(xff("2001:DB8::A")).toBe(xff("2001:db8::a"));
    expect(xff("::1")).toBe("0000:0000:0000:0000:0000:0000:0000:0001");
    // An IPv4-mapped address resolves to the IPv4 client it represents, so both share one window.
    expect(xff("::ffff:203.0.113.4")).toBe("203.0.113.4");
  });

  it("takes the leftmost entry of a comma-separated list", () => {
    expect(xff("203.0.113.4, 198.51.100.7, 10.0.0.1")).toBe("203.0.113.4");
    expect(xff("203.0.113.4,198.51.100.7")).toBe("203.0.113.4");
    expect(xff("   203.0.113.4   ,   198.51.100.7  ")).toBe("203.0.113.4");
    expect(xff("2001:db8::1, 203.0.113.4")).toBe(xff("2001:db8::1"));
  });

  it("does not skip a malformed leftmost entry to reach a valid later one", () => {
    expect(xff("garbage, 203.0.113.4")).toBeUndefined();
    expect(xff(", 203.0.113.4")).toBeUndefined();
  });

  it("falls back to x-real-ip when x-forwarded-for is absent", () => {
    expect(clientIp(req({ "x-real-ip": "198.51.100.7" }))).toBe("198.51.100.7");
  });

  it("prefers x-forwarded-for when both are present", () => {
    expect(clientIp(req({ "x-forwarded-for": "203.0.113.4", "x-real-ip": "198.51.100.7" }))).toBe("203.0.113.4");
  });

  it("falls back to x-real-ip when x-forwarded-for is present but empty", () => {
    expect(clientIp(req({ "x-forwarded-for": "", "x-real-ip": "198.51.100.7" }))).toBe("198.51.100.7");
  });

  it("does not fall back to x-real-ip when x-forwarded-for holds a malformed value", () => {
    expect(clientIp(req({ "x-forwarded-for": "garbage", "x-real-ip": "198.51.100.7" }))).toBeUndefined();
  });
});

describe("no IP resolved returns undefined, never a placeholder", () => {
  // A shared placeholder would put every unidentified visitor in one bucket.
  it.each([
    ["no headers at all", req()],
    ["an empty header", req({ "x-forwarded-for": "" })],
    ["a whitespace-only header", req({ "x-forwarded-for": "   " })],
    ["only commas", req({ "x-forwarded-for": ",,," })],
    ["commas and spaces", req({ "x-forwarded-for": " , , " })],
  ])("%s", (_label, request) => {
    expect(clientIp(request)).toBeUndefined();
  });
});

describe("port suffixes and IPv6 forms", () => {
  it("strips a port from an IPv4 address", () => {
    expect(xff("203.0.113.4:51234")).toBe("203.0.113.4");
  });

  // The brackets and any port are stripped, and the address lands in the SAME bucket as the unbracketed
  // spelling of itself: a client whose proxy brackets the value must not get a second window for it.
  it("accepts a bracketed IPv6 address, with or without a port", () => {
    expect(xff("[2001:db8::1]")).toBe(xff("2001:db8::1"));
    expect(xff("[2001:db8::1]:443")).toBe(xff("2001:db8::1"));
    expect(xff("[2001:DB8::1]:443")).toBe(xff("2001:db8::1"));
    expect(xff("[2001:db8::1]")).toBeDefined();
  });

  it("rejects an out-of-range or malformed port", () => {
    expect(xff("203.0.113.4:99999")).toBeUndefined();
    expect(xff("203.0.113.4:")).toBeUndefined();
    expect(xff("203.0.113.4:abc")).toBeUndefined();
    expect(xff("[2001:db8::1]:")).toBeUndefined();
  });

  it("rejects an IPv6 zone identifier", () => {
    expect(xff("fe80::1%eth0")).toBeUndefined();
  });
});

describe("plausibility check rejects non-IPs", () => {
  it.each([
    ["a hostname", "example.com"],
    ["localhost", "localhost"],
    ["a path", "/etc/passwd"],
    ["a URL", "http://203.0.113.4/"],
    ["an octet above 255", "256.1.1.1"],
    ["too few octets", "203.0.113"],
    ["too many octets", "203.0.113.4.5"],
    ["a leading-zero octet", "203.0.113.04"],
    ["a decimal-integer IP", "3405803780"],
    ["a hex IP", "0xCB007104"],
    ["IPv6 with a triple colon", ":::"],
    ["IPv6 with two compressions", "1::2::3"],
    ["IPv6 group too long", "12345::1"],
    ["IPv6 with too many groups", "1:2:3:4:5:6:7:8:9"],
    ["non-hex IPv6 characters", "2001:db8::zz"],
    ["a lone colon", ":"],
    ["a very long string", "1".repeat(5000)],
    ["a very long run of digits and colons", "1:".repeat(500)],
    ["a newline", "203.0.113.4\nX-Injected: 1"],
    ["a null byte", "203.0.113.4\u0000"],
    ["SQL-looking text", "1.1.1.1'; DROP TABLE users;--"],
    ["a Redis-command-looking value", "FLUSHALL"],
    ["a Redis command with CRLF", "1.1.1.1\r\nFLUSHALL"],
    ["a key-separator injection", "203.0.113.4:ratelimit:other"],
    ["a script tag", "<script>alert(1)</script>"],
  ])("%s", (_label, value) => {
    expect(xff(value)).toBeUndefined();
    expect(clientIp(stub("x-real-ip", value))).toBeUndefined();
  });
});

describe("the trust boundary stays documented", () => {
  // Trip wire: x-forwarded-for is only trustworthy because Vercel overwrites it. If someone deletes the
  // comment that says so, nothing else in the code would reveal that the rate limit depends on the platform.
  const source = readFileSync(new URL("../lib/chat/client-ip.ts", import.meta.url), "utf8");

  it("keeps the comment naming the platform guarantee", () => {
    expect(source).toContain("Vercel overwrites this header and does not forward external IPs");
    expect(source).toContain("TRUST BOUNDARY");
    expect(source).toMatch(/next dev|next start/);
  });

  it("keeps the comment explaining why undefined replaces a placeholder", () => {
    expect(source).toContain("one rate-limit bucket");
  });
});

describe("the client-ip module stays filesystem-free", () => {
  // Trip wire: a filesystem call in a runtime module under lib/ made Turbopack trace the whole project into
  // the server bundle (commit 2f49a07).
  const source = readFileSync(new URL("../lib/chat/client-ip.ts", import.meta.url), "utf8");

  it("imports no node:fs and calls no filesystem API", () => {
    expect(source).not.toMatch(/from "node:fs/);
    expect(source).not.toMatch(/loadEnvFile|existsSync|readFileSync/);
  });
});

/**
 * CANONICAL BUCKET KEYS. One address has many spellings, and keyed on the raw text the same client gets a
 * fresh ten messages for each one. The independent verifier of 006de2f measured three distinct keys for a
 * single address; these pin the fix. The assertion that matters is not the exact shape of the key, it is
 * that equivalent spellings produce ONE key and distinct addresses never collide.
 */
describe("canonical form (verifier of 006de2f)", () => {
  const ip = (value: string) => xff(value);

  it.each([
    ["2001:db8::1", "2001:0db8::1", "2001:db8:0:0:0:0:0:1", "2001:DB8:0000:0000:0000:0000:0000:0001"],
    ["::1", "0:0:0:0:0:0:0:1", "0000:0000:0000:0000:0000:0000:0000:0001", "[::1]:443"],
    ["fe80::abcd", "fe80:0:0:0:0:0:0:ABCD", "fe80::ABCD", "[fe80::abcd]"],
  ])("gives one key for every spelling of the same address (%s)", (...spellings) => {
    const keys = new Set(spellings.map(ip));
    expect(keys.size, `spellings: ${spellings.join(" | ")} -> ${[...keys].join(" | ")}`).toBe(1);
    expect([...keys][0]).toBeDefined();
  });

  // An IPv4-mapped address IS that IPv4 client, so it belongs in that client's bucket, not a second one.
  it.each(["::ffff:1.2.3.4", "::FFFF:1.2.3.4", "[::ffff:1.2.3.4]:8080", "0:0:0:0:0:ffff:1.2.3.4"])(
    "resolves the IPv4-mapped form %s to the address it represents",
    (value) => {
      expect(ip(value)).toBe("1.2.3.4");
    },
  );

  // The deprecated IPv4-COMPATIBLE form is deliberately NOT folded into IPv4: no real client is addressed
  // that way, and treating it as the same host would be a guess dressed up as a rule.
  it("keeps the deprecated IPv4-compatible form as its own address", () => {
    expect(ip("::1.2.3.4")).not.toBe("1.2.3.4");
    expect(ip("::1.2.3.4")).toBeDefined();
  });

  it("never collides two genuinely different addresses", () => {
    const addresses = ["1.2.3.4", "1.2.3.5", "::1", "::2", "2001:db8::1", "2001:db8::2", "::ffff:1.2.3.4", "::1.2.3.4"];
    const keys = addresses.map(ip);
    expect(keys.every((key) => key !== undefined)).toBe(true);
    expect(new Set(keys).size).toBe(addresses.length - 1); // ::ffff:1.2.3.4 folds into 1.2.3.4, on purpose.
  });

  // The length ceiling is checked on the INPUT, before expansion: the canonical form is longer than the
  // text it came from, so checking it afterwards would reject valid addresses. 45 is the longest an IPv6
  // address with an embedded IPv4 tail can be; mutating it to 450 survived the old suite.
  it("rejects a value longer than any real address, before it is expanded", () => {
    expect(ip(`${"a".repeat(46)}`)).toBeUndefined();
    expect(ip(`2001:0db8:0000:0000:0000:ffff:192.168.100.228`)).toBeDefined(); // exactly 45 characters
    expect(ip(`${"2001:0db8:0000:0000:0000:ffff:192.168.100.228"}0`)).toBeUndefined();
  });
});

/**
 * Bucketing, which is a different question from resolution. An IPv6 client is delegated a whole prefix, so
 * keying the limit on the exact address gives them one window per address they choose — raised by the
 * independent verifier of 006de2f, and the reason production limiters key IPv6 on the /64.
 */
describe("rate-limit bucket (verifier of 006de2f)", () => {
  const bucket = (value: string) => {
    const ip = xff(value);
    expect(ip, `expected ${value} to resolve`).toBeDefined();
    return ipBucket(ip as string);
  };

  // THE POINT. Without this, each of these is ten more messages for the same subscriber.
  it("puts every address of one /64 in one window", () => {
    const samePrefix = ["2001:db8:1:2::1", "2001:db8:1:2::2", "2001:db8:1:2:ffff:ffff:ffff:ffff", "2001:db8:1:2:a:b:c:d"];
    expect(new Set(samePrefix.map(bucket)).size).toBe(1);
  });

  it("keeps different /64s apart, so one subscriber cannot spend another's window", () => {
    const prefixes = ["2001:db8:1:2::1", "2001:db8:1:3::1", "2001:db8:2:2::1", "2002:db8:1:2::1"];
    expect(new Set(prefixes.map(bucket)).size).toBe(prefixes.length);
  });

  it("leaves IPv4 whole, where one address is already the scarce thing", () => {
    expect(bucket("203.0.113.4")).toBe("203.0.113.4");
    expect(bucket("203.0.113.5")).not.toBe(bucket("203.0.113.4"));
    // An IPv4-mapped address resolved to IPv4 before it got here, so it shares the IPv4 bucket.
    expect(bucket("::ffff:203.0.113.4")).toBe("203.0.113.4");
  });

  it("marks the bucket as a prefix, so a key in a log is never mistaken for an address", () => {
    expect(bucket("2001:db8:1:2::1")).toMatch(/\/64$/);
    expect(bucket("203.0.113.4")).not.toMatch(/\/64$/);
  });

  it("is idempotent, so a bucket fed back through it does not shrink again", () => {
    const once = bucket("2001:db8:1:2::1");
    expect(ipBucket(once)).toBe(once);
  });
});
