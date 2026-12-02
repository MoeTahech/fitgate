import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createGuardedFetch, pwned } from "./outbound-fetch";

const MAILPIT_UI = `http://localhost:${process.env.MAILPIT_UI_PORT ?? "8025"}`;

function stubFetch() {
  const passThrough = vi.fn<typeof fetch>(async () => new Response("passed"));
  return { passThrough, guarded: createGuardedFetch(passThrough) };
}

function rangeUrl(password: string): { url: string; suffix: string } {
  const hash = createHash("sha1").update(password, "utf8").digest("hex").toUpperCase();
  return { url: `https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`, suffix: hash.slice(5) };
}

function countFor(body: string, suffix: string): string | undefined {
  return body
    .split("\r\n")
    .find((line) => line.startsWith(`${suffix}:`))
    ?.slice(suffix.length + 1);
}

describe("outbound fetch guard", () => {
  it("is installed globally and lets a real loopback request through", async () => {
    const response = await fetch(`${MAILPIT_UI}/api/v1/info`);
    expect(response.ok).toBe(true);
  });

  it("blocks the internet through the installed global", async () => {
    await expect(fetch("https://example.com/")).rejects.toThrow("Outbound request to example.com blocked in tests");
  });

  it.each([
    "http://localhost:5433/",
    "http://localhost/",
    "http://127.0.0.1:65000/path",
    "http://[::1]:8025/api",
    "https://localhost:3000/",
  ])("passes %s through by hostname, whatever the port", async (target) => {
    const { passThrough, guarded } = stubFetch();
    for (const input of [target, new URL(target), new Request(target)]) {
      expect(await (await guarded(input)).text()).toBe("passed");
    }
    expect(passThrough).toHaveBeenCalledTimes(3);
  });

  it.each(["https://example.com/", "http://localhost.example.com/", "http://127.0.0.2:8025/", "http://10.0.0.1/"])(
    "blocks %s without calling fetch",
    async (target) => {
      const { passThrough, guarded } = stubFetch();
      const hostname = new URL(target).hostname;
      for (const input of [target, new URL(target), new Request(target)]) {
        await expect(guarded(input)).rejects.toThrow(`Outbound request to ${hostname} blocked in tests`);
      }
      expect(passThrough).not.toHaveBeenCalled();
    },
  );
});

describe("pwned fake", () => {
  it("answers clean by default and records the prefix", async () => {
    const { url, suffix } = rangeUrl("a clean test password");
    const response = await fetch(url, { headers: { "Add-Padding": "true" } });

    expect(response.status).toBe(200);
    expect(countFor(await response.text(), suffix)).toBeUndefined();
    expect(pwned.requests()).toEqual([url.slice(-5)]);
  });

  it("lists a breached password with its count, and only for its prefix", async () => {
    pwned.breached("a breached test password", 42);
    const breached = rangeUrl("a breached test password");
    const other = rangeUrl("another test password");

    expect(countFor(await (await fetch(breached.url)).text(), breached.suffix)).toBe("42");
    expect(countFor(await (await fetch(other.url)).text(), breached.suffix)).toBeUndefined();
  });

  it("gives a malformed password an invalid count", async () => {
    pwned.malformed("a malformed test password");
    const { url, suffix } = rangeUrl("a malformed test password");
    const count = countFor(await (await fetch(url)).text(), suffix);

    expect(count).toBeDefined();
    expect(Number.isSafeInteger(Number(count))).toBe(false);
  });

  it.each([500, 503] as const)("answers %i when unavailable with that status", async (status) => {
    pwned.unavailable(status);
    expect((await fetch(rangeUrl("any password").url)).status).toBe(status);
  });

  it("rejects like a network failure", async () => {
    pwned.unavailable("network");
    await expect(fetch(rangeUrl("any password").url)).rejects.toThrow(TypeError);
  });

  it("hangs until the request is aborted", async () => {
    pwned.unavailable("hang");
    const controller = new AbortController();
    const pending = fetch(rangeUrl("any password").url, { signal: controller.signal });
    const settled = vi.fn();
    void pending.then(settled, settled);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).not.toHaveBeenCalled();
    controller.abort(new Error("aborted by test"));
    await expect(pending).rejects.toThrow("aborted by test");
  });

  it("rejects at once when the signal is already aborted", async () => {
    pwned.unavailable("hang");
    const signal = AbortSignal.abort(new Error("aborted before the request"));
    await expect(fetch(rangeUrl("any password").url, { signal })).rejects.toThrow("aborted before the request");
  });

  it("returns 404 for anything but a range request", async () => {
    expect((await fetch("https://api.pwnedpasswords.com/range/xyz")).status).toBe(404);
    expect(pwned.requests()).toEqual([]);
  });

  it("reset restores the clean default", async () => {
    pwned.breached("a breached test password");
    pwned.unavailable(503);
    pwned.reset();
    const { url, suffix } = rangeUrl("a breached test password");
    const response = await fetch(url);

    expect(response.status).toBe(200);
    expect(countFor(await response.text(), suffix)).toBeUndefined();
    expect(pwned.requests()).toHaveLength(1);
  });
});
