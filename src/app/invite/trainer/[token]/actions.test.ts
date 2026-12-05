import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionUser } from "@/lib/auth/guards";
import { db } from "@/lib/db";
import { createTrainerInvite } from "@/lib/services/trainer-invites";
import { resetDatabase } from "../../../../../tests/support/database";
import { createUser } from "../../../../../tests/support/factories";
import { acceptInviteAction, type AcceptFormState } from "./actions";

const session = vi.hoisted(() => ({ user: null as SessionUser | null }));
const cache = vi.hoisted(() => ({ refresh: vi.fn() }));

vi.mock("@/lib/auth/session", async () => {
  const guards = await import("@/lib/auth/guards");
  const getSessionUser = async () => session.user;
  return { ...guards, ...guards.createGuards(getSessionUser), getSessionUser };
});
vi.mock("next/cache", () => ({ refresh: cache.refresh }));
vi.mock("@/lib/request-ip", () => ({ getRequestIp: async () => null, getRequestIpHash: async () => null }));

const IDLE: AcceptFormState = { status: "idle" };

beforeEach(async () => {
  await resetDatabase();
});

afterEach(() => {
  session.user = null;
  vi.clearAllMocks();
});

function form(token: string): FormData {
  const data = new FormData();
  data.set("token", token);
  return data;
}

/**
 * A pending trainer invite for a signed-in, verified member. With `promotedToAdmin`, the member
 * became an admin after the invite was sent (`createTrainerInvite` refuses staff addresses).
 */
async function invited({ promotedToAdmin = false } = {}) {
  const admin = await createUser({ role: "ADMIN" });
  const user = await createUser({ name: "Casey Coach" });
  const invite = await createTrainerInvite({ actorId: admin.id, email: user.email, ipHash: null });
  const role = promotedToAdmin ? "ADMIN" : "MEMBER";
  if (promotedToAdmin) await db.user.update({ where: { id: user.id }, data: { role } });
  session.user = { id: user.id, name: user.name, email: user.email, role };
  return { user, invite };
}

async function roleOf(userId: string) {
  return (await db.user.findUniqueOrThrow({ where: { id: userId }, select: { role: true } })).role;
}

async function inviteRow(inviteId: string) {
  return db.trainerInvite.findUniqueOrThrow({ where: { id: inviteId }, select: { status: true, acceptedById: true } });
}

describe("acceptInviteAction (trainer)", () => {
  it("makes a member a trainer and returns accepted without refreshing the page", async () => {
    const { user, invite } = await invited();

    await expect(acceptInviteAction(IDLE, form(invite.token))).resolves.toEqual({ status: "accepted" });

    expect(await roleOf(user.id)).toBe("TRAINER");
    expect(await inviteRow(invite.inviteId)).toEqual({ status: "ACCEPTED", acceptedById: user.id });
    expect(await db.auditLog.count({ where: { action: "user.role_changed", targetId: user.id } })).toBe(1);
    expect(cache.refresh).not.toHaveBeenCalled();
  });

  it("keeps an admin an admin", async () => {
    const { user, invite } = await invited({ promotedToAdmin: true });

    await expect(acceptInviteAction(IDLE, form(invite.token))).resolves.toEqual({ status: "accepted" });

    expect(await roleOf(user.id)).toBe("ADMIN");
    expect(await inviteRow(invite.inviteId)).toEqual({ status: "ACCEPTED", acceptedById: user.id });
  });

  it("asks a signed-out visitor to sign in and changes nothing", async () => {
    const { user, invite } = await invited();
    session.user = null;

    const result = await acceptInviteAction(IDLE, form(invite.token));

    expect(result).toEqual({ status: "error", message: "Sign in to accept this invite." });
    expect(await roleOf(user.id)).toBe("MEMBER");
    expect((await inviteRow(invite.inviteId)).status).toBe("PENDING");
  });

  it("refuses an account with a different email and changes nothing", async () => {
    const { user, invite } = await invited();
    const other = await createUser({ name: "Other Person" });
    session.user = { id: other.id, name: other.name, email: other.email, role: "MEMBER" };

    const result = await acceptInviteAction(IDLE, form(invite.token));

    expect(result).toEqual({
      status: "error",
      message: "This invite was sent to a different email address than the one you're signed in with.",
    });
    expect(await roleOf(other.id)).toBe("MEMBER");
    expect(await roleOf(user.id)).toBe("MEMBER");
    expect((await inviteRow(invite.inviteId)).status).toBe("PENDING");
  });

  it("treats an overlong token as an invalid link", async () => {
    const { user, invite } = await invited();

    const result = await acceptInviteAction(IDLE, form("x".repeat(129)));

    expect(result).toEqual({ status: "error", message: "This invite link is not valid." });
    expect(await roleOf(user.id)).toBe("MEMBER");
    expect((await inviteRow(invite.inviteId)).status).toBe("PENDING");
  });

  it("refuses a second accept with the same link", async () => {
    const { user, invite } = await invited();
    await acceptInviteAction(IDLE, form(invite.token));

    const result = await acceptInviteAction(IDLE, form(invite.token));

    expect(result).toEqual({ status: "error", message: "This invite has already been used." });
    expect(await roleOf(user.id)).toBe("TRAINER");
    expect(await db.auditLog.count({ where: { action: "user.role_changed", targetId: user.id } })).toBe(1);
  });
});
