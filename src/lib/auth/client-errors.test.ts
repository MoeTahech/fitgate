import { describe, expect, it } from "vitest";
import {
  BREACHED_PASSWORD_MESSAGE,
  describeAuthError,
  GENERIC_ERROR_MESSAGE,
  isBreachedPasswordError,
  isRateLimited,
  RATE_LIMITED_MESSAGE,
} from "./client-errors";

describe("isBreachedPasswordError", () => {
  it("matches Better Auth's PASSWORD_COMPROMISED code", () => {
    expect(isBreachedPasswordError({ status: 400, code: "PASSWORD_COMPROMISED" })).toBe(true);
  });

  it("matches on the code, not the status", () => {
    expect(isBreachedPasswordError({ status: 400, code: "INVALID_TOKEN" })).toBe(false);
    expect(isBreachedPasswordError({ status: 400 })).toBe(false);
    expect(isBreachedPasswordError({ status: 500 })).toBe(false);
    expect(isBreachedPasswordError(null)).toBe(false);
    expect(isBreachedPasswordError(undefined)).toBe(false);
  });

  it("has copy that names the cause", () => {
    expect(BREACHED_PASSWORD_MESSAGE).toMatch(/leaked passwords/);
  });
});

describe("describeAuthError", () => {
  it("lets the rate limit win over the fallback", () => {
    expect(isRateLimited({ status: 429 })).toBe(true);
    expect(describeAuthError({ status: 429 }, "custom")).toBe(RATE_LIMITED_MESSAGE);
    expect(describeAuthError({ status: 429, code: "PASSWORD_COMPROMISED" }, "custom")).toBe(RATE_LIMITED_MESSAGE);
  });

  it("uses the fallback for any other error", () => {
    expect(describeAuthError({ status: 400 }, "custom")).toBe("custom");
    expect(describeAuthError({ status: 400 })).toBe(GENERIC_ERROR_MESSAGE);
  });
});
