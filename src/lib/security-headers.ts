/*
 * Response headers for every route, applied by `headers()` in next.config.ts. This module is loaded
 * by the Next config in plain Node: no `server-only`, no `env.ts`, no `@/` imports.
 */

export type HeaderRule = { source: string; headers: { key: string; value: string }[] };

export type SecurityHeaderOptions = {
  /** `next dev`: React needs `'unsafe-eval'` for its debugging features. */
  dev: boolean;
  /** Only the production deployment may be indexed; everything else sends `noindex`. */
  allowIndexing: boolean;
};

/**
 * A static policy: nonces would force every page to render per request, which the prerendered
 * shells (Cache Components) can't do, and the streamed RSC scripts differ per request, so hashes
 * can't cover them. Hence `'unsafe-inline'` for scripts (a known gap in docs/security.md).
 * `upgrade-insecure-requests` is left out: HSTS covers HTTPS, and it would break `next start`
 * over plain http on a LAN address.
 */
export function cspDirectives({ dev }: Pick<SecurityHeaderOptions, "dev">): Record<string, string[]> {
  return {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", ...(dev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:"],
    "font-src": ["'self'"],
    "connect-src": ["'self'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
}

export function serializeCsp(directives: Record<string, string[]>): string {
  return Object.entries(directives)
    .map(([name, sources]) => [name, ...sources].join(" "))
    .join("; ");
}

export const PERMISSIONS_POLICY = [
  "camera=()",
  "microphone=()",
  "geolocation=()",
  "payment=()",
  "usb=()",
  "browsing-topics=()",
].join(", ");

/** Pages whose URL carries a token: send no referrer at all (their `<meta>` tags say the same). */
export const NO_REFERRER_SOURCES = ["/invite/:path*", "/reset-password"] as const;

export function securityHeaderRules(options: SecurityHeaderOptions): HeaderRule[] {
  const global: HeaderRule = {
    source: "/:path*",
    headers: [
      { key: "Content-Security-Policy", value: serializeCsp(cspDirectives(options)) },
      { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: PERMISSIONS_POLICY },
      ...(options.allowIndexing ? [] : [{ key: "X-Robots-Tag", value: "noindex, nofollow" }]),
    ],
  };
  const noReferrer: HeaderRule[] = NO_REFERRER_SOURCES.map((source) => ({
    source,
    headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
  }));
  return [global, ...noReferrer];
}

/** `ALLOW_INDEXING` is read at build time; only the production project sets it to `true`. */
export function parseAllowIndexing(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "false") return false;
  if (value === "true") return true;
  throw new Error(`ALLOW_INDEXING must be "true", "false" or unset`);
}
