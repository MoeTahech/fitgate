import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionUser } from "@/lib/auth/guards";
import { db } from "@/lib/db";
import { resetDatabase } from "../../../../../tests/support/database";
import {
  createCouplesPlan,
  createMembershipInvite,
  createOwnedMembership,
  createSeat,
  createUser,
} from "../../../../../tests/support/factories";
import { acceptInviteAction, type AcceptFormState } from "./actions";

const session = vi.hoisted(() => ({ user: null as SessionUser | null }));
const cache = vi.hoisted(() => ({ refresh: vi.fn() }));

vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => session.user }));
vi.mock("next/cache", () => ({ refresh: cache.refresh }));
vi.mock("@/lib/request-ip", () => ({ getRequestIp: async () => null, getRequestIpHash: async () => null }));

const DAY = 24 * 3_600_000;
// Wednesday 2 December 2026, 10:00 in Beirut (UTC+2). The gym is open 06:00-22:00 every day.
const NOW = new Date("2026-12-02T08:00:00.000Z");
// Midnight at the start of 16 December in Beirut: 15 days after the partner left on 1 December.
const DEC_16 = new Date("2026-12-15T22:00:00.000Z");
const IDLE: AcceptFormState = { status: "idle" };
const TOKEN = "partner-invite-token";

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  await resetDatabase();
  await db.gymSettings.create({ data: { id: 1, name: "Gym", timeZone: "Asia/Beirut", capacity: 50 } });
  await db.openingHours.createMany({
    data: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAtMin: 360, closesAtMin: 1320 })),
  });
});

afterEach(() => {
  session.user = null;
  vi.clearAllMocks();
  vi.useRealTimers();
});

function form(token: string): FormData {
  const data = new FormData();
  data.set("token", token);
  return data;
}

/** A Couples membership with only its owner, and a pending invite for a verified invitee. */
async function invited() {
  const owner = await createUser({ name: "Sam Owner" });
  const plan = await createCouplesPlan({ name: "Couples Premium" });
  const membership = await createOwnedMembership(owner, plan, {
    startsAt: new Date(NOW.getTime() - 5 * DAY),
    currentPeriodEnd: new Date(NOW.getTime() + 25 * DAY),
  });
  const invitee = await createUser({ name: "Pat Invitee" });
  const invite = await createMembershipInvite(membership.id, owner.id, {
    email: invitee.email,
    token: TOKEN,
    expiresAt: new Date(NOW.getTime() + 30 * DAY),
  });
  session.user = { id: invitee.id, name: invitee.name, email: invitee.email, role: "MEMBER" };
  return { membership, invitee, invite };
}

function partnerSeats(membershipId: string) {
  return db.membershipMember.findMany({ where: { membershipId, role: "PARTNER", endedAt: null }, select: { userId: true } });
}

describe("acceptInviteAction", () => {
  it("adds the invitee as partner and returns accepted without refreshing the page", async () => {
    const { membership, invitee, invite } = await invited();

    await expect(acceptInviteAction(IDLE, form(TOKEN))).resolves.toEqual({ status: "accepted" });

    expect(await partnerSeats(membership.id)).toEqual([{ userId: invitee.id }]);
    expect(await db.membershipInvite.findUniqueOrThrow({ where: { id: invite.id } })).toMatchObject({
      status: "ACCEPTED",
      acceptedById: invitee.id,
    });
    expect(cache.refresh).not.toHaveBeenCalled();
  });

  it("refuses a second accept with the same link", async () => {
    const { membership, invitee } = await invited();
    await acceptInviteAction(IDLE, form(TOKEN));

    const result = await acceptInviteAction(IDLE, form(TOKEN));

    expect(result).toEqual({ status: "error", message: "This invite has already been used." });
    expect(await partnerSeats(membership.id)).toEqual([{ userId: invitee.id }]);
  });

  it("asks a signed-out visitor to sign in and leaves the invite pending", async () => {
    const { membership, invite } = await invited();
    session.user = null;

    const result = await acceptInviteAction(IDLE, form(TOKEN));

    expect(result).toEqual({ status: "error", message: "Sign in to accept this invite." });
    expect((await db.membershipInvite.findUniqueOrThrow({ where: { id: invite.id } })).status).toBe("PENDING");
    expect(await partnerSeats(membership.id)).toEqual([]);
  });

  it("refuses an account with a different email and changes nothing", async () => {
    const { membership, invite } = await invited();
    const other = await createUser({ name: "Other Person" });
    session.user = { id: other.id, name: other.name, email: other.email, role: "MEMBER" };

    const result = await acceptInviteAction(IDLE, form(TOKEN));

    expect(result).toEqual({
      status: "error",
      message: "This invite was sent to a different email address than the one you're signed in with.",
    });
    expect((await db.membershipInvite.findUniqueOrThrow({ where: { id: invite.id } })).status).toBe("PENDING");
    expect(await partnerSeats(membership.id)).toEqual([]);
  });

  it("treats an overlong token as an invalid link", async () => {
    await invited();

    await expect(acceptInviteAction(IDLE, form("x".repeat(129)))).resolves.toEqual({
      status: "error",
      message: "This invite link is not valid.",
    });
  });
});

/** A Couples membership whose partner left yesterday, with a pending invite for a verified invitee. */
async function invitedDuringCooldown() {
  const owner = await createUser({ name: "Sam Owner" });
  const plan = await createCouplesPlan({ name: "Couples Premium" });
  const membership = await createOwnedMembership(owner, plan, {
    startsAt: new Date(NOW.getTime() - 5 * DAY),
    currentPeriodEnd: new Date(NOW.getTime() + 25 * DAY),
  });
  const former = await createUser({ name: "Alex Partner" });
  await createSeat(membership.id, former.id, {
    role: "PARTNER",
    joinedAt: new Date(NOW.getTime() - 3 * DAY),
    endedAt: new Date(NOW.getTime() - DAY),
  });
  const invitee = await createUser({ name: "Pat Invitee" });
  const invite = await createMembershipInvite(membership.id, owner.id, {
    email: invitee.email,
    token: TOKEN,
    expiresAt: new Date(NOW.getTime() + 30 * DAY),
  });
  session.user = { id: invitee.id, name: invitee.name, email: invitee.email, role: "MEMBER" };
  return { membership, invitee, invite };
}

describe("acceptInviteAction during the partner cooldown", () => {
  it("shows the date the membership can take a new partner and leaves the invite pending", async () => {
    const { membership, invite } = await invitedDuringCooldown();

    const result = await acceptInviteAction(IDLE, form(TOKEN));

    expect(result).toEqual({ status: "error", message: "This membership can take a new partner from 16 Dec 2026." });
    expect((await db.membershipInvite.findUniqueOrThrow({ where: { id: invite.id } })).status).toBe("PENDING");
    expect(await db.membershipMember.count({ where: { membershipId: membership.id, endedAt: null } })).toBe(1);
    expect(cache.refresh).not.toHaveBeenCalled();
  });

  it("accepts once the cooldown is over", async () => {
    const { membership, invitee } = await invitedDuringCooldown();
    vi.setSystemTime(DEC_16);

    await expect(acceptInviteAction(IDLE, form(TOKEN))).resolves.toEqual({ status: "accepted" });

    expect(await db.membershipMember.count({ where: { membershipId: membership.id, userId: invitee.id, endedAt: null } })).toBe(1);
    expect(cache.refresh).not.toHaveBeenCalled();
  });
});
