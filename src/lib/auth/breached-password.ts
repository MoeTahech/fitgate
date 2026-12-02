import "server-only";
import { isAPIError } from "better-auth/api";
import { haveIBeenPwned, isPasswordCompromised } from "better-auth/plugins/haveibeenpwned";

/**
 * Passwords set through these Better Auth endpoints are checked against Have I Been Pwned. A new
 * endpoint that sets a password (admin, email-OTP or phone plugins, `/set-password`) goes here.
 */
export const BREACHED_PASSWORD_PATHS = ["/sign-up/email", "/reset-password", "/change-password"] as const;

export const BREACH_CHECK_TIMEOUT_MS = 3000;

export type BreachCheckUnavailable = "timeout" | "unreachable";

export type FailOpenOptions = {
  timeoutMs?: number;
  onUnavailable?: (reason: BreachCheckUnavailable) => void;
};

type Hash = (password: string) => Promise<string>;
type Check = (password: string) => Promise<unknown>;

const PASSWORD_COMPROMISED_CODE = haveIBeenPwned().$ERROR_CODES.PASSWORD_COMPROMISED.code;
const TIMED_OUT = Symbol("timed out");

function logUnavailable(reason: BreachCheckUnavailable): void {
  console.warn(`[auth] breached-password check unavailable (${reason}); password accepted`);
}

function isCompromisedError(error: unknown): boolean {
  return isAPIError(error) && error.body?.code === PASSWORD_COMPROMISED_CODE;
}

/** The plugin's "could not check" error: a 500 without a code. Anything else fails closed. */
function isUnreachableError(error: unknown): boolean {
  return isAPIError(error) && error.status === "INTERNAL_SERVER_ERROR" && error.body?.code === undefined;
}

async function raceTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function runFailOpen<T>(
  check: () => Promise<T>,
  fallback: () => Promise<T>,
  { timeoutMs = BREACH_CHECK_TIMEOUT_MS, onUnavailable = logUnavailable }: FailOpenOptions,
): Promise<T> {
  const work = check();
  let result: T | typeof TIMED_OUT;
  try {
    result = await raceTimeout(work, timeoutMs);
  } catch (error) {
    if (isCompromisedError(error) || !isUnreachableError(error)) throw error;
    onUnavailable("unreachable");
    return fallback();
  }
  if (result !== TIMED_OUT) return result;
  work.catch(() => {});
  onUnavailable("timeout");
  return fallback();
}

/**
 * Runs the breach check, then hashes once. Only the check is timed: when Have I Been Pwned can't
 * be reached or doesn't answer within `timeoutMs`, it reports that and hashes anyway, and a late
 * answer is ignored. A breached password and any other failure are rethrown without hashing.
 * Errors are told apart by the plugin's code and status, never by message text.
 */
export function withFailOpen(check: Check, hash: Hash, options: FailOpenOptions = {}): Hash {
  return async (password) => {
    await runFailOpen(
      async () => {
        await check(password);
      },
      async () => {},
      options,
    );
    return hash(password);
  };
}

/**
 * Better Auth's `haveIBeenPwned` plugin on `BREACHED_PASSWORD_PATHS`, failing open instead of
 * closed (see `withFailOpen`). Keeps the plugin's id and error codes. The plugin's own hash runs
 * over a no-op inner hash, so it is only the path filter and the lookup; the configured hasher
 * runs once afterwards. `hashWithoutCheck` is that configured hasher, usable once Better Auth has
 * initialised (`await auth.$context`), for hashing outside a request.
 */
export function breachedPasswordCheck() {
  const haveIBeenPwnedPlugin = haveIBeenPwned({ paths: [...BREACHED_PASSWORD_PATHS] });
  let configuredHash: Hash | undefined;
  const plugin = {
    ...haveIBeenPwnedPlugin,
    init(ctx: Parameters<typeof haveIBeenPwnedPlugin.init>[0]) {
      const hash: Hash = ctx.password.hash;
      configuredHash = hash;
      const lookupOnly = { ...ctx, password: { ...ctx.password, hash: async () => "" } };
      const check: Check = haveIBeenPwnedPlugin.init(lookupOnly).context.password.hash;
      return { context: { password: { ...ctx.password, hash: withFailOpen(check, hash) } } };
    },
  };
  const hashWithoutCheck: Hash = (password) => {
    if (!configuredHash) return Promise.reject(new Error("Better Auth is not initialised yet"));
    return configuredHash(password);
  };
  return { plugin, hashWithoutCheck };
}

/**
 * Whether the password appears in Have I Been Pwned, for code that hashes outside a request (the
 * plugin needs an endpoint context). `false` when the service can't be reached, logged like the
 * plugin path.
 */
export function isBreachedPassword(password: string, options: FailOpenOptions = {}): Promise<boolean> {
  return runFailOpen(() => isPasswordCompromised(password), async () => false, options);
}
