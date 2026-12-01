import "server-only";
import { isIP } from "node:net";
import { env, type ClientIpHeader } from "@/lib/env";

/** The one header the client IP is read from, by our helpers and by Better Auth (chosen in `env.ts`). */
export const CLIENT_IP_HEADER: ClientIpHeader = env.CLIENT_IP_HEADER;

/**
 * The client IP from `header`, or null. Like Better Auth without `trustedProxies`, only a header
 * holding exactly one address counts; zone ids are refused. Returned as sent (no `/64` masking).
 */
export function clientIpFromHeaders(headers: Pick<Headers, "get">, header: ClientIpHeader = CLIENT_IP_HEADER): string | null {
  const entries = (headers.get(header) ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length !== 1) return null;
  const [ip] = entries;
  return !ip.includes("%") && isIP(ip) !== 0 ? ip : null;
}
