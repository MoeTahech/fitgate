const FALLBACK = "/";

/**
 * Returns `value` if it is a same-origin relative path (e.g. `/account?tab=1`), otherwise `fallback`.
 * Rejects absolute and protocol-relative URLs, backslashes, and control characters.
 */
export function safeRedirectPath(value: string | null | undefined, fallback = FALLBACK): string {
  if (!value || value.length > 2048) return fallback;
  if (!value.startsWith("/") || value.startsWith("//")) return fallback;
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return fallback;

  try {
    const base = "http://fitgate.invalid";
    const url = new URL(value, base);
    if (url.origin !== base) return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}

/** Where Better Auth sends the user after an email verification link (success or error). */
export function verificationCallbackURL(next: string): string {
  return `/verify-email?next=${encodeURIComponent(safeRedirectPath(next, "/account"))}`;
}

/** Link to the sign-in or sign-up page that returns to `next`. Carries nothing else, never an email address. */
export function authPageHref(path: "/sign-in" | "/sign-up", next: string): string {
  return `${path}?${new URLSearchParams({ next })}`;
}
