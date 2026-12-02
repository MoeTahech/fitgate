import { createHash, randomInt, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/auth/[...all]/route";
import { CLIENT_IP_HEADER } from "@/lib/client-ip";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { auth } from "./server";
import { resetDatabase } from "../../../tests/support/database";
import { deleteMessages, readMessageText, waitForMessages } from "../../../tests/support/mailpit";
import { pwned } from "../../../tests/support/outbound-fetch";

const PASSWORD = "correct horse battery";
const createdEmails: string[] = [];

function randomIp(): string {
  return `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
}

function uniqueEmail(): string {
  const email = `auth-${randomUUID()}@example.test`;
  createdEmails.push(email);
  return email;
}

function post(path: string, body: Record<string, unknown>, ip = randomIp(), cookie?: string): Promise<Response> {
  return POST(
    new Request(`${env.BETTER_AUTH_URL}/api/auth${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: env.BETTER_AUTH_URL,
        "x-forwarded-for": ip,
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    }),
  );
}

async function signUpVerified(email: string, password = PASSWORD): Promise<void> {
  expect((await post("/sign-up/email", { name: "Sam", email, password })).status).toBe(200);
  await db.user.update({ where: { email }, data: { emailVerified: true } });
}

/** Requests a reset for a user who already has one (verification) email and returns the link's token. */
async function requestResetToken(email: string): Promise<string> {
  const requested = await post("/request-password-reset", { email, redirectTo: "/reset-password" });
  expect(requested.status).toBe(200);
  const messages = await waitForMessages(email, 2);
  const reset = messages.find((m) => /reset your/i.test(m.Subject));
  expect(reset).toBeDefined();
  const token = /\/reset-password\/([^?\s]+)/.exec(await readMessageText(reset!.ID))?.[1];
  expect(token).toBeTruthy();
  return token!;
}

async function errorCode(response: Response): Promise<unknown> {
  return ((await response.json()) as { code?: unknown }).code;
}

function sha1Prefix(password: string): string {
  return createHash("sha1").update(password, "utf8").digest("hex").slice(0, 5).toUpperCase();
}

beforeAll(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await Promise.all(createdEmails.map((email) => deleteMessages(email)));
});

describe("sign-up", () => {
  it("creates an unverified MEMBER with a lowercase email and emails a verification link", async () => {
    const email = uniqueEmail();
    const response = await post("/sign-up/email", { name: "Sam", email: email.toUpperCase(), password: PASSWORD });
    expect(response.status).toBe(200);

    const user = await db.user.findUniqueOrThrow({ where: { email } });
    expect(user).toMatchObject({ role: "MEMBER", emailVerified: false });
    expect(await db.session.count({ where: { userId: user.id } })).toBe(0);

    const [message] = await waitForMessages(email);
    expect(message?.Subject).toMatch(/verify/i);
    expect(await readMessageText(message.ID)).toMatch(/\/api\/auth\/verify-email\?token=/);
  });

  it("ignores a client-supplied role", async () => {
    const email = uniqueEmail();
    const response = await post("/sign-up/email", { name: "Eve", email, password: PASSWORD, role: "ADMIN" });
    expect(response.status).toBe(200);
    expect((await db.user.findUniqueOrThrow({ where: { email } })).role).toBe("MEMBER");
  });

  it("answers an existing email like a new one and notifies the owner", async () => {
    const email = uniqueEmail();
    const first = await post("/sign-up/email", { name: "Sam", email, password: PASSWORD });
    await waitForMessages(email, 1);

    const second = await post("/sign-up/email", { name: "Other", email, password: `${PASSWORD}!` });
    expect(second.status).toBe(first.status);
    const shape = (body: unknown) => Object.keys((body as { user?: object }).user ?? {}).sort();
    expect(shape(await second.json())).toEqual(shape(await first.json()));

    const messages = await waitForMessages(email, 2);
    expect(messages.map((m) => m.Subject)).toEqual(
      expect.arrayContaining([expect.stringMatching(/already have/i)]),
    );
    expect(await db.user.count({ where: { email } })).toBe(1);
  });

  it("rejects names that are empty or too long", async () => {
    for (const name of ["   ", "x".repeat(101)]) {
      const email = uniqueEmail();
      expect((await post("/sign-up/email", { name, email, password: PASSWORD })).status).toBe(400);
      expect(await db.user.findUnique({ where: { email } })).toBeNull();
    }
  });

  it("rejects passwords shorter than 10 characters", async () => {
    const response = await post("/sign-up/email", { name: "Sam", email: uniqueEmail(), password: "short-pw" });
    expect(response.status).toBe(400);
  });
});

describe("sign-in", () => {
  it("refuses unverified users", async () => {
    const email = uniqueEmail();
    await post("/sign-up/email", { name: "Sam", email, password: PASSWORD });
    const response = await post("/sign-in/email", { email, password: PASSWORD });
    expect(response.status).toBe(403);
  });

  it("limits attempts per IP and email with a Retry-After header", async () => {
    const ip = randomIp();
    const email = uniqueEmail();
    const statuses: number[] = [];
    let limited: Response | undefined;
    for (let i = 0; i < 6; i++) {
      const response = await post("/sign-in/email", { email, password: "wrong password!" }, ip);
      statuses.push(response.status);
      if (response.status === 429) limited = response;
    }
    expect(statuses.slice(0, 5).every((status) => status === 401)).toBe(true);
    expect(statuses[5]).toBe(429);
    expect(Number(limited?.headers.get("Retry-After"))).toBeGreaterThan(0);
  });
});

describe("password reset", () => {
  it("stores the token hashed, revokes sessions, and is single use", async () => {
    const email = uniqueEmail();
    await signUpVerified(email);
    expect((await post("/sign-in/email", { email, password: PASSWORD })).status).toBe(200);
    const { id: userId } = await db.user.findUniqueOrThrow({ where: { email } });
    expect(await db.session.count({ where: { userId } })).toBe(1);

    const token = await requestResetToken(email);

    const rows = await db.verification.findMany();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.identifier).not.toContain(token);
      expect(row.value).not.toContain(token);
    }

    const newPassword = `${PASSWORD} renewed`;
    expect((await post("/reset-password", { token, newPassword })).status).toBe(200);
    expect(await db.session.count({ where: { userId } })).toBe(0);
    expect((await post("/reset-password", { token, newPassword: `${newPassword}!` })).status).toBe(400);
    expect((await post("/sign-in/email", { email, password: newPassword })).status).toBe(200);
  });
});

describe("sign-out", () => {
  it("deletes the database session and expires the session cookie", async () => {
    const email = uniqueEmail();
    await post("/sign-up/email", { name: "Sam", email, password: PASSWORD });
    await db.user.update({ where: { email }, data: { emailVerified: true } });
    const signIn = await post("/sign-in/email", { email, password: PASSWORD });
    const sessionCookie = signIn.headers.getSetCookie().find((c) => c.startsWith("fitgate.session_token="));
    expect(sessionCookie).toBeDefined();
    const { id: userId } = await db.user.findUniqueOrThrow({ where: { email } });
    expect(await db.session.count({ where: { userId } })).toBe(1);

    const response = await POST(
      new Request(`${env.BETTER_AUTH_URL}/api/auth/sign-out`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: env.BETTER_AUTH_URL,
          "x-forwarded-for": randomIp(),
          cookie: sessionCookie!.split(";")[0],
        },
        body: "{}",
      }),
    );

    expect(response.status).toBe(200);
    expect(await db.session.count({ where: { userId } })).toBe(0);
    const cleared = response.headers.getSetCookie().find((c) => c.startsWith("fitgate.session_token="));
    expect(cleared).toMatch(/Max-Age=0/i);
  });
});

describe("per-IP limits", () => {
  it("reads the client IP from the same header as our helpers", () => {
    expect(auth.options.advanced?.ipAddress?.ipAddressHeaders).toEqual([CLIENT_IP_HEADER]);
  });

  it("limits sign-ups per IP and adds Retry-After", async () => {
    const ip = randomIp();
    const statuses: number[] = [];
    let limited: Response | undefined;
    for (let i = 0; i < 6; i++) {
      const response = await post("/sign-up/email", { name: "Sam", email: uniqueEmail(), password: PASSWORD }, ip);
      statuses.push(response.status);
      if (response.status === 429) limited = response;
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    expect(Number(limited?.headers.get("Retry-After"))).toBeGreaterThan(0);
  });
});

describe("breached passwords", () => {
  const BREACHED = "password1234";

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("refuses a breached password on sign-up without creating the user or sending email", async () => {
    pwned.breached(BREACHED, 250_000);
    const email = uniqueEmail();

    const refused = await post("/sign-up/email", { name: "Sam", email, password: BREACHED });
    expect(refused.status).toBe(400);
    expect(await errorCode(refused)).toBe("PASSWORD_COMPROMISED");
    expect(await db.user.findUnique({ where: { email } })).toBeNull();

    expect((await post("/sign-up/email", { name: "Sam", email, password: PASSWORD })).status).toBe(200);
    const messages = await waitForMessages(email, 1);
    expect(messages.map((m) => m.Subject)).toEqual([expect.stringMatching(/verify/i)]);
  });

  it("refuses it the same way for an existing email and sends no 'already registered' email", async () => {
    pwned.breached(BREACHED);
    const fresh = await post("/sign-up/email", { name: "Sam", email: uniqueEmail(), password: BREACHED });
    const email = uniqueEmail();
    await signUpVerified(email);
    await waitForMessages(email, 1);

    const existing = await post("/sign-up/email", { name: "Other", email, password: BREACHED });
    expect(existing.status).toBe(fresh.status);
    expect(await errorCode(existing)).toBe("PASSWORD_COMPROMISED");
    expect(await errorCode(fresh)).toBe("PASSWORD_COMPROMISED");

    await requestResetToken(email);
    const subjects = (await waitForMessages(email, 2)).map((m) => m.Subject);
    expect(subjects).toHaveLength(2);
    expect(subjects).not.toEqual(expect.arrayContaining([expect.stringMatching(/already have/i)]));
  });

  it("refuses a breached password on reset and keeps the link usable", async () => {
    const email = uniqueEmail();
    await signUpVerified(email);
    const token = await requestResetToken(email);
    pwned.breached(BREACHED);

    const refused = await post("/reset-password", { token, newPassword: BREACHED });
    expect(refused.status).toBe(400);
    expect(await errorCode(refused)).toBe("PASSWORD_COMPROMISED");
    expect((await post("/sign-in/email", { email, password: BREACHED })).status).toBe(401);

    const newPassword = `${PASSWORD} renewed`;
    expect((await post("/reset-password", { token, newPassword })).status).toBe(200);
    expect((await post("/sign-in/email", { email, password: newPassword })).status).toBe(200);
  });

  it("refuses a breached new password on change password", async () => {
    const email = uniqueEmail();
    await signUpVerified(email);
    const signIn = await post("/sign-in/email", { email, password: PASSWORD });
    const cookie = signIn.headers
      .getSetCookie()
      .find((c) => c.startsWith("fitgate.session_token="))
      ?.split(";")[0];
    expect(cookie).toBeDefined();
    pwned.breached(BREACHED);

    const refused = await post("/change-password", { currentPassword: PASSWORD, newPassword: BREACHED }, randomIp(), cookie);
    expect(refused.status).toBe(400);
    expect(await errorCode(refused)).toBe("PASSWORD_COMPROMISED");
    expect((await post("/sign-in/email", { email, password: PASSWORD })).status).toBe(200);
  });

  it("accepts a clean password after one range request with only the hash prefix", async () => {
    const email = uniqueEmail();
    expect((await post("/sign-up/email", { name: "Sam", email, password: PASSWORD })).status).toBe(200);
    expect(pwned.requests()).toEqual([sha1Prefix(PASSWORD)]);
  });

  it.each([
    ["HIBP answers 500", "unreachable", () => pwned.unavailable(500)],
    ["HIBP answers 503", "unreachable", () => pwned.unavailable(503)],
    ["the network fails", "unreachable", () => pwned.unavailable("network")],
    ["the body is malformed", "unreachable", () => pwned.malformed(PASSWORD)],
    ["HIBP doesn't answer in time", "timeout", () => pwned.unavailable("hang")],
  ])(
    "accepts the password and logs one line when %s",
    async (_label, reason, arrange) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      arrange();
      const email = uniqueEmail();

      expect((await post("/sign-up/email", { name: "Sam", email, password: PASSWORD })).status).toBe(200);
      expect(await db.user.findUnique({ where: { email } })).not.toBeNull();
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        `[auth] breached-password check unavailable (${reason}); password accepted`,
      );
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).not.toContain(email);
      expect(logged).not.toContain(PASSWORD);
    },
    10_000,
  );

  it("never checks on sign-in", async () => {
    const response = await post("/sign-in/email", { email: uniqueEmail(), password: PASSWORD });
    expect(response.status).toBe(401);
    expect(pwned.requests()).toEqual([]);
  });
});
