import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import type { FreezeStatus, PlanType } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { addDaysToDate, formatLocalTime, startOfZonedDay } from "@/lib/time";
import { resetDatabase } from "../../../../tests/support/database";
import {
  createClassPackPlan,
  createCouplesPlan,
  createDayPassPlan,
  createFreeze,
  createGymTrialPlan,
  createOwnedMembership,
  createPlan,
  createSeat,
  createThreeMonthPlan,
  createUser,
  createYearlyPlan,
} from "../../../../tests/support/factories";
import { expectMembershipError } from "../../../../tests/support/membership-errors";
import { approveFreeze, cancelFreeze, rejectFreeze, requestFreeze, type RequestFreezeInput } from "./freezes";
import { createManualMembership, extendManualMembership } from "./manual";
import { effectiveStatus, isUsableAt } from "./rules";

const TZ = "Asia/Beirut";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// Wednesday 2 December 2026, 10:00 in Beirut (UTC+2). The gym is open 06:00-22:00 every day.
const NOW = new Date("2026-12-02T08:00:00.000Z");
// Periods end at closing time (22:00) on their last day: UTC+2 in March, UTC+3 from the March
// DST change on.
const THREE_MONTHS_LATER = new Date("2027-03-02T20:00:00.000Z");
const SIX_MONTHS_LATER = new Date("2027-06-02T19:00:00.000Z");
const NINE_MONTHS_LATER = new Date("2027-09-02T19:00:00.000Z");
// The same ends after a 7-day freeze: closing time on the last day 7 days later.
const THREE_MONTHS_LATER_PLUS_7 = new Date("2027-03-09T20:00:00.000Z");
const SIX_MONTHS_LATER_PLUS_7 = new Date("2027-06-09T19:00:00.000Z");
const NINE_MONTHS_LATER_PLUS_7 = new Date("2027-09-09T19:00:00.000Z");
// Local midnights in Beirut (UTC+2 in winter).
const DEC_4 = new Date("2026-12-03T22:00:00.000Z");
const DEC_10 = new Date("2026-12-09T22:00:00.000Z");
const DEC_17 = new Date("2026-12-16T22:00:00.000Z");
const MISSING_ID = "0190f2a0-0000-7000-8000-000000000000";

const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);
const plus = (instant: Date, offsetMs: number) => new Date(instant.getTime() + offsetMs);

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
  vi.useRealTimers();
});

/**
 * A member with a manual membership from now on `plan` (a new Basic 3 months by default), plus
 * `extensions` more periods.
 */
async function manualMembership(extensions = 0, plan?: { id: string }) {
  const admin = await createUser({ role: "ADMIN" });
  const member = await createUser();
  const planId = (plan ?? (await createThreeMonthPlan())).id;
  const created = await createManualMembership({ actorId: admin.id, userId: member.id, planId, method: "CASH" });
  const paymentIds = [created.paymentId];
  for (let i = 0; i < extensions; i++) {
    const extension = await extendManualMembership({ actorId: admin.id, membershipId: created.membershipId, method: "CASH" });
    paymentIds.push(extension.paymentId);
  }
  return { admin, member, membershipId: created.membershipId, paymentIds };
}

function request(member: { id: string }, membershipId: string, firstDay: string, lastDay: string, overrides: Partial<RequestFreezeInput> = {}) {
  return requestFreeze({ userId: member.id, membershipId, firstDay, lastDay, category: "OTHER", ipHash: "ip", ...overrides });
}

function approve(admin: { id: string }, freezeId: string) {
  return approveFreeze({ actorId: admin.id, freezeId, ipHash: "ip" });
}

function getFreeze(id: string) {
  return db.membershipFreeze.findUniqueOrThrow({ where: { id } });
}

function getMembership(id: string) {
  return db.membership.findUniqueOrThrow({ where: { id }, include: { plan: true } });
}

function paymentPeriods(membershipId: string) {
  return db.payment.findMany({
    where: { membershipId },
    orderBy: { periodStart: "asc" },
    select: { periodStart: true, periodEnd: true },
  });
}

function auditRows(action: string) {
  return db.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });
}

/** Whether the membership grants access at `t`, from its stored state and freezes. */
async function usableAt(membershipId: string, t: Date) {
  const membership = await getMembership(membershipId);
  const freezes = await db.membershipFreeze.findMany({ where: { membershipId } });
  return isUsableAt(membership, freezes, t);
}

describe("requestFreeze", () => {
  it("records a request for whole local days, leaving the period unchanged, and audits it", async () => {
    const { member, membershipId } = await manualMembership();

    const result = await request(member, membershipId, "2026-12-10", "2026-12-16", { category: "TRAVEL" });

    expect(result).toEqual({
      freezeId: expect.any(String),
      membershipId,
      status: "REQUESTED",
      startsAt: DEC_10,
      endsAt: DEC_17,
      periodShift: null,
    });
    expect(await getFreeze(result.freezeId)).toMatchObject({
      membershipId,
      requestedById: member.id,
      status: "REQUESTED",
      category: "TRAVEL",
      startsAt: DEC_10,
      endsAt: DEC_17,
      decidedById: null,
      decidedAt: null,
      createdAt: NOW,
    });
    expect((await getMembership(membershipId)).currentPeriodEnd).toEqual(THREE_MONTHS_LATER);
    expect(await auditRows("membership_freeze.requested")).toEqual([
      expect.objectContaining({
        actorId: member.id,
        targetType: "membership_freeze",
        targetId: result.freezeId,
        ipHash: "ip",
        createdAt: NOW,
        details: { membershipId, startsAt: DEC_10.toISOString(), endsAt: DEC_17.toISOString() },
      }),
    ]);
  });

  it("starts no earlier than the day after tomorrow", async () => {
    const { member, membershipId } = await manualMembership();

    const tooSoon = await expectMembershipError(request(member, membershipId, "2026-12-03", "2026-12-05"), "INVALID_FREEZE_DATES");
    expect(tooSoon.details).toEqual({ reason: "TOO_SOON" });

    await expect(request(member, membershipId, "2026-12-04", "2026-12-05")).resolves.toMatchObject({ startsAt: DEC_4 });
  });

  it("lasts 1 to 30 days and starts before the period end", async () => {
    const first = await manualMembership();
    const errors = [
      ["2026-12-10", "2026-12-09", "END_BEFORE_START"],
      ["2026-12-10", "2027-01-09", "TOO_LONG"],
      ["2027-03-03", "2027-03-03", "AFTER_PERIOD_END"],
    ] as const;
    for (const [firstDay, lastDay, reason] of errors) {
      const error = await expectMembershipError(request(first.member, first.membershipId, firstDay, lastDay), "INVALID_FREEZE_DATES");
      expect(error.details).toEqual({ reason });
    }
    await expect(request(first.member, first.membershipId, "2026-12-10", "2027-02-30")).rejects.toThrow(ZodError);

    await expect(request(first.member, first.membershipId, "2026-12-10", "2027-01-08")).resolves.toMatchObject({
      startsAt: DEC_10,
      endsAt: plus(DEC_10, 30 * DAY),
    });
    const second = await manualMembership();
    await expect(request(second.member, second.membershipId, "2027-03-02", "2027-03-02")).resolves.toMatchObject({
      startsAt: new Date("2027-03-01T22:00:00.000Z"),
      endsAt: new Date("2027-03-02T22:00:00.000Z"),
    });
  });

  it("allows 30 days across the October DST change, which are 30 days 1 hour long, and shifts the end 30 local days", async () => {
    // Friday 1 October 2027, 10:00 in Beirut (UTC+3); clocks go back to UTC+2 at midnight on 31 October.
    vi.setSystemTime(new Date("2027-10-01T07:00:00.000Z"));
    const { admin, member, membershipId } = await manualMembership();
    const end = (await getMembership(membershipId)).currentPeriodEnd;

    const freeze = await request(member, membershipId, "2027-10-15", "2027-11-13");

    expect(freeze.startsAt).toEqual(new Date("2027-10-14T21:00:00.000Z"));
    expect(freeze.endsAt).toEqual(new Date("2027-11-13T22:00:00.000Z"));
    // Closing time on 1 January 2028, then on 31 January.
    expect(end).toEqual(new Date("2028-01-01T20:00:00.000Z"));
    expect((await approve(admin, freeze.freezeId)).periodShift).toEqual({
      previousEnd: end,
      newEnd: new Date("2028-01-31T20:00:00.000Z"),
    });
  });

  it("is only for the owner, on a running manual membership on a recurring base plan", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const owner = await createUser();
    const partner = await createUser();
    const couples = await createManualMembership({
      actorId: admin.id,
      userId: owner.id,
      planId: (await createCouplesPlan({ intervalMonths: 3, maxFreezeDaysPerYear: 30 })).id,
      method: "CASH",
    });
    await createSeat(couples.membershipId, partner.id, { role: "PARTNER", joinedAt: NOW });
    const range = ["2026-12-10", "2026-12-16"] as const;

    await expectMembershipError(request(partner, couples.membershipId, ...range), "NOT_OWNER");
    await expectMembershipError(request(admin, couples.membershipId, ...range), "NOT_OWNER");
    await expectMembershipError(request(owner, MISSING_ID, ...range), "MEMBERSHIP_NOT_FOUND");

    const notFreezable = [
      { plan: await createDayPassPlan() },
      { plan: await createClassPackPlan() },
      { plan: await createGymTrialPlan(), source: "TRIAL" as const },
      { plan: await createThreeMonthPlan(), source: "STRIPE" as const },
    ];
    for (const { plan, source } of notFreezable) {
      const other = await createUser();
      const membership = await createOwnedMembership(other, plan, { source });
      await expectMembershipError(request(other, membership.id, ...range), "NOT_FREEZABLE");
    }

    const lapsed = await manualMembership();
    vi.setSystemTime(at(91 * DAY));
    await expectMembershipError(request(lapsed.member, lapsed.membershipId, "2027-03-10", "2027-03-12"), "MEMBERSHIP_ENDED");

    await db.user.update({ where: { id: owner.id }, data: { anonymizedAt: NOW } });
    await expectMembershipError(request(owner, couples.membershipId, "2027-03-10", "2027-03-12"), "USER_ANONYMIZED");
    expect(await db.membershipFreeze.count()).toBe(0);
  });

  it("allows one open freeze; a lapsed request or a finished freeze no longer blocks a new one", async () => {
    const { admin, member, membershipId } = await manualMembership();
    const lapsing = await request(member, membershipId, "2026-12-10", "2026-12-16");
    await expectMembershipError(request(member, membershipId, "2026-12-20", "2026-12-21"), "FREEZE_ALREADY_OPEN");

    vi.setSystemTime(at(10 * DAY));
    const approved = await request(member, membershipId, "2026-12-20", "2026-12-21");
    expect((await getFreeze(lapsing.freezeId)).status).toBe("CANCELLED");
    expect(await auditRows("membership_freeze.cancelled")).toEqual([
      expect.objectContaining({ actorId: null, targetId: lapsing.freezeId, details: { membershipId, via: "lapsed" } }),
    ]);
    await approve(admin, approved.freezeId);
    await expectMembershipError(request(member, membershipId, "2026-12-28", "2026-12-29"), "FREEZE_ALREADY_OPEN");

    vi.setSystemTime(at(23 * DAY));
    await expect(request(member, membershipId, "2026-12-28", "2026-12-29")).resolves.toMatchObject({ status: "REQUESTED" });
    expect((await getFreeze(approved.freezeId)).status).toBe("COMPLETED");
  });

  it("opens one freeze under two concurrent requests", async () => {
    const { member, membershipId } = await manualMembership();

    const results = await Promise.allSettled([
      request(member, membershipId, "2026-12-10", "2026-12-16"),
      request(member, membershipId, "2026-12-20", "2026-12-21"),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected");
    await expectMembershipError(Promise.reject(rejected?.reason), "FREEZE_ALREADY_OPEN");
    expect(await db.membershipFreeze.count()).toBe(1);
  });
});

describe("freeze reason category", () => {
  it("is required and must be one of the four categories", async () => {
    const { member, membershipId } = await manualMembership();

    await expect(request(member, membershipId, "2026-12-10", "2026-12-16", { category: undefined })).rejects.toThrow(ZodError);
    await expect(
      request(member, membershipId, "2026-12-10", "2026-12-16", { category: "VACATION" as never }),
    ).rejects.toThrow(ZodError);
    expect(await db.membershipFreeze.count()).toBe(0);

    const { freezeId } = await request(member, membershipId, "2026-12-10", "2026-12-16", { category: "INJURY_OR_ILLNESS" });
    expect((await getFreeze(freezeId)).category).toBe("INJURY_OR_ILLNESS");
    const [row] = await auditRows("membership_freeze.requested");
    expect(row.details).not.toHaveProperty("category");
    expect(JSON.stringify(row.details)).not.toContain("INJURY_OR_ILLNESS");
  });
});

describe("freeze cap", () => {
  /** A freeze of whole local days `first` to `last` (YYYY-MM-DD), written directly. */
  function pastFreeze(membershipId: string, requestedById: string, first: string, last: string, status: FreezeStatus = "COMPLETED") {
    const day = (iso: string) => ({ year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)), day: Number(iso.slice(8, 10)) });
    return createFreeze(membershipId, requestedById, {
      status,
      startsAt: startOfZonedDay(day(first), TZ),
      endsAt: startOfZonedDay(addDaysToDate(day(last), 1), TZ),
    });
  }

  /** A manual membership on `plan` that started 400 days ago and runs 100 more days. */
  async function longMembership(plan: { id: string; type: PlanType }) {
    const member = await createUser();
    const membership = await createOwnedMembership(member, plan, { startsAt: at(-400 * DAY), currentPeriodEnd: at(100 * DAY) });
    return { member, membershipId: membership.id };
  }

  it("accepts exactly 30 days on a 3-month plan, and refuses 31 in total (10 approved + 21) with the days left", async () => {
    const whole = await manualMembership();
    const full = await request(whole.member, whole.membershipId, "2026-12-10", "2027-01-08");
    await expect(approve(whole.admin, full.freezeId)).resolves.toMatchObject({ status: "APPROVED" });

    const { admin, member, membershipId } = await manualMembership();
    const first = await request(member, membershipId, "2026-12-04", "2026-12-13");
    await approve(admin, first.freezeId);
    vi.setSystemTime(at(12 * DAY));

    const error = await expectMembershipError(request(member, membershipId, "2026-12-20", "2027-01-09"), "FREEZE_LIMIT_REACHED");
    expect(error.details).toEqual({ daysLeft: 20, capDays: 30 });
    expect(await db.membershipFreeze.count({ where: { membershipId } })).toBe(1);

    const second = await request(member, membershipId, "2026-12-20", "2027-01-08");
    await expect(approve(admin, second.freezeId)).resolves.toMatchObject({ status: "APPROVED" });
  });

  it("accepts exactly 60 days on a yearly plan (30 + 30), and refuses one more day with 0 left", async () => {
    const { admin, member, membershipId } = await manualMembership(0, await createYearlyPlan());
    const first = await request(member, membershipId, "2026-12-04", "2027-01-02");
    await approve(admin, first.freezeId);

    vi.setSystemTime(at(32 * DAY));
    const second = await request(member, membershipId, "2027-01-10", "2027-02-08");
    await expect(approve(admin, second.freezeId)).resolves.toMatchObject({ status: "APPROVED" });

    vi.setSystemTime(at(69 * DAY));
    const error = await expectMembershipError(request(member, membershipId, "2027-02-15", "2027-02-15"), "FREEZE_LIMIT_REACHED");
    expect(error.details).toEqual({ daysLeft: 0, capDays: 60 });
  });

  it("counts only the days inside the 12 months ending on the new freeze's last day", async () => {
    const plan = await createYearlyPlan();
    // 59 days inside the window that ends on 10 December 2026, which starts on 11 December 2025.
    const counted = [
      ["2026-03-01", "2026-03-30"],
      ["2026-06-01", "2026-06-29"],
    ] as const;

    const edge = await longMembership(plan);
    for (const [first, last] of counted) await pastFreeze(edge.membershipId, edge.member.id, first, last);
    await pastFreeze(edge.membershipId, edge.member.id, "2025-11-11", "2025-12-10");
    await expect(request(edge.member, edge.membershipId, "2026-12-10", "2026-12-10")).resolves.toMatchObject({ status: "REQUESTED" });

    const inside = await longMembership(plan);
    for (const [first, last] of counted) await pastFreeze(inside.membershipId, inside.member.id, first, last);
    await pastFreeze(inside.membershipId, inside.member.id, "2025-11-12", "2025-12-11");
    const error = await expectMembershipError(request(inside.member, inside.membershipId, "2026-12-10", "2026-12-10"), "FREEZE_LIMIT_REACHED");
    expect(error.details).toEqual({ daysLeft: 0, capDays: 60 });
  });

  it("doesn't count cancelled, rejected, or lapsed freezes", async () => {
    const { member, membershipId } = await longMembership(await createThreeMonthPlan());
    await pastFreeze(membershipId, member.id, "2026-10-01", "2026-10-30", "CANCELLED");
    await pastFreeze(membershipId, member.id, "2026-11-01", "2026-11-30", "REJECTED");
    const lapsed = await pastFreeze(membershipId, member.id, "2026-12-01", "2026-12-03", "REQUESTED");

    await expect(request(member, membershipId, "2026-12-04", "2027-01-02")).resolves.toMatchObject({ status: "REQUESTED" });
    expect((await getFreeze(lapsed.id)).status).toBe("CANCELLED");
  });

  it("refuses freezes on monthly and 6-month plans, whose cap is 0", async () => {
    for (const plan of [await createPlan(), await createPlan({ intervalMonths: 6 })]) {
      const { member, membershipId } = await manualMembership(0, plan);
      await expectMembershipError(request(member, membershipId, "2026-12-10", "2026-12-16"), "FREEZE_NOT_ON_PLAN");
    }
    expect(await db.membershipFreeze.count()).toBe(0);
    expect(await auditRows("membership_freeze.requested")).toEqual([]);
  });

  it("checks the cap again at approval and changes nothing when it no longer fits", async () => {
    const { admin, member, membershipId } = await manualMembership();
    const { freezeId } = await request(member, membershipId, "2026-12-10", "2026-12-16");
    const { planId } = await getMembership(membershipId);
    const unchanged = async () => {
      expect(await getFreeze(freezeId)).toMatchObject({ status: "REQUESTED", decidedById: null, decidedAt: null });
      expect((await getMembership(membershipId)).currentPeriodEnd).toEqual(THREE_MONTHS_LATER);
      expect(await paymentPeriods(membershipId)).toEqual([{ periodStart: NOW, periodEnd: THREE_MONTHS_LATER }]);
      expect(await auditRows("membership_freeze.approved")).toEqual([]);
    };

    await db.plan.update({ where: { id: planId }, data: { maxFreezeDaysPerYear: 5 } });
    const limit = await expectMembershipError(approve(admin, freezeId), "FREEZE_LIMIT_REACHED");
    expect(limit.details).toEqual({ daysLeft: 5, capDays: 5 });
    await unchanged();

    await db.plan.update({ where: { id: planId }, data: { maxFreezeDaysPerYear: 0 } });
    await expectMembershipError(approve(admin, freezeId), "FREEZE_NOT_ON_PLAN");
    await unchanged();

    await db.plan.update({ where: { id: planId }, data: { maxFreezeDaysPerYear: 7 } });
    await expect(approve(admin, freezeId)).resolves.toMatchObject({ status: "APPROVED" });
  });

  it("counts the membership's other completed freezes at approval", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const { member, membershipId } = await longMembership(await createThreeMonthPlan());
    const { freezeId } = await request(member, membershipId, "2026-12-10", "2026-12-14");
    await pastFreeze(membershipId, member.id, "2026-11-01", "2026-11-26");

    const error = await expectMembershipError(approve(admin, freezeId), "FREEZE_LIMIT_REACHED");
    expect(error.details).toEqual({ daysLeft: 4, capDays: 30 });
    expect((await getFreeze(freezeId)).status).toBe("REQUESTED");
  });
});

describe("approveFreeze", () => {
  it("moves the period end and the later payment periods by the freeze's days to closing time, and blocks access in the window", async () => {
    const { admin, member, membershipId } = await manualMembership(1);
    const { freezeId } = await request(member, membershipId, "2026-12-10", "2026-12-16");
    const later = at(HOUR);
    vi.setSystemTime(later);

    const result = await approve(admin, freezeId);

    const shiftedEnd = SIX_MONTHS_LATER_PLUS_7;
    expect(result).toMatchObject({ status: "APPROVED", periodShift: { previousEnd: SIX_MONTHS_LATER, newEnd: shiftedEnd } });
    expect(await getFreeze(freezeId)).toMatchObject({ status: "APPROVED", decidedById: admin.id, decidedAt: later });
    expect(await getMembership(membershipId)).toMatchObject({ status: "ACTIVE", currentPeriodStart: NOW, currentPeriodEnd: shiftedEnd });
    expect(await paymentPeriods(membershipId)).toEqual([
      { periodStart: NOW, periodEnd: THREE_MONTHS_LATER_PLUS_7 },
      { periodStart: THREE_MONTHS_LATER_PLUS_7, periodEnd: shiftedEnd },
    ]);
    expect(await auditRows("membership_freeze.approved")).toEqual([
      expect.objectContaining({
        actorId: admin.id,
        targetId: freezeId,
        ipHash: "ip",
        createdAt: later,
        details: { membershipId, previousEnd: SIX_MONTHS_LATER.toISOString(), newEnd: shiftedEnd.toISOString() },
      }),
    ]);

    expect(await usableAt(membershipId, plus(DEC_10, -1))).toBe(true);
    expect(await usableAt(membershipId, DEC_10)).toBe(false);
    expect(await usableAt(membershipId, plus(DEC_17, -1))).toBe(false);
    expect(await usableAt(membershipId, DEC_17)).toBe(true);
    const membership = await getMembership(membershipId);
    const freezes = await db.membershipFreeze.findMany({ where: { membershipId } });
    expect(effectiveStatus(membership, freezes, plus(DEC_10, DAY))).toBe("FROZEN");
    expect(effectiveStatus(membership, freezes, DEC_17)).toBe("ACTIVE");
  });

  it("shifts the end by one local day for Beirut's DST-start day, which starts at 01:00 and lasts 23 hours", async () => {
    // Wednesday 10 March 2027, 10:00 in Beirut (UTC+2); clocks jump from 00:00 to 01:00 on 28 March.
    vi.setSystemTime(new Date("2027-03-10T08:00:00.000Z"));
    const { admin, member, membershipId } = await manualMembership();
    const end = (await getMembership(membershipId)).currentPeriodEnd;

    const freeze = await request(member, membershipId, "2027-03-28", "2027-03-28");

    expect(freeze.startsAt).toEqual(new Date("2027-03-27T22:00:00.000Z"));
    expect(formatLocalTime(freeze.startsAt, "Asia/Beirut")).toBe("01:00");
    expect(freeze.endsAt.getTime() - freeze.startsAt.getTime()).toBe(23 * HOUR);

    // Closing time on 10 June, then on 11 June (UTC+3).
    expect(end).toEqual(new Date("2027-06-10T19:00:00.000Z"));
    expect((await approve(admin, freeze.freezeId)).periodShift).toEqual({
      previousEnd: end,
      newEnd: new Date("2027-06-11T19:00:00.000Z"),
    });
    expect(await usableAt(membershipId, plus(freeze.startsAt, -1))).toBe(true);
    expect(await usableAt(membershipId, freeze.startsAt)).toBe(false);
    expect(await usableAt(membershipId, freeze.endsAt)).toBe(true);
  });

  it("rejects a freeze that has started or isn't requested, a non-admin actor, and an unknown freeze", async () => {
    const { admin, member, membershipId } = await manualMembership();
    const trainer = await createUser({ role: "TRAINER" });
    const { freezeId } = await request(member, membershipId, "2026-12-10", "2026-12-16");

    await expectMembershipError(approve(member, freezeId), "ACTOR_NOT_ADMIN");
    await expectMembershipError(approve(trainer, freezeId), "ACTOR_NOT_ADMIN");
    await expectMembershipError(approve(admin, MISSING_ID), "FREEZE_NOT_FOUND");

    vi.setSystemTime(DEC_10);
    await expectMembershipError(approve(admin, freezeId), "FREEZE_STARTED");
    expect((await getMembership(membershipId)).currentPeriodEnd).toEqual(THREE_MONTHS_LATER);

    const other = await manualMembership();
    const approved = await request(other.member, other.membershipId, "2026-12-20", "2026-12-21");
    await approve(admin, approved.freezeId);
    await expectMembershipError(approve(admin, approved.freezeId), "FREEZE_NOT_OPEN");
  });
});

describe("rejectFreeze", () => {
  it("rejects a requested freeze with an optional reason kept out of the audit, leaving the period unchanged", async () => {
    const { admin, member, membershipId } = await manualMembership();
    const { freezeId } = await request(member, membershipId, "2026-12-10", "2026-12-16");

    await expect(
      rejectFreeze({ actorId: admin.id, freezeId, reason: "Call me at someone@example.test", ipHash: "ip" }),
    ).rejects.toThrow(ZodError);
    const result = await rejectFreeze({ actorId: admin.id, freezeId, reason: "  Peak season  ", ipHash: "ip" });

    expect(result).toMatchObject({ status: "REJECTED", periodShift: null });
    expect(await getFreeze(freezeId)).toMatchObject({ status: "REJECTED", decidedById: admin.id, decidedAt: NOW, reason: "Peak season" });
    expect((await getMembership(membershipId)).currentPeriodEnd).toEqual(THREE_MONTHS_LATER);
    expect(await auditRows("membership_freeze.rejected")).toEqual([
      expect.objectContaining({ actorId: admin.id, targetId: freezeId, details: { membershipId } }),
    ]);
    expect(JSON.stringify(await db.auditLog.findMany())).not.toContain("Peak season");

    await expectMembershipError(rejectFreeze({ actorId: admin.id, freezeId, ipHash: "ip" }), "FREEZE_NOT_OPEN");
    await expect(request(member, membershipId, "2026-12-20", "2026-12-21")).resolves.toMatchObject({ status: "REQUESTED" });
  });

  it("stores no reason when none is given, and rejects a started freeze and a non-admin actor", async () => {
    const { admin, member, membershipId } = await manualMembership();
    const first = await request(member, membershipId, "2026-12-10", "2026-12-16");

    await expectMembershipError(rejectFreeze({ actorId: member.id, freezeId: first.freezeId, ipHash: "ip" }), "ACTOR_NOT_ADMIN");
    await rejectFreeze({ actorId: admin.id, freezeId: first.freezeId, reason: "  ", ipHash: "ip" });
    expect((await getFreeze(first.freezeId)).reason).toBeNull();

    const second = await request(member, membershipId, "2026-12-20", "2026-12-21");
    vi.setSystemTime(new Date("2026-12-19T22:00:00.000Z"));
    await expectMembershipError(rejectFreeze({ actorId: admin.id, freezeId: second.freezeId, ipHash: "ip" }), "FREEZE_STARTED");
  });
});

describe("cancelFreeze", () => {
  it("lets the owner cancel a requested freeze", async () => {
    const { member, membershipId } = await manualMembership();
    const { freezeId } = await request(member, membershipId, "2026-12-10", "2026-12-16");

    const result = await cancelFreeze({ actorId: member.id, freezeId, ipHash: "ip" });

    expect(result).toMatchObject({ status: "CANCELLED", periodShift: null });
    expect((await getFreeze(freezeId)).status).toBe("CANCELLED");
    expect(await auditRows("membership_freeze.cancelled")).toEqual([
      expect.objectContaining({
        actorId: member.id,
        targetId: freezeId,
        details: { membershipId, via: "owner", previousStatus: "REQUESTED" },
      }),
    ]);
  });

  it("undoes the shift of an approved freeze, including a payment recorded after the approval", async () => {
    const { admin, member, membershipId } = await manualMembership(1);
    const { freezeId } = await request(member, membershipId, "2026-12-10", "2026-12-16");
    await approve(admin, freezeId);
    await extendManualMembership({ actorId: admin.id, membershipId, method: "CASH" });
    expect((await getMembership(membershipId)).currentPeriodEnd).toEqual(NINE_MONTHS_LATER_PLUS_7);

    const result = await cancelFreeze({ actorId: admin.id, freezeId, ipHash: "ip" });

    expect(result.periodShift).toEqual({ previousEnd: NINE_MONTHS_LATER_PLUS_7, newEnd: NINE_MONTHS_LATER });
    expect((await getMembership(membershipId)).currentPeriodEnd).toEqual(NINE_MONTHS_LATER);
    expect(await paymentPeriods(membershipId)).toEqual([
      { periodStart: NOW, periodEnd: THREE_MONTHS_LATER },
      { periodStart: THREE_MONTHS_LATER, periodEnd: SIX_MONTHS_LATER },
      { periodStart: SIX_MONTHS_LATER, periodEnd: NINE_MONTHS_LATER },
    ]);
    expect(await usableAt(membershipId, DEC_10)).toBe(true);
    expect(await auditRows("membership_freeze.cancelled")).toEqual([
      expect.objectContaining({
        actorId: admin.id,
        targetId: freezeId,
        details: {
          membershipId,
          via: "admin",
          previousStatus: "APPROVED",
          previousEnd: NINE_MONTHS_LATER_PLUS_7.toISOString(),
          newEnd: NINE_MONTHS_LATER.toISOString(),
        },
      }),
    ]);
  });

  it("uses the opening hours at cancel time, which may differ from the end before approval", async () => {
    const { admin, member, membershipId } = await manualMembership();
    const { freezeId } = await request(member, membershipId, "2026-12-10", "2026-12-16");
    await approve(admin, freezeId);
    expect((await getMembership(membershipId)).currentPeriodEnd).toEqual(THREE_MONTHS_LATER_PLUS_7);
    await db.openingHours.updateMany({ data: { closesAtMin: 23 * 60 } });

    const result = await cancelFreeze({ actorId: member.id, freezeId, ipHash: "ip" });

    // 23:00 on 2 March, not the 22:00 end recorded before the approval.
    const restored = new Date("2027-03-02T21:00:00.000Z");
    expect(result.periodShift).toEqual({ previousEnd: THREE_MONTHS_LATER_PLUS_7, newEnd: restored });
    expect((await getMembership(membershipId)).currentPeriodEnd).toEqual(restored);
    expect(await paymentPeriods(membershipId)).toEqual([{ periodStart: NOW, periodEnd: restored }]);
  });

  it("is only for the owner or an admin, before the freeze starts", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const owner = await createUser();
    const partner = await createUser();
    const trainer = await createUser({ role: "TRAINER" });
    const couples = await createManualMembership({
      actorId: admin.id,
      userId: owner.id,
      planId: (await createCouplesPlan({ intervalMonths: 3, maxFreezeDaysPerYear: 30 })).id,
      method: "CASH",
    });
    await createSeat(couples.membershipId, partner.id, { role: "PARTNER", joinedAt: NOW });
    const { freezeId } = await request(owner, couples.membershipId, "2026-12-10", "2026-12-16");
    await approve(admin, freezeId);
    const cancel = (actor: { id: string }) => cancelFreeze({ actorId: actor.id, freezeId, ipHash: "ip" });

    await expectMembershipError(cancel(partner), "NOT_OWNER");
    await expectMembershipError(cancel(trainer), "NOT_OWNER");
    await expectMembershipError(cancelFreeze({ actorId: admin.id, freezeId: MISSING_ID, ipHash: "ip" }), "FREEZE_NOT_FOUND");

    vi.setSystemTime(DEC_10);
    await expectMembershipError(cancel(owner), "FREEZE_STARTED");
    await expectMembershipError(cancel(admin), "FREEZE_STARTED");
    expect((await getFreeze(freezeId)).status).toBe("APPROVED");
    expect((await getMembership(couples.membershipId)).currentPeriodEnd).toEqual(THREE_MONTHS_LATER_PLUS_7);
  });
});
