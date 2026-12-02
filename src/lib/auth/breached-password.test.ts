import { afterEach, describe, expect, it, vi } from "vitest";
import { APIError } from "better-auth/api";
import { haveIBeenPwned } from "better-auth/plugins/haveibeenpwned";
import { pwned } from "../../../tests/support/outbound-fetch";
import { BREACHED_PASSWORD_PATHS, isBreachedPassword, withFailOpen, type BreachCheckUnavailable } from "./breached-password";

const PASSWORD = "correct horse battery";
const { PASSWORD_COMPROMISED } = haveIBeenPwned().$ERROR_CODES;

function compromised(): APIError {
  return APIError.from("BAD_REQUEST", PASSWORD_COMPROMISED);
}

function unreachable(): APIError {
  return new APIError("INTERNAL_SERVER_ERROR", { message: "Failed to check password. Please try again later." });
}

function setup(checked: (password: string) => Promise<string>, timeoutMs?: number) {
  const checkedHash = vi.fn(checked);
  const plainHash = vi.fn(async (password: string) => `plain:${password}`);
  const onUnavailable = vi.fn<(reason: BreachCheckUnavailable) => void>();
  const hash = withFailOpen(checkedHash, plainHash, { timeoutMs, onUnavailable });
  return { hash, checkedHash, plainHash, onUnavailable };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("withFailOpen", () => {
  it("returns the checked hash for a clean password", async () => {
    const { hash, checkedHash, plainHash, onUnavailable } = setup(async (password) => `checked:${password}`);
    await expect(hash(PASSWORD)).resolves.toBe(`checked:${PASSWORD}`);
    expect(checkedHash).toHaveBeenCalledExactlyOnceWith(PASSWORD);
    expect(plainHash).not.toHaveBeenCalled();
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it("rethrows a compromised password without the plain hash", async () => {
    const error = compromised();
    const { hash, plainHash, onUnavailable } = setup(async () => {
      throw error;
    });
    await expect(hash(PASSWORD)).rejects.toBe(error);
    expect(plainHash).not.toHaveBeenCalled();
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it("falls back to the plain hash when the check can't reach the service", async () => {
    const { hash, plainHash, onUnavailable } = setup(async () => {
      throw unreachable();
    });
    await expect(hash(PASSWORD)).resolves.toBe(`plain:${PASSWORD}`);
    expect(plainHash).toHaveBeenCalledExactlyOnceWith(PASSWORD);
    expect(onUnavailable).toHaveBeenCalledExactlyOnceWith("unreachable");
  });

  it.each([
    ["a 500 with a code", () => new APIError("INTERNAL_SERVER_ERROR", { message: "Failed", code: "FAILED_TO_CREATE_USER" })],
    ["a 400 without the breached code", () => new APIError("BAD_REQUEST", { message: "Password too short", code: "PASSWORD_TOO_SHORT" })],
    ["a 400 without any code", () => new APIError("BAD_REQUEST", { message: "Failed to check password. Please try again later." })],
    ["a plain Error that reads like the plugin's", () => new Error("Failed to check password. Please try again later.")],
  ])("rethrows %s (sorted by code and status, not text)", async (_label, makeError) => {
    const error = makeError();
    const { hash, plainHash, onUnavailable } = setup(async () => {
      throw error;
    });
    await expect(hash(PASSWORD)).rejects.toBe(error);
    expect(plainHash).not.toHaveBeenCalled();
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it("falls back to the plain hash when the check doesn't settle in time", async () => {
    const { hash, plainHash, onUnavailable } = setup(() => new Promise<string>(() => {}), 20);
    await expect(hash(PASSWORD)).resolves.toBe(`plain:${PASSWORD}`);
    expect(plainHash).toHaveBeenCalledExactlyOnceWith(PASSWORD);
    expect(onUnavailable).toHaveBeenCalledExactlyOnceWith("timeout");
  });

  it("swallows a late failure after the timeout", async () => {
    let fail: (error: unknown) => void = () => {};
    const { hash, onUnavailable } = setup(
      () =>
        new Promise<string>((_resolve, reject) => {
          fail = reject;
        }),
      20,
    );
    await expect(hash(PASSWORD)).resolves.toBe(`plain:${PASSWORD}`);
    fail(unreachable());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onUnavailable).toHaveBeenCalledExactlyOnceWith("timeout");
  });
});

describe("BREACHED_PASSWORD_PATHS", () => {
  it("checks exactly sign-up, reset and change password", () => {
    expect([...BREACHED_PASSWORD_PATHS].sort()).toEqual(["/change-password", "/reset-password", "/sign-up/email"]);
  });
});

describe("isBreachedPassword", () => {
  it("is true for a password in the corpus", async () => {
    pwned.breached(PASSWORD, 42);
    await expect(isBreachedPassword(PASSWORD)).resolves.toBe(true);
  });

  it("is false for a clean password", async () => {
    await expect(isBreachedPassword(PASSWORD)).resolves.toBe(false);
    expect(pwned.requests()).toHaveLength(1);
  });

  it("is false and logs one line without the password when the service can't be reached", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    pwned.unavailable("network");
    await expect(isBreachedPassword(PASSWORD)).resolves.toBe(false);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "[auth] breached-password check unavailable (unreachable); password accepted",
    );
  });

  it("is false after the timeout", async () => {
    const onUnavailable = vi.fn();
    pwned.unavailable("hang");
    await expect(isBreachedPassword(PASSWORD, { timeoutMs: 20, onUnavailable })).resolves.toBe(false);
    expect(onUnavailable).toHaveBeenCalledExactlyOnceWith("timeout");
  });
});
