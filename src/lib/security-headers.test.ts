import { afterEach, describe, expect, it, vi } from "vitest";
import { parseAllowIndexing, securityHeaderRules, type HeaderRule } from "./security-headers";

function headerMap(rule: HeaderRule): Record<string, string> {
  return Object.fromEntries(rule.headers.map(({ key, value }) => [key, value]));
}

function parseCsp(value: string): Record<string, string[]> {
  return Object.fromEntries(
    value.split(";").map((directive) => {
      const [name, ...sources] = directive.trim().split(/\s+/);
      return [name, sources];
    }),
  );
}

const production = { dev: false, allowIndexing: false };

describe("securityHeaderRules", () => {
  it("puts the global rule first and sends every security header", () => {
    const [global] = securityHeaderRules(production);
    expect(global.source).toBe("/:path*");
    expect(headerMap(global)).toEqual({
      "Content-Security-Policy": expect.any(String),
      "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
      "X-Robots-Tag": "noindex, nofollow",
    });
  });

  it("sends no referrer on the token pages, after the global rule so it wins", () => {
    const [, ...rest] = securityHeaderRules(production);
    expect(rest.map((rule) => rule.source)).toEqual(["/invite/:path*", "/reset-password"]);
    for (const rule of rest) {
      expect(rule.headers).toEqual([{ key: "Referrer-Policy", value: "no-referrer" }]);
    }
  });

  it("builds a CSP that allows nothing external", () => {
    const csp = parseCsp(headerMap(securityHeaderRules(production)[0])["Content-Security-Policy"]);
    expect(csp).toEqual({
      "default-src": ["'self'"],
      "script-src": ["'self'", "'unsafe-inline'"],
      "style-src": ["'self'", "'unsafe-inline'"],
      "img-src": ["'self'", "data:", "blob:"],
      "font-src": ["'self'"],
      "connect-src": ["'self'"],
      "object-src": ["'none'"],
      "base-uri": ["'self'"],
      "form-action": ["'self'"],
      "frame-ancestors": ["'none'"],
    });
    expect(csp).not.toHaveProperty("upgrade-insecure-requests");
  });

  it("allows 'unsafe-eval' only in development", () => {
    const csp = parseCsp(headerMap(securityHeaderRules({ ...production, dev: true })[0])["Content-Security-Policy"]);
    expect(csp["script-src"]).toEqual(["'self'", "'unsafe-inline'", "'unsafe-eval'"]);
  });

  it("sends HSTS without preload", () => {
    expect(headerMap(securityHeaderRules(production)[0])["Strict-Transport-Security"]).not.toMatch(/preload/);
  });

  it("drops X-Robots-Tag only when indexing is allowed", () => {
    expect(headerMap(securityHeaderRules({ ...production, allowIndexing: true })[0])).not.toHaveProperty("X-Robots-Tag");
  });
});

describe("parseAllowIndexing", () => {
  it("accepts unset, true and false", () => {
    expect(parseAllowIndexing(undefined)).toBe(false);
    expect(parseAllowIndexing("")).toBe(false);
    expect(parseAllowIndexing("false")).toBe(false);
    expect(parseAllowIndexing("true")).toBe(true);
  });

  it("throws on anything else", () => {
    for (const value of ["yes", "1", "TRUE", " true"]) {
      expect(() => parseAllowIndexing(value)).toThrow(/ALLOW_INDEXING/);
    }
  });
});

describe("next.config headers()", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function configuredRules() {
    const { default: config } = await import("../../next.config");
    if (!config.headers) throw new Error("next.config.ts has no headers()");
    return config.headers();
  }

  it("applies the security header rules with noindex by default", async () => {
    vi.stubEnv("ALLOW_INDEXING", undefined);
    expect(await configuredRules()).toEqual(securityHeaderRules({ dev: false, allowIndexing: false }));
  });

  it("reads ALLOW_INDEXING", async () => {
    vi.stubEnv("ALLOW_INDEXING", "true");
    expect(await configuredRules()).toEqual(securityHeaderRules({ dev: false, allowIndexing: true }));
  });
});
