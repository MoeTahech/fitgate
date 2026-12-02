type ClientError = { status?: number; code?: string } | null | undefined;

export const RATE_LIMITED_MESSAGE = "Too many attempts. Please wait a few minutes and try again.";
export const GENERIC_ERROR_MESSAGE = "Something went wrong. Please try again.";
export const BREACHED_PASSWORD_MESSAGE =
  "This password is on a list of leaked passwords that attackers try first. Choose one you don't use anywhere else.";

export function isRateLimited(error: ClientError): boolean {
  return error?.status === 429;
}

/** The server refused the password because it appears in Have I Been Pwned (Better Auth's code). */
export function isBreachedPasswordError(error: ClientError): boolean {
  return error?.code === "PASSWORD_COMPROMISED";
}

export function describeAuthError(error: ClientError, fallback = GENERIC_ERROR_MESSAGE): string {
  if (isRateLimited(error)) return RATE_LIMITED_MESSAGE;
  return fallback;
}
