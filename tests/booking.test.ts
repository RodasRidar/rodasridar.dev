import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BookingCta } from "../components/chat/booking-cta.tsx";
import { ContactCard } from "../components/chat/contact-card.tsx";
import { SCREEN_COPY } from "../components/chat/copy.ts";
import { LimitCard } from "../components/chat/limit-card.tsx";
import { GET } from "../app/go/book/route.ts";
import { getBookingUrl } from "../lib/booking/url.ts";
import { CHAT_LOCALES } from "../lib/chat/request.ts";

// `connection()` only works inside a Next request scope, which this node-only suite has none of. It is
// replaced by a spy so a test can still prove the handler opts out of prerendering.
const connection = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("next/server", () => ({ connection }));

// An obvious fake. No real provider URL appears anywhere in this repository.
const FAKE = "https://example.com/book";
const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

/** Every element in a React tree, found by calling plain function components: no renderer needed. */
function elementsOf(node: ReactNode, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(node)) node.forEach((n) => elementsOf(n, out));
  else if (isValidElement(node)) {
    out.push(node);
    elementsOf((node.props as { children?: ReactNode }).children, out);
  }
  return out;
}

describe("getBookingUrl, the adapter (S10)", () => {
  it("returns the configured https URL", () => {
    expect(getBookingUrl({ BOOKING_URL: FAKE })).toBe(FAKE);
  });

  it("is undefined when nothing is configured, or the value is empty", () => {
    expect(getBookingUrl({})).toBeUndefined();
    expect(getBookingUrl({ BOOKING_URL: "" })).toBeUndefined();
    expect(getBookingUrl({ BOOKING_URL: "   " })).toBeUndefined();
  });

  it.each([
    ["http", "http://example.com/book"],
    ["javascript", "javascript:alert(1)"],
    ["data", "data:text/html,<b>x</b>"],
    ["ftp", "ftp://example.com/book"],
    ["a relative path", "/book"],
    ["a bare host", "example.com/book"],
    ["garbage", "not a url"],
  ])("rejects %s, never a value the visitor could click into nothing or into something unsafe", (_name, value) => {
    expect(getBookingUrl({ BOOKING_URL: value })).toBeUndefined();
  });

  it("reads process.env by default", () => {
    vi.stubEnv("BOOKING_URL", FAKE);
    expect(getBookingUrl()).toBe(FAKE);
    vi.unstubAllEnvs();
  });

  it("names no provider in its signature or return type", () => {
    expect(read("lib/booking/url.ts")).not.toMatch(/cal\.com|calendly|cal\b.*provider/i);
  });
});

describe("GET /go/book, the redirect that measures the click (S10)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  const get = (query = "") => GET(new Request(`https://site.test/go/book${query}`));

  it("redirects with a 307 to the configured URL, uncached", async () => {
    vi.stubEnv("BOOKING_URL", FAKE);
    const res = await get();
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(FAKE);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("is a 404, not a redirect and not a 500, when booking is not configured", async () => {
    vi.stubEnv("BOOKING_URL", "");
    const res = await get();
    expect(res.status).toBe(404);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("is a 404 when the configured value is not a valid https URL", async () => {
    vi.stubEnv("BOOKING_URL", "javascript:alert(1)");
    expect((await get()).status).toBe(404);
  });

  // The open-redirect case. The destination comes ONLY from the adapter.
  it.each(["url", "to", "next", "redirect", "redirect_uri", "dest", "from"])(
    "never takes its destination from the query: ?%s=https://evil.example/",
    async (param) => {
      vi.stubEnv("BOOKING_URL", FAKE);
      const res = await get(`?${param}=${encodeURIComponent("https://evil.example/")}`);
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toBe(FAKE);
    },
  );

  it("never redirects anywhere when unset, even if the request names a destination", async () => {
    vi.stubEnv("BOOKING_URL", "");
    const res = await get(`?url=${encodeURIComponent("https://evil.example/")}`);
    expect(res.status).toBe(404);
    expect(res.headers.get("location")).toBeNull();
  });

  it("logs one structured line naming the step and the validated slot", async () => {
    vi.stubEnv("BOOKING_URL", FAKE);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    await get("?from=limit");
    expect(info).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(info.mock.calls[0]![0]))).toEqual({ step: "booking_click", from: "limit" });
  });

  it("accepts the three slots and ignores anything else, without echoing it", async () => {
    vi.stubEnv("BOOKING_URL", FAKE);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    for (const from of ["contact", "limit", "header", "<script>", "evil", "", "CONTACT"]) {
      info.mockClear();
      const res = await get(`?from=${encodeURIComponent(from)}`);
      expect(res.headers.get("location")).toBe(FAKE);
      const logged = JSON.parse(String(info.mock.calls[0]![0]));
      expect(logged.from).toBe(["contact", "limit", "header"].includes(from) ? from : null);
      expect(JSON.stringify(logged)).not.toContain("script");
    }
  });

  // A GET that reads no dynamic data is PRERENDERED under cacheComponents: the redirect would be baked in at
  // build and the click would never reach the logs. The build's route table shows `ƒ`; this pins the cause.
  it("opts out of prerendering by awaiting connection() before it reads the environment", async () => {
    vi.stubEnv("BOOKING_URL", FAKE);
    connection.mockClear();
    await get();
    expect(connection).toHaveBeenCalledTimes(1);
    const src = read("app/go/book/route.ts");
    expect(src.indexOf("await connection()")).toBeGreaterThan(-1);
    expect(src.indexOf("await connection()")).toBeLessThan(src.indexOf("= getBookingUrl()"));
  });

  it("states in a comment that the destination never comes from the request, and sets no runtime/dynamic export", () => {
    const src = read("app/go/book/route.ts");
    expect(src).toMatch(/open redirect/i);
    expect(src).not.toMatch(/export const (dynamic|runtime)/);
    expect(src).not.toMatch(/searchParams\.get\(["'](url|to|next|redirect)/);
  });
});

describe("the CTA component (S10)", () => {
  const copy = SCREEN_COPY.en;

  it("is a plain anchor through the first-party redirect, in a new tab", () => {
    const el = BookingCta({ label: copy.bookingCta, from: "contact", enabled: true }) as ReactElement<Record<string, string>>;
    expect(el.type).toBe("a");
    expect(el.props.href).toBe("/go/book?from=contact");
    expect(el.props.target).toBe("_blank");
    expect(el.props.rel).toBe("noopener noreferrer");
  });

  it("renders nothing when booking is not enabled", () => {
    expect(BookingCta({ label: copy.bookingCta, from: "limit", enabled: false })).toBeNull();
  });

  it("is not a client component, loads no script and carries no absolute URL", () => {
    const src = read("components/chat/booking-cta.tsx");
    expect(src).not.toMatch(/["']use client["']/);
    expect(src).not.toMatch(/<script|next\/script|import\(|https?:\/\//i);
  });

  /**
   * Token existence is NOT checked here. The version that lived here looked up only the handful of names it
   * already knew (`accent`, `button`, `ink`, …) and skipped every other value in silence, so `rounded-pill`,
   * `py-xs` and a typo like `bg-surfce` all passed it — a rule that claims more than it checks is worse than
   * no rule, because it stops anyone from writing the real one. The real one is repository-wide and lives in
   * `tests/design-tokens.test.ts` ("every token-shaped utility resolves to a declared token"), where it
   * covers this component along with every other.
   */
  it("is covered by the repository-wide token rule, not by a local lookup", () => {
    const tokens = read("tests/design-tokens.test.ts");
    expect(tokens).toMatch(/every token-shaped utility resolves to a declared token/);
    expect(tokens).toMatch(/tsxFiles\("components"\)/);
  });
});

describe("the two slots T11 left are filled, with their own `from`", () => {
  const copy = SCREEN_COPY.en;
  const ctas = (tree: ReactNode) =>
    elementsOf(tree).filter((e) => e.type === BookingCta) as ReactElement<{ from: string; enabled: boolean; label: string }>[];

  it("the contact card passes from=contact and the flag it was given", () => {
    for (const enabled of [true, false]) {
      const found = ctas(ContactCard({ copy, note: "n", bookingEnabled: enabled }));
      expect(found).toHaveLength(1);
      expect(found[0]!.props).toMatchObject({ from: "contact", enabled, label: copy.bookingCta });
    }
  });

  it("the limit card passes from=limit and the flag it was given", () => {
    for (const enabled of [true, false]) {
      const found = ctas(LimitCard({ copy, limit: { retryAfterSeconds: 60 } as never, bookingEnabled: enabled }));
      expect(found).toHaveLength(1);
      expect(found[0]!.props).toMatchObject({ from: "limit", enabled, label: copy.bookingCta });
    }
  });

  it("leaves no empty slot element beside the CTA", () => {
    expect(read("components/chat/limit-card.tsx")).not.toMatch(/data-slot="booking-cta"/);
    expect(read("components/chat/contact-card.tsx")).not.toMatch(/data-slot="booking-cta"/);
  });
});

describe("the flag is read on the server and threaded as a prop, never a URL", () => {
  it("page.tsx reads the adapter and passes a boolean", () => {
    const page = read("app/[lang]/page.tsx");
    expect(page).toMatch(/getBookingUrl\(\)\s*!==\s*undefined/);
    expect(page).toMatch(/bookingEnabled=\{/);
  });

  it("threads it explicitly: shell, thread, block list, both cards; no context", () => {
    expect(read("components/chat/chat-shell.tsx")).toMatch(/bookingEnabled/);
    expect(read("components/chat/thread.tsx")).toMatch(/<BlockList[^>]*bookingEnabled/);
    expect(read("components/chat/thread.tsx")).toMatch(/<LimitCard[^>]*bookingEnabled/);
    expect(read("components/chat/blocks.tsx")).toMatch(/<ContactCard[^>]*bookingEnabled/);
    for (const file of walk(join(process.cwd(), "components"))) {
      const src = readFileSync(file, "utf8");
      expect(src, file).not.toMatch(/createContext|useContext/);
      expect(src, file).not.toMatch(/process\.env/);
      expect(src, file).not.toMatch(/BOOKING_URL/);
    }
  });

  it("no NEXT_PUBLIC_ variable names the booking URL anywhere", () => {
    for (const dir of ["app", "components", "lib"]) {
      for (const file of walk(join(process.cwd(), dir))) {
        expect(readFileSync(file, "utf8"), file).not.toMatch(/NEXT_PUBLIC_\w*BOOK/i);
      }
    }
    expect(read("README.md")).not.toMatch(/NEXT_PUBLIC_\w*BOOK/i);
  });

  it("no component ships a third-party script or the provider's address", () => {
    for (const file of walk(join(process.cwd(), "components"))) {
      const src = readFileSync(file, "utf8");
      expect(src, file).not.toMatch(/<script|next\/script|cal\.com|calendly/i);
    }
  });
});

describe("the CTA copy exists in both locales (S9)", () => {
  it.each(CHAT_LOCALES)("%s has a non-empty label", (locale) => {
    expect(SCREEN_COPY[locale].bookingCta.trim().length).toBeGreaterThan(0);
  });
  it("the two labels differ", () => {
    expect(SCREEN_COPY.en.bookingCta).not.toBe(SCREEN_COPY.es.bookingCta);
  });
});

describe("README documents the variable and the funnel's limits", () => {
  const readme = read("README.md");
  it("lists BOOKING_URL by name only, in the existing format", () => {
    expect(readme).toMatch(/^- `BOOKING_URL`: .+$/m);
    expect(readme).not.toMatch(/BOOKING_URL\s*=\s*\S/);
  });
  it("states, per step, what measures it and what it cannot do", () => {
    expect(readme).toMatch(/## .*[Ff]unnel/);
    for (const needle of ["POST /api/chat", "source", "GET /go/book", "from", "CDN", "retention", "clicks to book", "calls booked"]) {
      expect(readme.toLowerCase(), needle).toContain(needle.toLowerCase());
    }
  });
});
