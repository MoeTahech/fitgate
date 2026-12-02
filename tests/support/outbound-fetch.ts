import { createHash } from "node:crypto";

/**
 * Tests never reach the internet. `installOutboundFetchGuard()` (run by `tests/setup.ts`) replaces
 * `fetch`: loopback hosts (local services, also in CI) pass through on any port, the Have I Been
 * Pwned range API is answered by the `pwned` fake, and every other host throws.
 */

const PWNED_HOSTNAME = "api.pwnedpasswords.com";
const ALLOWED_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
const RANGE_PATH = /^\/range\/([0-9A-F]{5})$/;
const PADDING_LINES = [`${"0".repeat(35)}:0`, `${"F".repeat(35)}:0`, `${"0123456789ABCDEF".repeat(2)}012:3`];

export type PwnedFailure = "network" | 500 | 503 | "hang";

type PwnedState = {
  entries: Map<string, string[]>;
  failure: PwnedFailure | null;
  requests: string[];
};

const state: PwnedState = { entries: new Map(), failure: null, requests: [] };

function sha1Parts(password: string): { prefix: string; suffix: string } {
  const hash = createHash("sha1").update(password, "utf8").digest("hex").toUpperCase();
  return { prefix: hash.slice(0, 5), suffix: hash.slice(5) };
}

function addEntry(password: string, count: string): void {
  const { prefix, suffix } = sha1Parts(password);
  state.entries.set(prefix, [...(state.entries.get(prefix) ?? []), `${suffix}:${count}`]);
}

function waitForAbort(signal: AbortSignal | null | undefined): Promise<never> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

async function answerPwned(url: URL, signal: AbortSignal | null | undefined): Promise<Response> {
  const prefix = url.protocol === "https:" ? RANGE_PATH.exec(url.pathname)?.[1] : undefined;
  if (!prefix) return new Response("Not found", { status: 404 });
  state.requests.push(prefix);

  switch (state.failure) {
    case "network":
      throw new TypeError("fetch failed");
    case "hang":
      return waitForAbort(signal);
    case 500:
    case 503:
      return new Response("Service unavailable", { status: state.failure });
    case null:
      break;
  }

  const lines = [...(state.entries.get(prefix) ?? []), ...PADDING_LINES];
  return new Response(lines.join("\r\n"), { status: 200, headers: { "content-type": "text/plain" } });
}

/** Controls the fake Have I Been Pwned range API. Reset after every test by `tests/setup.ts`. */
export const pwned = {
  /** The password is in the corpus `count` times. */
  breached(password: string, count = 1): void {
    addEntry(password, String(count));
  },
  /** The password's line carries an invalid count, which the checker must reject. */
  malformed(password: string): void {
    addEntry(password, "1.5");
  },
  /** Every range request fails this way until `reset()`. */
  unavailable(failure: PwnedFailure): void {
    state.failure = failure;
  },
  /** Hash prefixes requested since the last reset, in order. */
  requests(): string[] {
    return [...state.requests];
  },
  reset(): void {
    state.entries.clear();
    state.failure = null;
    state.requests = [];
  },
};

function urlOf(input: RequestInfo | URL): URL {
  if (input instanceof URL) return input;
  return new URL(typeof input === "string" ? input : input.url);
}

export function createGuardedFetch(passThrough: typeof fetch): typeof fetch {
  return async (input, init) => {
    const url = urlOf(input);
    if (url.hostname === PWNED_HOSTNAME) {
      return answerPwned(url, init?.signal ?? (input instanceof Request ? input.signal : undefined));
    }
    if (ALLOWED_HOSTNAMES.has(url.hostname)) return passThrough(input, init);
    throw new Error(`Outbound request to ${url.hostname} blocked in tests`);
  };
}

const GUARDED = Symbol.for("fitgate.tests.outboundFetchGuard");
type MarkedFetch = typeof fetch & { [GUARDED]?: typeof fetch };

export function installOutboundFetchGuard(): void {
  const current = globalThis.fetch as MarkedFetch;
  const real = current[GUARDED] ?? current.bind(globalThis);
  const guarded: MarkedFetch = createGuardedFetch(real);
  guarded[GUARDED] = real;
  globalThis.fetch = guarded;
}
