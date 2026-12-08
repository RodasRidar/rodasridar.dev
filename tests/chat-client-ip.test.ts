import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { clientIp } from "../lib/chat/client-ip.ts";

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

  it("returns a single IPv6, lowercased so case variants share one bucket", () => {
    expect(xff("2001:db8::1")).toBe("2001:db8::1");
    expect(xff("2001:DB8::A")).toBe("2001:db8::a");
    expect(xff("::1")).toBe("::1");
    expect(xff("::ffff:203.0.113.4")).toBe("::ffff:203.0.113.4");
  });

  it("takes the leftmost entry of a comma-separated list", () => {
    expect(xff("203.0.113.4, 198.51.100.7, 10.0.0.1")).toBe("203.0.113.4");
    expect(xff("203.0.113.4,198.51.100.7")).toBe("203.0.113.4");
    expect(xff("   203.0.113.4   ,   198.51.100.7  ")).toBe("203.0.113.4");
    expect(xff("2001:db8::1, 203.0.113.4")).toBe("2001:db8::1");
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

  it("accepts a bracketed IPv6 address, with or without a port", () => {
    expect(xff("[2001:db8::1]")).toBe("2001:db8::1");
    expect(xff("[2001:db8::1]:443")).toBe("2001:db8::1");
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
