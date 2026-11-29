import { describe, expect, it } from "vitest";
import type { FreezeStatus, MembershipStatus } from "@/generated/prisma/client";
import { addDaysToDate, startOfZonedDay } from "@/lib/time";
import {
  PARTNER_CHANGE_COOLDOWN_DAYS,
  PAST_DUE_GRACE_MS,
  canBookAt,
  closingTimeOn,
  computePeriod,
  effectiveStatus,
  extendPeriod,
  freezeCapWindowStart,
  freezeDaysInWindow,
  freezeDaysLeft,
  freezeDisplayStatus,
  freezeLocalDays,
  isAutoRenewing,
  isEnded,
  isOverdue,
  isUsableAt,
  openBaseReplacement,
  overdueEndStatus,
  partnerAvailableFrom,
  periodEndOn,
  periodLastDay,
  remainingUsableDays,
  remainingUsableMs,
  shiftPeriodEnd,
  type FreezeWindow,
  type GymClock,
  type MembershipState,
  type OpenBase,
  type PeriodPlan,
} from "./rules";

const BEIRUT = "Asia/Beirut";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// Asia/Beirut is UTC+2 in winter and UTC+3 in summer. In 2027 its clocks jump from
// 00:00 to 01:00 on Sunday 28 March and fall back from 24:00 to 23:00 on Saturday 30 October.

const at = (iso: string) => new Date(iso);
const shift = (instant: Date, ms: number) => new Date(instant.getTime() + ms);

const START = at("2027-01-01T08:00:00Z");
const END = at("2027-02-01T08:00:00Z");

function membership(overrides: Partial<MembershipState> = {}): MembershipState {
  return {
    status: "ACTIVE",
    source: "MANUAL",
    currentPeriodStart: START,
    currentPeriodEnd: END,
    pastDueSince: null,
    cancelAtPeriodEnd: false,
    plan: { billing: "RECURRING" },
    ...overrides,
  };
}

const stripeSubscription = (overrides: Partial<MembershipState> = {}) =>
  membership({ source: "STRIPE", ...overrides });

function freeze(startsAt: string, endsAt: string, status: FreezeStatus = "APPROVED"): FreezeWindow {
  return { status, startsAt: at(startsAt), endsAt: at(endsAt) };
}

function clock(hours: Partial<Record<1 | 2 | 3 | 4 | 5 | 6 | 7, [number, number]>>): GymClock {
  return {
    timeZone: BEIRUT,
    openingHours: Object.entries(hours).map(([weekday, [opensAtMin, closesAtMin]]) => ({
      weekday: Number(weekday),
      opensAtMin,
      closesAtMin,
    })),
  };
}

const everyDay = (opensAtMin: number, closesAtMin: number) =>
  clock({ 1: [opensAtMin, closesAtMin], 2: [opensAtMin, closesAtMin], 3: [opensAtMin, closesAtMin],
    4: [opensAtMin, closesAtMin], 5: [opensAtMin, closesAtMin], 6: [opensAtMin, closesAtMin], 7: [opensAtMin, closesAtMin] });

const SIX_TO_TEN = everyDay(6 * 60, 22 * 60);

const recurring = (intervalMonths: number): PeriodPlan => ({
  billing: "RECURRING", intervalMonths, durationDays: null, durationMode: null,
});
const rolling = (durationDays: number): PeriodPlan => ({
  billing: "ONE_TIME", intervalMonths: null, durationDays, durationMode: "ROLLING",
});
const calendarDay: PeriodPlan = { billing: "ONE_TIME", intervalMonths: null, durationDays: 1, durationMode: "CALENDAR_DAYS" };

describe("isEnded", () => {
  it.each<[MembershipStatus, boolean]>([
    ["ACTIVE", false], ["PAST_DUE", false], ["FROZEN", false], ["CANCELLED", true], ["EXPIRED", true],
  ])("%s -> %s", (status, ended) => {
    expect(isEnded({ status })).toBe(ended);
  });
});

describe("isAutoRenewing", () => {
  it("is true only for a recurring Stripe subscription not set to cancel", () => {
    expect(isAutoRenewing(stripeSubscription())).toBe(true);
    expect(isAutoRenewing(stripeSubscription({ cancelAtPeriodEnd: true }))).toBe(false);
    expect(isAutoRenewing(stripeSubscription({ plan: { billing: "ONE_TIME" } }))).toBe(false);
  });

  it("is never true for manual or trial memberships", () => {
    expect(isAutoRenewing(membership({ source: "MANUAL" }))).toBe(false);
    expect(isAutoRenewing(membership({ source: "TRIAL", plan: { billing: "ONE_TIME" } }))).toBe(false);
  });
});

describe("isUsableAt", () => {
  it("covers an ACTIVE period from its start (inclusive) to its end (exclusive)", () => {
    const m = membership();
    expect(isUsableAt(m, [], shift(START, -1))).toBe(false);
    expect(isUsableAt(m, [], START)).toBe(true);
    expect(isUsableAt(m, [], shift(END, -1))).toBe(true);
    expect(isUsableAt(m, [], END)).toBe(false);
  });

  it("covers PAST_DUE until 3 days after pastDueSince, even past the period end", () => {
    const pastDueSince = shift(END, -HOUR);
    const m = stripeSubscription({ status: "PAST_DUE", pastDueSince });
    expect(PAST_DUE_GRACE_MS).toBe(3 * DAY);
    expect(isUsableAt(m, [], shift(END, DAY))).toBe(true);
    expect(isUsableAt(m, [], shift(pastDueSince, 3 * DAY - 1))).toBe(true);
    expect(isUsableAt(m, [], shift(pastDueSince, 3 * DAY))).toBe(false);
  });

  it("denies PAST_DUE without pastDueSince", () => {
    expect(isUsableAt(stripeSubscription({ status: "PAST_DUE" }), [], START)).toBe(false);
  });

  it.each<MembershipStatus>(["FROZEN", "CANCELLED", "EXPIRED"])("never grants access when %s", (status) => {
    const m = membership({ status, pastDueSince: START });
    expect(isUsableAt(m, [], shift(START, DAY))).toBe(false);
  });

  it("denies access inside an approved freeze window", () => {
    const freezes = [freeze("2027-01-10T22:00:00Z", "2027-01-15T22:00:00Z")];
    const m = membership();
    expect(isUsableAt(m, freezes, at("2027-01-10T21:59:59.999Z"))).toBe(true);
    expect(isUsableAt(m, freezes, at("2027-01-10T22:00:00Z"))).toBe(false);
    expect(isUsableAt(m, freezes, at("2027-01-15T21:59:59.999Z"))).toBe(false);
    expect(isUsableAt(m, freezes, at("2027-01-15T22:00:00Z"))).toBe(true);
  });

  it("treats a COMPLETED freeze like an approved one", () => {
    const freezes = [freeze("2027-01-10T22:00:00Z", "2027-01-15T22:00:00Z", "COMPLETED")];
    expect(isUsableAt(membership(), freezes, at("2027-01-12T12:00:00Z"))).toBe(false);
  });

  it.each<FreezeStatus>(["REQUESTED", "REJECTED", "CANCELLED"])("ignores a %s freeze", (status) => {
    const freezes = [freeze("2027-01-10T22:00:00Z", "2027-01-15T22:00:00Z", status)];
    expect(isUsableAt(membership(), freezes, at("2027-01-12T12:00:00Z"))).toBe(true);
  });

  it("denies PAST_DUE access inside an approved freeze window", () => {
    const m = stripeSubscription({ status: "PAST_DUE", pastDueSince: at("2027-01-10T00:00:00Z") });
    const freezes = [freeze("2027-01-10T22:00:00Z", "2027-01-15T22:00:00Z")];
    expect(isUsableAt(m, freezes, at("2027-01-10T12:00:00Z"))).toBe(true);
    expect(isUsableAt(m, freezes, at("2027-01-11T12:00:00Z"))).toBe(false);
  });
});

describe("isOverdue", () => {
  it("is true for a non-renewing membership from its period end on", () => {
    const m = membership();
    expect(isOverdue(m, shift(END, -1))).toBe(false);
    expect(isOverdue(m, END)).toBe(true);
  });

  it("is false for an auto-renewing subscription past its period end", () => {
    expect(isOverdue(stripeSubscription(), shift(END, DAY))).toBe(false);
  });

  it("is true for a subscription set to cancel at period end", () => {
    expect(isOverdue(stripeSubscription({ cancelAtPeriodEnd: true }), END)).toBe(true);
  });

  it("is false once the membership is marked ended", () => {
    expect(isOverdue(membership({ status: "EXPIRED" }), shift(END, DAY))).toBe(false);
  });
});

describe("overdueEndStatus", () => {
  it("is CANCELLED for a subscription cancelled at period end, otherwise EXPIRED", () => {
    expect(overdueEndStatus({ cancelAtPeriodEnd: true })).toBe("CANCELLED");
    expect(overdueEndStatus({ cancelAtPeriodEnd: false })).toBe("EXPIRED");
  });
});

describe("effectiveStatus", () => {
  const freezes = [freeze("2027-01-10T22:00:00Z", "2027-01-15T22:00:00Z")];

  it("shows the stored status of an ended membership", () => {
    expect(effectiveStatus(membership({ status: "CANCELLED" }), freezes, at("2027-01-12T12:00:00Z"))).toBe("CANCELLED");
    expect(effectiveStatus(membership({ status: "EXPIRED" }), [], START)).toBe("EXPIRED");
  });

  it("shows an overdue membership as ended", () => {
    expect(effectiveStatus(membership(), [], END)).toBe("EXPIRED");
    expect(effectiveStatus(stripeSubscription({ cancelAtPeriodEnd: true }), [], END)).toBe("CANCELLED");
  });

  it("shows FROZEN only inside an approved freeze window", () => {
    expect(effectiveStatus(membership(), freezes, at("2027-01-10T21:59:59.999Z"))).toBe("ACTIVE");
    expect(effectiveStatus(membership(), freezes, at("2027-01-10T22:00:00Z"))).toBe("FROZEN");
    expect(effectiveStatus(membership(), freezes, at("2027-01-15T22:00:00Z"))).toBe("ACTIVE");
    const requested = [freeze("2027-01-10T22:00:00Z", "2027-01-15T22:00:00Z", "REQUESTED")];
    expect(effectiveStatus(membership(), requested, at("2027-01-12T12:00:00Z"))).toBe("ACTIVE");
  });

  it("keeps ACTIVE and PAST_DUE otherwise", () => {
    expect(effectiveStatus(membership(), [], START)).toBe("ACTIVE");
    expect(effectiveStatus(stripeSubscription(), [], shift(END, DAY))).toBe("ACTIVE");
    const pastDue = stripeSubscription({ status: "PAST_DUE", pastDueSince: START });
    expect(effectiveStatus(pastDue, [], shift(START, DAY))).toBe("PAST_DUE");
  });
});

describe("canBookAt", () => {
  const now = at("2027-01-20T08:00:00Z");

  it("requires a non-renewing membership to be usable now and at class start", () => {
    const m = membership();
    expect(canBookAt(m, [], now, shift(END, -1))).toBe(true);
    expect(canBookAt(m, [], now, END)).toBe(false);
    expect(canBookAt(m, [], shift(START, -DAY), shift(START, HOUR))).toBe(false);
  });

  it("applies the class-start check to credit packs", () => {
    const pack = membership({ plan: { billing: "ONE_TIME" } });
    expect(canBookAt(pack, [], now, shift(END, -HOUR))).toBe(true);
    expect(canBookAt(pack, [], now, shift(END, HOUR))).toBe(false);
  });

  it("lets an auto-renewing subscription book past its period end", () => {
    expect(canBookAt(stripeSubscription(), [], now, shift(END, 2 * DAY))).toBe(true);
  });

  it("rejects a class starting inside an approved freeze window", () => {
    const freezes = [freeze("2027-01-24T22:00:00Z", "2027-01-26T22:00:00Z")];
    const classStart = at("2027-01-25T16:00:00Z");
    expect(canBookAt(membership(), freezes, now, classStart)).toBe(false);
    expect(canBookAt(stripeSubscription(), freezes, now, classStart)).toBe(false);
    expect(canBookAt(membership(), freezes, now, at("2027-01-27T16:00:00Z"))).toBe(true);
  });

  it("rejects booking while frozen now", () => {
    const freezes = [freeze("2027-01-19T22:00:00Z", "2027-01-21T22:00:00Z")];
    expect(canBookAt(membership(), freezes, now, at("2027-01-23T16:00:00Z"))).toBe(false);
    expect(canBookAt(stripeSubscription(), freezes, now, at("2027-01-23T16:00:00Z"))).toBe(false);
  });

  it("rejects ended memberships", () => {
    expect(canBookAt(membership({ status: "CANCELLED" }), [], now, shift(now, HOUR))).toBe(false);
  });
});

describe("remainingUsableMs", () => {
  const now = at("2027-01-20T08:00:00Z");

  it("is the time to the period end without freezes", () => {
    expect(remainingUsableMs(membership(), [], now)).toBe(12 * DAY);
  });

  it("excludes a future approved freeze", () => {
    const freezes = [freeze("2027-01-24T08:00:00Z", "2027-01-29T08:00:00Z")];
    expect(remainingUsableMs(membership(), freezes, now)).toBe(7 * DAY);
  });

  it("excludes only the part of a running freeze not yet elapsed", () => {
    const freezes = [freeze("2027-01-18T08:00:00Z", "2027-01-23T08:00:00Z")];
    expect(remainingUsableMs(membership(), freezes, now)).toBe(9 * DAY);
  });

  it("clips a freeze to the period and ignores past or unapproved ones", () => {
    const freezes = [
      freeze("2027-01-30T08:00:00Z", "2027-02-05T08:00:00Z"),
      freeze("2027-01-05T08:00:00Z", "2027-01-10T08:00:00Z"),
      freeze("2027-01-21T08:00:00Z", "2027-01-23T08:00:00Z", "REQUESTED"),
    ];
    expect(remainingUsableMs(membership(), freezes, now)).toBe(10 * DAY);
  });

  it("counts overlapping freeze windows once", () => {
    const freezes = [
      freeze("2027-01-22T08:00:00Z", "2027-01-25T08:00:00Z"),
      freeze("2027-01-24T08:00:00Z", "2027-01-26T08:00:00Z", "COMPLETED"),
    ];
    expect(remainingUsableMs(membership(), freezes, now)).toBe(8 * DAY);
  });

  it("counts from the period start when it hasn't begun", () => {
    expect(remainingUsableMs(membership(), [], shift(START, -5 * DAY))).toBe(END.getTime() - START.getTime());
  });

  it("is the remaining grace for PAST_DUE", () => {
    const m = stripeSubscription({ status: "PAST_DUE", pastDueSince: now });
    expect(remainingUsableMs(m, [], shift(now, DAY))).toBe(2 * DAY);
  });

  it("is zero once the membership is overdue or ended", () => {
    expect(remainingUsableMs(membership(), [], END)).toBe(0);
    expect(remainingUsableMs(membership({ status: "CANCELLED" }), [], now)).toBe(0);
    expect(remainingUsableMs(membership({ status: "FROZEN" }), [], now)).toBe(0);
  });
});

describe("remainingUsableDays", () => {
  const now = at("2027-01-20T08:00:00Z");

  it("rounds partial days up and excludes approved freezes", () => {
    expect(remainingUsableDays(membership(), [], now, BEIRUT)).toBe(12);
    expect(remainingUsableDays(membership(), [], shift(now, HOUR), BEIRUT)).toBe(12);
    expect(remainingUsableDays(membership(), [freeze("2027-01-24T08:00:00Z", "2027-01-29T08:00:00Z")], now, BEIRUT)).toBe(7);
  });

  it("counts local days when the clocks fall back: 10 days and an extra hour are 10 days", () => {
    // 25 Oct 10:00 (UTC+3) to 4 Nov 10:00 (UTC+2); the period end is 10 days and 1 hour away.
    const autumnNow = at("2027-10-25T07:00:00Z");
    const m = membership({ currentPeriodStart: at("2027-10-04T07:00:00Z"), currentPeriodEnd: at("2027-11-04T08:00:00Z") });
    expect(remainingUsableDays(m, [], autumnNow, BEIRUT)).toBe(10);
    expect(remainingUsableDays(m, [freeze("2027-11-01T08:00:00Z", "2027-11-03T08:00:00Z")], autumnNow, BEIRUT)).toBe(8);
  });

  it("counts local days when the clocks jump forward: 10 days less an hour are 10 days", () => {
    // 25 Mar 10:00 (UTC+2) to 4 Apr 10:00 (UTC+3).
    const m = membership({ currentPeriodStart: at("2027-03-04T08:00:00Z"), currentPeriodEnd: at("2027-04-04T07:00:00Z") });
    expect(remainingUsableDays(m, [], at("2027-03-25T08:00:00Z"), BEIRUT)).toBe(10);
  });

  it("is zero once the period is over", () => {
    expect(remainingUsableDays(membership(), [], END, BEIRUT)).toBe(0);
  });
});

describe("freezeDisplayStatus", () => {
  const f = (status: FreezeStatus) => freeze("2027-01-10T22:00:00Z", "2027-01-17T22:00:00Z", status);
  const before = at("2027-01-10T21:59:59Z");
  const started = at("2027-01-10T22:00:00Z");
  const over = at("2027-01-17T22:00:00Z");

  it("shows a request whose start has passed as lapsed (CANCELLED)", () => {
    expect(freezeDisplayStatus(f("REQUESTED"), before)).toBe("REQUESTED");
    expect(freezeDisplayStatus(f("REQUESTED"), started)).toBe("CANCELLED");
  });

  it("shows an approved freeze as COMPLETED once it is over", () => {
    expect(freezeDisplayStatus(f("APPROVED"), started)).toBe("APPROVED");
    expect(freezeDisplayStatus(f("APPROVED"), shift(over, -1))).toBe("APPROVED");
    expect(freezeDisplayStatus(f("APPROVED"), over)).toBe("COMPLETED");
  });

  it.each<FreezeStatus>(["REJECTED", "CANCELLED", "COMPLETED"])("keeps a settled %s freeze", (status) => {
    expect(freezeDisplayStatus(f(status), over)).toBe(status);
  });
});

describe("openBaseReplacement", () => {
  const basic = { id: "basic", type: "BASE", billing: "RECURRING" } as const;
  const premium = { id: "premium", type: "BASE", billing: "RECURRING" } as const;
  const dayPass = { id: "day-pass", type: "BASE", billing: "ONE_TIME" } as const;
  const classPack = { id: "class-pack", type: "ADDON", billing: "ONE_TIME" } as const;

  const recurringPlan = { billing: "RECURRING", durationMode: null } as const;
  const dayPassPlan = { billing: "ONE_TIME", durationMode: "CALENDAR_DAYS" } as const;
  const rollingPlan = { billing: "ONE_TIME", durationMode: "ROLLING" } as const;

  const open = (overrides: Partial<OpenBase> = {}): OpenBase => ({
    seatRole: "OWNER",
    source: "MANUAL",
    planId: basic.id,
    plan: recurringPlan,
    ...overrides,
  });

  it("does nothing for an add-on or without an open base", () => {
    expect(openBaseReplacement(open(), classPack)).toEqual({ action: "none" });
    expect(openBaseReplacement(null, basic)).toEqual({ action: "none" });
  });

  it("supersedes a trial or Day Pass with a recurring plan only", () => {
    const trial = open({ source: "TRIAL", planId: "gym-trial", plan: dayPassPlan });
    const pass = open({ planId: dayPass.id, plan: dayPassPlan });
    expect(openBaseReplacement(trial, basic)).toEqual({ action: "supersede" });
    expect(openBaseReplacement(pass, basic)).toEqual({ action: "supersede" });
    expect(openBaseReplacement(trial, dayPass)).toEqual({ action: "conflict", reason: "DAY_PASS_OR_TRIAL" });
    expect(openBaseReplacement(pass, dayPass)).toEqual({ action: "conflict", reason: "DAY_PASS_OR_TRIAL" });
  });

  it("switches a manual recurring base to another recurring plan, not to the same or a one-time plan", () => {
    expect(openBaseReplacement(open(), premium)).toEqual({ action: "switch" });
    expect(openBaseReplacement(open(), basic)).toEqual({ action: "same_plan" });
    expect(openBaseReplacement(open(), dayPass)).toEqual({ action: "conflict", reason: "SWITCH_TARGET_NOT_RECURRING" });
  });

  it("rejects a partner seat, a Stripe base, and another one-time base", () => {
    expect(openBaseReplacement(open({ seatRole: "PARTNER" }), premium)).toEqual({ action: "conflict", reason: "PARTNER_SEAT" });
    expect(openBaseReplacement(open({ seatRole: "PARTNER", source: "TRIAL", plan: dayPassPlan }), premium)).toEqual({
      action: "conflict",
      reason: "PARTNER_SEAT",
    });
    expect(openBaseReplacement(open({ source: "STRIPE" }), premium)).toEqual({ action: "conflict", reason: "STRIPE_BASE" });
    expect(openBaseReplacement(open({ planId: "pass-7", plan: rollingPlan }), premium)).toEqual({
      action: "conflict",
      reason: "ONE_TIME_BASE",
    });
  });
});

describe("closingTimeOn", () => {
  it("returns the closing instant for the local weekday", () => {
    const mondaysOnly = clock({ 1: [6 * 60, 22 * 60] });
    expect(closingTimeOn({ year: 2027, month: 1, day: 18 }, mondaysOnly)).toEqual(at("2027-01-18T20:00:00Z"));
  });

  it("returns null on a closed day", () => {
    const mondaysOnly = clock({ 1: [6 * 60, 22 * 60] });
    expect(closingTimeOn({ year: 2027, month: 1, day: 19 }, mondaysOnly)).toBeNull();
  });

  it("reads closes_at_min = 1440 as the next local midnight", () => {
    expect(closingTimeOn({ year: 2027, month: 1, day: 18 }, everyDay(360, 1440))).toEqual(at("2027-01-18T22:00:00Z"));
  });

  it("uses the summer offset on the DST start day", () => {
    expect(closingTimeOn({ year: 2027, month: 3, day: 28 }, SIX_TO_TEN)).toEqual(at("2027-03-28T19:00:00Z"));
  });

  it("closes at the end of the day when midnight falls in the DST gap", () => {
    expect(closingTimeOn({ year: 2027, month: 3, day: 27 }, everyDay(360, 1440))).toEqual(at("2027-03-27T22:00:00Z"));
  });

  it("closes after the repeated hour on the DST end day", () => {
    expect(closingTimeOn({ year: 2027, month: 10, day: 30 }, everyDay(360, 1440))).toEqual(at("2027-10-30T22:00:00Z"));
  });
});

describe("periodEndOn", () => {
  const lastDay = { year: 2027, month: 1, day: 15 };

  it("ends at the closing time of the last day", () => {
    expect(periodEndOn(lastDay, SIX_TO_TEN)).toEqual(at("2027-01-15T20:00:00Z"));
  });

  it("ends at the start of the next day when the gym is closed that day", () => {
    expect(periodEndOn(lastDay, clock({}))).toEqual(at("2027-01-15T22:00:00Z"));
  });

  it("gives the same instant for closing at 1440 as for a closed day", () => {
    expect(periodEndOn(lastDay, everyDay(360, 1440))).toEqual(periodEndOn(lastDay, clock({})));
  });

  it("ends at 01:00 on 28 March when midnight is skipped", () => {
    const dstStartEve = { year: 2027, month: 3, day: 27 };
    expect(periodEndOn(dstStartEve, everyDay(360, 1440))).toEqual(at("2027-03-27T22:00:00Z"));
    expect(periodEndOn(dstStartEve, clock({}))).toEqual(at("2027-03-27T22:00:00Z"));
  });

  it("uses the earlier instant of the repeated hour, and midnight after it, on 30 October", () => {
    const dstEnd = { year: 2027, month: 10, day: 30 };
    expect(periodEndOn(dstEnd, everyDay(360, 23 * 60))).toEqual(at("2027-10-30T20:00:00Z"));
    expect(periodEndOn(dstEnd, everyDay(360, 1440))).toEqual(at("2027-10-30T22:00:00Z"));
  });
});

describe("periodLastDay", () => {
  it("keeps a closing-time end on its day", () => {
    expect(periodLastDay(at("2026-12-26T20:00:00Z"), BEIRUT)).toEqual({ year: 2026, month: 12, day: 26 });
  });

  it("maps a midnight end back to the day before", () => {
    expect(periodLastDay(at("2026-12-26T22:00:00Z"), BEIRUT)).toEqual({ year: 2026, month: 12, day: 26 });
    expect(periodLastDay(at("2027-10-30T22:00:00Z"), BEIRUT)).toEqual({ year: 2027, month: 10, day: 30 });
  });

  it("maps an end at 01:00 after a midnight DST gap back to the day before", () => {
    expect(periodLastDay(at("2027-03-27T22:00:00Z"), BEIRUT)).toEqual({ year: 2027, month: 3, day: 27 });
  });

  it("keeps a legacy end at the start's time on its day", () => {
    expect(periodLastDay(at("2026-12-26T12:37:00Z"), BEIRUT)).toEqual({ year: 2026, month: 12, day: 26 });
  });
});

describe("computePeriod", () => {
  describe("recurring plans", () => {
    it("end at closing on the same date `intervalMonths` later", () => {
      // 26 Nov 2026 14:37 local.
      const start = at("2026-11-26T12:37:00Z");
      expect(computePeriod(recurring(1), start, SIX_TO_TEN)).toEqual({ start, end: at("2026-12-26T20:00:00Z") });
      expect(computePeriod(recurring(12), at("2027-01-15T08:00:00Z"), SIX_TO_TEN)?.end).toEqual(at("2028-01-15T20:00:00Z"));
    });

    it("count a start after closing as the start day", () => {
      // 15 Jan 23:30 local.
      expect(computePeriod(recurring(1), at("2027-01-15T21:30:00Z"), SIX_TO_TEN)?.end).toEqual(at("2027-02-15T20:00:00Z"));
    });

    it("use the local start date, not the UTC date", () => {
      // 1 Feb 00:30 local is still 31 Jan in UTC.
      expect(computePeriod(recurring(1), at("2027-01-31T22:30:00Z"), SIX_TO_TEN)?.end).toEqual(at("2027-03-01T20:00:00Z"));
    });

    it("clamp to the end of a shorter month", () => {
      expect(computePeriod(recurring(1), at("2027-01-31T08:00:00Z"), SIX_TO_TEN)?.end).toEqual(at("2027-02-28T20:00:00Z"));
      expect(computePeriod(recurring(1), at("2028-01-31T08:00:00Z"), SIX_TO_TEN)?.end).toEqual(at("2028-02-29T20:00:00Z"));
      expect(computePeriod(recurring(3), at("2027-11-30T08:00:00Z"), SIX_TO_TEN)?.end).toEqual(at("2028-02-29T20:00:00Z"));
    });

    it("end at the local closing time across DST start and end", () => {
      expect(computePeriod(recurring(1), at("2027-03-15T08:00:00Z"), SIX_TO_TEN)?.end).toEqual(at("2027-04-15T19:00:00Z"));
      expect(computePeriod(recurring(1), at("2027-10-15T07:00:00Z"), SIX_TO_TEN)?.end).toEqual(at("2027-11-15T20:00:00Z"));
    });

    it("end at the start of the next day when the last day is closed, the same as closing at 1440", () => {
      const start = at("2027-01-15T08:00:00Z");
      expect(computePeriod(recurring(1), start, clock({}))?.end).toEqual(at("2027-02-15T22:00:00Z"));
      expect(computePeriod(recurring(1), start, everyDay(360, 1440))?.end).toEqual(at("2027-02-15T22:00:00Z"));
    });

    it("end at 01:00 on 28 March when the last day's midnight is skipped", () => {
      const start = at("2027-02-27T08:00:00Z");
      expect(computePeriod(recurring(1), start, everyDay(360, 1440))?.end).toEqual(at("2027-03-27T22:00:00Z"));
      expect(computePeriod(recurring(1), start, clock({}))?.end).toEqual(at("2027-03-27T22:00:00Z"));
    });

    it("end on 30 October at the earlier repeated hour, or at midnight after it", () => {
      const start = at("2027-09-30T07:00:00Z");
      expect(computePeriod(recurring(1), start, everyDay(360, 23 * 60))?.end).toEqual(at("2027-10-30T20:00:00Z"));
      expect(computePeriod(recurring(1), start, everyDay(360, 1440))?.end).toEqual(at("2027-10-30T22:00:00Z"));
    });
  });

  describe("rolling one-time plans", () => {
    it("end at closing `durationDays` calendar days after the start day", () => {
      // Class Trial from 26 Nov 2026 21:17 local.
      const start = at("2026-11-26T19:17:00Z");
      expect(computePeriod(rolling(7), start, SIX_TO_TEN)).toEqual({ start, end: at("2026-12-03T20:00:00Z") });
      expect(computePeriod(rolling(60), at("2027-01-15T08:00:00Z"), SIX_TO_TEN)?.end).toEqual(at("2027-03-16T20:00:00Z"));
    });

    it("end at the local closing time across DST start", () => {
      expect(computePeriod(rolling(7), at("2027-03-25T16:00:00Z"), SIX_TO_TEN)?.end).toEqual(at("2027-04-01T19:00:00Z"));
    });

    it("end at the start of the next day when the last day is closed", () => {
      expect(computePeriod(rolling(7), at("2027-01-15T08:00:00Z"), clock({}))?.end).toEqual(at("2027-01-22T22:00:00Z"));
    });
  });

  describe("calendar-day plans", () => {
    it("end at the start day's closing time", () => {
      const start = at("2027-01-15T07:30:00Z");
      expect(computePeriod(calendarDay, start, SIX_TO_TEN)).toEqual({ start, end: at("2027-01-15T20:00:00Z") });
    });

    it("can start before opening", () => {
      const start = at("2027-01-15T03:00:00Z");
      expect(computePeriod(calendarDay, start, SIX_TO_TEN)?.end).toEqual(at("2027-01-15T20:00:00Z"));
    });

    it("can't start at or after closing", () => {
      expect(computePeriod(calendarDay, at("2027-01-15T19:59:59.999Z"), SIX_TO_TEN)).not.toBeNull();
      expect(computePeriod(calendarDay, at("2027-01-15T20:00:00Z"), SIX_TO_TEN)).toBeNull();
      expect(computePeriod(calendarDay, at("2027-01-15T21:30:00Z"), SIX_TO_TEN)).toBeNull();
    });

    it("can't start on a closed day", () => {
      const weekdaysOnly = clock({ 1: [360, 1320], 2: [360, 1320], 3: [360, 1320], 4: [360, 1320], 5: [360, 1320] });
      expect(computePeriod(calendarDay, at("2027-01-16T08:00:00Z"), weekdaysOnly)).toBeNull();
      expect(computePeriod(calendarDay, at("2027-01-15T08:00:00Z"), weekdaysOnly)).not.toBeNull();
    });

    it("use the local date, not the UTC date", () => {
      // 23:30 UTC on Friday is 01:30 local on Saturday.
      const saturdayOnly = clock({ 6: [0, 1440] });
      expect(computePeriod(calendarDay, at("2027-01-15T23:30:00Z"), saturdayOnly)?.end).toEqual(at("2027-01-16T22:00:00Z"));
    });

    it("end at local midnight with closes_at_min = 1440", () => {
      expect(computePeriod(calendarDay, at("2027-01-15T21:30:00Z"), everyDay(360, 1440))?.end).toEqual(
        at("2027-01-15T22:00:00Z"),
      );
    });

    it("handle the DST start day", () => {
      const start = at("2027-03-28T07:00:00Z");
      const period = computePeriod(calendarDay, start, SIX_TO_TEN);
      expect(period?.end).toEqual(at("2027-03-28T19:00:00Z"));
    });

    it("handle the DST end day, including the repeated hour", () => {
      const late = everyDay(360, 1440);
      expect(computePeriod(calendarDay, at("2027-10-30T20:30:00Z"), late)?.end).toEqual(at("2027-10-30T22:00:00Z"));
      expect(computePeriod(calendarDay, at("2027-10-30T21:30:00Z"), late)?.end).toEqual(at("2027-10-30T22:00:00Z"));
    });
  });

  it("rejects plan shapes the database doesn't allow", () => {
    const start = at("2027-01-15T08:00:00Z");
    expect(() => computePeriod({ ...recurring(1), intervalMonths: null }, start, SIX_TO_TEN)).toThrow(RangeError);
    expect(() => computePeriod({ ...rolling(7), durationMode: null }, start, SIX_TO_TEN)).toThrow(RangeError);
    expect(() => computePeriod({ ...rolling(7), durationDays: 0 }, start, SIX_TO_TEN)).toThrow(RangeError);
    expect(() => computePeriod({ ...calendarDay, durationDays: 2 }, start, SIX_TO_TEN)).toThrow(RangeError);
  });
});

describe("extendPeriod", () => {
  it("starts at the current end and ends at closing `intervalMonths` after the current last day", () => {
    const currentEnd = at("2027-02-28T20:00:00Z");
    expect(extendPeriod(recurring(1), currentEnd, SIX_TO_TEN)).toEqual({ start: currentEnd, end: at("2027-03-28T19:00:00Z") });
    expect(extendPeriod(recurring(12), at("2028-02-29T20:00:00Z"), SIX_TO_TEN).end).toEqual(at("2029-02-28T20:00:00Z"));
  });

  it("clamps the month end once: 31 Jan, then 28 Feb, then 28 Mar", () => {
    const first = computePeriod(recurring(1), at("2027-01-31T08:00:00Z"), SIX_TO_TEN)!;
    expect(first.end).toEqual(at("2027-02-28T20:00:00Z"));
    expect(extendPeriod(recurring(1), first.end, SIX_TO_TEN).end).toEqual(at("2027-03-28T19:00:00Z"));
  });

  it("keeps the last day of a midnight end instead of skipping one", () => {
    // Ends at 27 Dec 00:00 local, which covers 26 Dec.
    expect(extendPeriod(recurring(1), at("2026-12-26T22:00:00Z"), everyDay(360, 1440)).end).toEqual(at("2027-01-26T22:00:00Z"));
    expect(extendPeriod(recurring(1), at("2027-02-15T22:00:00Z"), clock({})).end).toEqual(at("2027-03-15T22:00:00Z"));
  });

  it("turns a legacy end at the start's time into an end of day", () => {
    const legacy = at("2026-12-26T12:37:00Z");
    expect(extendPeriod(recurring(1), legacy, SIX_TO_TEN)).toEqual({ start: legacy, end: at("2027-01-26T20:00:00Z") });
  });

  it("rejects a plan without an interval", () => {
    expect(() => extendPeriod({ intervalMonths: null }, at("2027-02-28T20:00:00Z"), SIX_TO_TEN)).toThrow(RangeError);
  });
});

describe("shiftPeriodEnd", () => {
  it("moves the end by whole local days across DST start, and back", () => {
    // 20 Mar 22:00 (UTC+2) + 30 days = 19 Apr 22:00 (UTC+3).
    const end = at("2027-03-20T20:00:00Z");
    const shifted = shiftPeriodEnd(end, 30, SIX_TO_TEN);
    expect(shifted).toEqual(at("2027-04-19T19:00:00Z"));
    expect(shiftPeriodEnd(shifted, -30, SIX_TO_TEN)).toEqual(end);
  });

  it("moves the end by whole local days across DST end, and back", () => {
    // 20 Oct 22:00 (UTC+3) + 30 days = 19 Nov 22:00 (UTC+2).
    const end = at("2027-10-20T19:00:00Z");
    const shifted = shiftPeriodEnd(end, 30, SIX_TO_TEN);
    expect(shifted).toEqual(at("2027-11-19T20:00:00Z"));
    expect(shiftPeriodEnd(shifted, -30, SIX_TO_TEN)).toEqual(end);
  });

  it("shifts a midnight end from its last day, into and out of the DST gap", () => {
    // 21 Mar 00:00 local covers 20 Mar; 7 days later the last day is 27 Mar, whose midnight is skipped.
    const end = at("2027-03-20T22:00:00Z");
    const shifted = shiftPeriodEnd(end, 7, everyDay(360, 1440));
    expect(shifted).toEqual(at("2027-03-27T22:00:00Z"));
    expect(shiftPeriodEnd(shifted, -7, everyDay(360, 1440))).toEqual(end);
  });

  it("uses the opening hours of the shifted last day", () => {
    const weekdaysOnly = clock({ 1: [360, 1320], 2: [360, 1320], 3: [360, 1320], 4: [360, 1320], 5: [360, 1320] });
    // Friday 15 Jan closing + 1 day = Saturday 16 Jan, closed: the start of Sunday.
    expect(shiftPeriodEnd(at("2027-01-15T20:00:00Z"), 1, weekdaysOnly)).toEqual(at("2027-01-16T22:00:00Z"));
  });
});

describe("freezeLocalDays", () => {
  it("returns the first and last local day of the freeze", () => {
    const f = { startsAt: at("2026-12-03T22:00:00Z"), endsAt: at("2026-12-10T22:00:00Z") };
    expect(freezeLocalDays(f, BEIRUT)).toEqual({
      firstDay: { year: 2026, month: 12, day: 4 },
      lastDay: { year: 2026, month: 12, day: 10 },
    });
  });

  it("handles an end at 01:00 after a midnight DST gap", () => {
    const f = { startsAt: at("2027-03-20T22:00:00Z"), endsAt: at("2027-03-27T22:00:00Z") };
    expect(freezeLocalDays(f, BEIRUT)).toEqual({
      firstDay: { year: 2027, month: 3, day: 21 },
      lastDay: { year: 2027, month: 3, day: 27 },
    });
  });
});

/** A freeze of whole local days `first` to `last` (YYYY-MM-DD) in Beirut. */
function localFreeze(first: string, last: string, status: FreezeStatus = "COMPLETED"): FreezeWindow {
  const day = (iso: string) => ({ year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)), day: Number(iso.slice(8, 10)) });
  return {
    status,
    startsAt: startOfZonedDay(day(first), BEIRUT),
    endsAt: startOfZonedDay(addDaysToDate(day(last), 1), BEIRUT),
  };
}

describe("freezeCapWindowStart", () => {
  it("starts the day after the same date 12 months earlier", () => {
    expect(freezeCapWindowStart({ year: 2027, month: 12, day: 10 })).toEqual({ year: 2026, month: 12, day: 11 });
    expect(freezeCapWindowStart({ year: 2027, month: 1, day: 1 })).toEqual({ year: 2026, month: 1, day: 2 });
    expect(freezeCapWindowStart({ year: 2027, month: 12, day: 31 })).toEqual({ year: 2027, month: 1, day: 1 });
  });

  it("clamps a leap-day last day to 28 February the year before", () => {
    expect(freezeCapWindowStart({ year: 2028, month: 2, day: 29 })).toEqual({ year: 2027, month: 3, day: 1 });
    expect(freezeCapWindowStart({ year: 2029, month: 2, day: 28 })).toEqual({ year: 2028, month: 2, day: 29 });
  });
});

describe("freezeDaysInWindow", () => {
  const lastDay = { year: 2027, month: 12, day: 10 };

  it("leaves out a freeze ending exactly 12 months before the last day, and counts one ending a day later", () => {
    expect(freezeDaysInWindow([localFreeze("2026-12-01", "2026-12-10")], lastDay, BEIRUT)).toBe(0);
    expect(freezeDaysInWindow([localFreeze("2026-12-01", "2026-12-11")], lastDay, BEIRUT)).toBe(1);
  });

  it("counts only the days inside the window, at both ends", () => {
    expect(freezeDaysInWindow([localFreeze("2026-12-05", "2026-12-14")], lastDay, BEIRUT)).toBe(4);
    expect(freezeDaysInWindow([localFreeze("2027-12-08", "2027-12-15", "APPROVED")], lastDay, BEIRUT)).toBe(3);
    expect(freezeDaysInWindow([localFreeze("2027-12-11", "2027-12-15", "APPROVED")], lastDay, BEIRUT)).toBe(0);
  });

  it("adds up approved and completed freezes, and ignores requested, rejected and cancelled ones", () => {
    const freezes = [
      localFreeze("2027-02-01", "2027-02-10", "COMPLETED"),
      localFreeze("2027-06-01", "2027-06-05", "APPROVED"),
      localFreeze("2027-07-01", "2027-07-30", "REQUESTED"),
      localFreeze("2027-08-01", "2027-08-30", "REJECTED"),
      localFreeze("2027-09-01", "2027-09-30", "CANCELLED"),
    ];
    expect(freezeDaysInWindow(freezes, lastDay, BEIRUT)).toBe(15);
  });

  it("counts local days across both DST changes", () => {
    const freezes = [localFreeze("2027-03-27", "2027-03-29"), localFreeze("2027-10-30", "2027-10-31")];
    expect(freezeDaysInWindow(freezes, lastDay, BEIRUT)).toBe(5);
  });

  it("uses the clamped window for a leap-day last day", () => {
    const leapDay = { year: 2028, month: 2, day: 29 };
    expect(freezeDaysInWindow([localFreeze("2027-02-20", "2027-02-28")], leapDay, BEIRUT)).toBe(0);
    expect(freezeDaysInWindow([localFreeze("2027-02-27", "2027-03-02")], leapDay, BEIRUT)).toBe(2);
  });
});

describe("freezeDaysLeft", () => {
  const lastDay = { year: 2027, month: 12, day: 10 };

  it("is the cap minus the counted days, never below 0", () => {
    const freezes = [localFreeze("2027-02-01", "2027-02-10")];
    expect(freezeDaysLeft({ capDays: 30, freezes, lastDay, timeZone: BEIRUT })).toBe(20);
    expect(freezeDaysLeft({ capDays: 30, freezes: [], lastDay, timeZone: BEIRUT })).toBe(30);
    expect(freezeDaysLeft({ capDays: 5, freezes, lastDay, timeZone: BEIRUT })).toBe(0);
    expect(freezeDaysLeft({ capDays: 0, freezes: [], lastDay, timeZone: BEIRUT })).toBe(0);
  });
});

describe("partnerAvailableFrom", () => {
  it("is the start of the local day 15 days after the day the seat ended", () => {
    expect(PARTNER_CHANGE_COOLDOWN_DAYS).toBe(15);
    // 23:30 on Wednesday 2 December 2026 (UTC+2) is still that day: 00:00 on 17 December.
    expect(partnerAvailableFrom(new Date("2026-12-02T21:30:00.000Z"), BEIRUT)).toEqual(new Date("2026-12-16T22:00:00.000Z"));
    // 00:00 on 3 December is the next day.
    expect(partnerAvailableFrom(new Date("2026-12-02T22:00:00.000Z"), BEIRUT)).toEqual(new Date("2026-12-17T22:00:00.000Z"));
  });

  it("is 01:00 local when midnight on that day falls in the DST gap", () => {
    expect(partnerAvailableFrom(new Date("2027-03-13T10:00:00.000Z"), BEIRUT)).toEqual(new Date("2027-03-27T22:00:00.000Z"));
  });

  it("counts local days across the autumn change", () => {
    // 20 October 2027 (UTC+3) to 00:00 on 4 November 2027 (UTC+2).
    expect(partnerAvailableFrom(new Date("2027-10-20T12:00:00.000Z"), BEIRUT)).toEqual(new Date("2027-11-03T22:00:00.000Z"));
  });
});
