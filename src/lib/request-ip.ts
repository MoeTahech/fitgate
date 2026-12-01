import "server-only";
import { headers } from "next/headers";
import { clientIpFromHeaders } from "@/lib/client-ip";
import { keyedHash } from "@/lib/crypto";

/**
 * The client IP from the validated `CLIENT_IP_HEADER` (`src/lib/client-ip.ts`), or null.
 *
 * Raw IPs are personal data. The only use is the trial rate-limit identifier (`startTrial`'s
 * `ip`, which the limiter hashes before it reaches Redis). Never store it in the database, write
 * it to audit rows, or log it; audit rows take `getRequestIpHash()`.
 */
export async function getRequestIp(): Promise<string | null> {
  return clientIpFromHeaders(await headers());
}

/** Keyed hash of the client IP from `getRequestIp()`, for audit rows. */
export async function getRequestIpHash(): Promise<string | null> {
  const ip = await getRequestIp();
  return ip ? keyedHash("ip", ip) : null;
}
