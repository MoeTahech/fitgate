import { getIP } from "better-auth/api";
import { describe, expect, it } from "vitest";
import { CLIENT_IP_HEADERS, type ClientIpHeader } from "@/lib/env";
import { clientIpFromHeaders } from "./client-ip";

const BETTER_AUTH_TEST_FALLBACK = "127.0.0.1";

const VALID: [string, string][] = [
  ["203.0.113.7", "203.0.113.7"],
  ["2001:db8::1", "2001:db8::1"],
  ["::ffff:203.0.113.7", "::ffff:203.0.113.7"],
  ["  198.51.100.4  ", "198.51.100.4"],
  [" , 203.0.113.7", "203.0.113.7"],
];

const INVALID = [
  "203.0.113.7, 10.0.0.1",
  "",
  "   ",
  ",",
  "unknown",
  "203.0.113.7:8080",
  "[2001:db8::1]",
  "[2001:db8::1]:443",
  "fe80::1%eth0",
  "203.0.113.07",
  "1.2.3",
  "2001:db8::g",
];

describe("clientIpFromHeaders", () => {
  it("reads only the chosen header", () => {
    const spoofed = new Headers({ "x-forwarded-for": "198.51.100.9", "x-vercel-forwarded-for": "203.0.113.7" });
    expect(clientIpFromHeaders(spoofed, "x-vercel-forwarded-for")).toBe("203.0.113.7");
    expect(clientIpFromHeaders(new Headers({ "x-forwarded-for": "198.51.100.9" }), "x-vercel-forwarded-for")).toBeNull();
  });

  it("defaults to CLIENT_IP_HEADER (x-forwarded-for in tests)", () => {
    expect(clientIpFromHeaders(new Headers({ "x-forwarded-for": "203.0.113.7" }))).toBe("203.0.113.7");
  });

  it("returns null without the header", () => {
    expect(clientIpFromHeaders(new Headers(), "x-forwarded-for")).toBeNull();
  });

  it.each(VALID)("returns %j as %j", (value, expected) => {
    expect(clientIpFromHeaders(new Headers({ "x-forwarded-for": value }), "x-forwarded-for")).toBe(expected);
  });

  it.each(INVALID)("returns null for %j", (value) => {
    expect(clientIpFromHeaders(new Headers({ "x-forwarded-for": value }), "x-forwarded-for")).toBeNull();
  });
});

describe.each(CLIENT_IP_HEADERS)("agreement with Better Auth's getIP on %s", (header: ClientIpHeader) => {
  const options = { advanced: { ipAddress: { ipAddressHeaders: [header] } } };

  it.each([...VALID.map(([value]) => value), ...INVALID])("finds an address for %j exactly when we do", (value) => {
    const headers = new Headers({ [header]: value });
    const theirs = getIP(headers, options);
    const theyFound = theirs !== null && theirs !== BETTER_AUTH_TEST_FALLBACK;
    expect(theyFound).toBe(clientIpFromHeaders(headers, header) !== null);
  });
});
