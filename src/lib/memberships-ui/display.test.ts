import { describe, expect, it } from "vitest";
import type { FreezeStatus, MembershipStatus } from "@/generated/prisma/client";
import type { OpenBaseReplacement } from "@/lib/services/memberships/rules";
import { startOfZonedDay, type LocalDate } from "@/lib/time";
import type { JoinablePlan, MyMembership } from "@/lib/services/memberships/queries";
import {
  canCancelFreeze,
  changePlanOptions,
  closingText,
  correctionEffect,
  freezeDayCount,
  freezeDaysText,
  freezeLastDay,
  formatPeriodEnd,
  formatPeriodEndDay,
  pastEntry,
  paymentCoversText,
  periodText,
  paymentHistoryLines,
  recordPaymentNotice,
  refundEffectText,
} from "./display";
import { CONFLICT_REASON_MESSAGES } from "./messages";

const TZ = "Asia/Beirut";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// Wednesday 2 December 2026, 10:00 in Beirut (UTC+2).
const NOW = new Date("2026-12-02T08:00:00.000Z");
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

function freeze(first: LocalDate, last: LocalDate) {
  return {
    startsAt: startOfZonedDay(first, TZ),
    endsAt: startOfZonedDay({ year: last.year, month: last.month, day: last.day + 1 }, TZ),
  };
}

describe("periodText", () => {
  it("shows the period as local dates, with the time it ends", () => {
    const text = periodText({ currentPeriodStart: NOW, currentPeriodEnd: new Date("2027-01-02T08:00:00.000Z"), endsAtClosing: false }, TZ, NOW);
    expect(text).toBe("2 Dec 2026 – 2 Jan 2027, 10:00");
  });

  it("uses the local date and time, not the UTC ones", () => {
    const text = periodText(
      { currentPeriodStart: new Date("2026-12-01T22:30:00.000Z"), currentPeriodEnd: new Date("2027-01-01T22:30:00.000Z"), endsAtClosing: false },
      TZ,
      NOW,
    );
    expect(text).toBe("2 Dec 2026 – 2 Jan 2027, 00:30");
  });

  it("shows a pass that ends at closing as valid today on its day", () => {
    const closing = new Date("2026-12-02T20:00:00.000Z");
    expect(periodText({ currentPeriodStart: NOW, currentPeriodEnd: closing, endsAtClosing: true }, TZ, NOW)).toBe(
      "Valid today until closing (22:00)",
    );
  });

  it("dates a closing-time pass from another day", () => {
    const closing = new Date("2026-12-02T20:00:00.000Z");
    expect(periodText({ currentPeriodStart: NOW, currentPeriodEnd: closing, endsAtClosing: true }, TZ, at(DAY))).toBe(
      "2 Dec 2026, until closing (22:00)",
    );
  });

  it("shows a midnight end as the end of the last day, not the next day", () => {
    const text = periodText(
      { currentPeriodStart: new Date("2026-11-26T12:37:00.000Z"), currentPeriodEnd: new Date("2026-12-26T22:00:00.000Z"), endsAtClosing: false },
      TZ,
      NOW,
    );
    expect(text).toBe("26 Nov 2026 – 26 Dec 2026, end of day");
  });

  it("shows a DST-gap midnight end as the end of the day before the gap", () => {
    const text = periodText(
      { currentPeriodStart: new Date("2027-02-27T12:00:00.000Z"), currentPeriodEnd: new Date("2027-03-27T22:00:00.000Z"), endsAtClosing: false },
      TZ,
      NOW,
    );
    expect(text).toBe("27 Feb 2027 – 27 Mar 2027, end of day");
  });

  it("shows a closing-time pass with a midnight end on its last day", () => {
    const midnight = new Date("2026-12-02T22:00:00.000Z");
    expect(periodText({ currentPeriodStart: NOW, currentPeriodEnd: midnight, endsAtClosing: true }, TZ, NOW)).toBe(
      "Valid today until the end of the day",
    );
    expect(periodText({ currentPeriodStart: NOW, currentPeriodEnd: midnight, endsAtClosing: true }, TZ, at(-DAY))).toBe(
      "2 Dec 2026, until the end of the day",
    );
  });

  it("shows a 7-day plan's end with its time", () => {
    const text = periodText(
      { currentPeriodStart: new Date("2026-11-26T19:15:00.000Z"), currentPeriodEnd: new Date("2026-12-03T19:15:00.000Z"), endsAtClosing: false },
      TZ,
      NOW,
    );
    expect(text).toBe("26 Nov 2026 – 3 Dec 2026, 21:15");
  });

  it("shows a monthly plan's end with its time", () => {
    const text = periodText(
      { currentPeriodStart: new Date("2026-11-26T12:37:00.000Z"), currentPeriodEnd: new Date("2026-12-26T12:37:00.000Z"), endsAtClosing: false },
      TZ,
      NOW,
    );
    expect(text).toBe("26 Nov 2026 – 26 Dec 2026, 14:37");
  });
});

describe("closingText", () => {
  it("shows the closing time", () => {
    expect(closingText(new Date("2026-12-02T19:00:00.000Z"), TZ)).toBe("closing (21:00)");
  });

  it("shows the end of the day for an end at midnight (closing at 1440)", () => {
    expect(closingText(new Date("2026-12-02T22:00:00.000Z"), TZ)).toBe("the end of the day");
  });

  it("shows the end of the day for a DST-gap midnight", () => {
    expect(closingText(new Date("2027-03-27T22:00:00.000Z"), TZ)).toBe("the end of the day");
  });
});

describe("formatPeriodEnd and formatPeriodEndDay", () => {
  it("shows a closing-time end with its time on its own day", () => {
    const end = new Date("2026-12-26T21:00:00.000Z");
    expect(formatPeriodEnd(end, TZ)).toBe("26 Dec 2026, 23:00");
    expect(formatPeriodEndDay(end, TZ)).toBe("26 Dec 2026");
  });

  it("shows a midnight end as the end of the day before it", () => {
    const end = new Date("2026-12-26T22:00:00.000Z");
    expect(formatPeriodEnd(end, TZ)).toBe("26 Dec 2026, end of day");
    expect(formatPeriodEndDay(end, TZ)).toBe("26 Dec 2026");
  });

  it("shows an end at 23:59 as a time, not the end of day", () => {
    const end = new Date("2026-12-26T21:59:00.000Z");
    expect(formatPeriodEnd(end, TZ)).toBe("26 Dec 2026, 23:59");
  });

  it("shows a DST-gap midnight end (01:00 on 28 Mar 2027) as the end of 27 Mar", () => {
    const end = new Date("2027-03-27T22:00:00.000Z");
    expect(formatPeriodEnd(end, TZ)).toBe("27 Mar 2027, end of day");
    expect(formatPeriodEndDay(end, TZ)).toBe("27 Mar 2027");
  });

  it("crosses a month and year end", () => {
    const end = new Date("2026-12-31T22:00:00.000Z");
    expect(formatPeriodEndDay(end, TZ)).toBe("31 Dec 2026");
  });
});

describe("freeze days", () => {
  it("counts whole days and shows the first and last day", () => {
    const f = freeze({ year: 2026, month: 12, day: 4 }, { year: 2026, month: 12, day: 10 });
    expect(freezeDayCount(f, TZ)).toBe(7);
    expect(freezeDaysText(f, TZ)).toBe("4 Dec 2026 – 10 Dec 2026 (7 days)");
  });

  it("shows a one-day freeze as a single date", () => {
    const f = freeze({ year: 2026, month: 12, day: 4 }, { year: 2026, month: 12, day: 4 });
    expect(freezeDaysText(f, TZ)).toBe("4 Dec 2026 (1 day)");
  });

  it("crosses a month and year end", () => {
    const f = freeze({ year: 2026, month: 12, day: 30 }, { year: 2027, month: 1, day: 2 });
    expect(freezeDaysText(f, TZ)).toBe("30 Dec 2026 – 2 Jan 2027 (4 days)");
  });

  describe("across DST (Beirut: midnight is skipped on 28 Mar 2027 and repeated hours end 24 Oct 2026)", () => {
    it("counts a freeze over the spring gap", () => {
      const f = freeze({ year: 2027, month: 3, day: 27 }, { year: 2027, month: 3, day: 29 });
      expect(f.endsAt.getTime() - f.startsAt.getTime()).toBe(3 * DAY - HOUR);
      expect(freezeDaysText(f, TZ)).toBe("27 Mar 2027 – 29 Mar 2027 (3 days)");
    });

    it("finds the last day when that day starts after the gap", () => {
      const f = freeze({ year: 2027, month: 3, day: 26 }, { year: 2027, month: 3, day: 28 });
      expect(freezeLastDay(f, TZ).toISOString()).toBe("2027-03-27T22:00:00.000Z");
      expect(freezeDaysText(f, TZ)).toBe("26 Mar 2027 – 28 Mar 2027 (3 days)");
    });

    it("counts a freeze that starts on the gap day", () => {
      const f = freeze({ year: 2027, month: 3, day: 28 }, { year: 2027, month: 3, day: 28 });
      expect(freezeDaysText(f, TZ)).toBe("28 Mar 2027 (1 day)");
    });

    it("counts a freeze over the autumn overlap", () => {
      const f = freeze({ year: 2026, month: 10, day: 24 }, { year: 2026, month: 10, day: 26 });
      expect(f.endsAt.getTime() - f.startsAt.getTime()).toBe(3 * DAY + HOUR);
      expect(freezeDaysText(f, TZ)).toBe("24 Oct 2026 – 26 Oct 2026 (3 days)");
    });

    it("counts the longest freeze over a DST change", () => {
      const f = freeze({ year: 2027, month: 3, day: 15 }, { year: 2027, month: 4, day: 13 });
      expect(freezeDayCount(f, TZ)).toBe(30);
    });
  });
});

describe("canCancelFreeze", () => {
  const future = { startsAt: at(2 * DAY), endsAt: at(5 * DAY) };
  const started = { startsAt: at(-DAY), endsAt: at(2 * DAY) };

  it.each<[FreezeStatus, boolean]>([
    ["REQUESTED", true],
    ["APPROVED", true],
    ["REJECTED", false],
    ["CANCELLED", false],
    ["COMPLETED", false],
  ])("a future %s freeze: %s", (status, expected) => {
    expect(canCancelFreeze({ status, ...future }, NOW)).toBe(expected);
  });

  it("not once the freeze has started (approved) or lapsed (requested)", () => {
    expect(canCancelFreeze({ status: "APPROVED", ...started }, NOW)).toBe(false);
    expect(canCancelFreeze({ status: "REQUESTED", ...started }, NOW)).toBe(false);
  });

  it("not at the start instant", () => {
    expect(canCancelFreeze({ status: "APPROVED", startsAt: NOW, endsAt: at(DAY) }, NOW)).toBe(false);
  });
});

describe("changePlanOptions", () => {
  const plan = (overrides: Partial<JoinablePlan>): JoinablePlan => ({
    id: "plan",
    name: "Plan",
    type: "BASE",
    billing: "RECURRING",
    openAccess: true,
    classAccess: "NONE",
    credits: null,
    intervalMonths: 1,
    durationDays: null,
    durationMode: null,
    maxMembers: 1,
    trialKind: null,
    priceCents: 3000,
    currency: "USD",
    description: null,
    ...overrides,
  });
  const oneTime = { billing: "ONE_TIME", intervalMonths: null, durationDays: 1, durationMode: "CALENDAR_DAYS" } as const;

  const basic = plan({ id: "basic", name: "Basic" });
  const premium = plan({ id: "premium", name: "Premium", priceCents: 4500 });
  const couples = plan({ id: "couples", name: "Couples Basic", maxMembers: 2 });
  const dayPass = plan({ id: "day-pass", name: "Day Pass", ...oneTime });
  const gymTrial = plan({ id: "gym-trial", name: "Gym Trial", trialKind: "GYM", ...oneTime });
  const classPack = plan({ id: "pack", name: "Class Pack", type: "ADDON", billing: "ONE_TIME", intervalMonths: null });
  const all = [basic, premium, couples, dayPass, gymTrial, classPack];

  const holding = (
    current: JoinablePlan,
    role: "OWNER" | "PARTNER" = "OWNER",
    source: MyMembership["source"] = "MANUAL",
  ): Pick<MyMembership, "plan" | "seat" | "source">[] => [{ plan: current, seat: { role, joinedAt: NOW, endedAt: null }, source }];
  const ids = (plans: readonly JoinablePlan[]) => plans.map((p) => p.id);

  it("lists the other recurring base plans for an owner, never their own plan", () => {
    expect(ids(changePlanOptions(all, holding(basic)))).toEqual(["premium", "couples"]);
  });

  it("leaves out the Day Pass, trials and add-ons", () => {
    const options = ids(changePlanOptions(all, holding(premium)));
    expect(options).not.toContain("day-pass");
    expect(options).not.toContain("gym-trial");
    expect(options).not.toContain("pack");
  });

  it("returns nothing for someone who only holds a partner seat", () => {
    expect(changePlanOptions(all, holding(couples, "PARTNER"))).toEqual([]);
  });

  it("returns nothing for an owner whose base is a Day Pass or Gym Trial", () => {
    expect(changePlanOptions(all, holding(dayPass))).toEqual([]);
    expect(changePlanOptions(all, holding(gymTrial))).toEqual([]);
  });

  it("returns nothing for an online subscription, which the front desk can't switch", () => {
    expect(changePlanOptions(all, holding(basic, "OWNER", "STRIPE"))).toEqual([]);
  });

  it("returns nothing for an owner who only holds an add-on", () => {
    expect(changePlanOptions(all, holding(classPack))).toEqual([]);
  });

  it("returns nothing without a current membership", () => {
    expect(changePlanOptions(all, [])).toEqual([]);
  });

  it("returns nothing when no other plan is on offer", () => {
    expect(changePlanOptions([basic], holding(basic))).toEqual([]);
  });
});

describe("paymentCoversText", () => {
  // 26 Nov 2026, 14:37 in Beirut; the first period ends at closing (21:00) on 26 Dec.
  const membershipStart = new Date("2026-11-26T12:37:00.000Z");
  const firstEnd = new Date("2026-12-26T19:00:00.000Z");
  const extensionEnd = new Date("2027-01-26T19:00:00.000Z");

  it("starts the first payment on the membership's start day", () => {
    expect(paymentCoversText({ periodStart: membershipStart, periodEnd: firstEnd }, membershipStart, TZ)).toBe("26 Nov 2026 – 26 Dec 2026");
  });

  it("starts an extension on the day after the previous period's last day, so no day shows twice", () => {
    expect(paymentCoversText({ periodStart: firstEnd, periodEnd: extensionEnd }, membershipStart, TZ)).toBe("27 Dec 2026 – 26 Jan 2027");
  });

  it("starts an extension after a midnight end on that end's day", () => {
    const midnightEnd = startOfZonedDay({ year: 2026, month: 12, day: 27 }, TZ);
    expect(paymentCoversText({ periodStart: midnightEnd, periodEnd: extensionEnd }, membershipStart, TZ)).toBe("27 Dec 2026 – 26 Jan 2027");
  });

  it("uses the start's day without a membership", () => {
    expect(paymentCoversText({ periodStart: firstEnd, periodEnd: extensionEnd }, null, TZ)).toBe("26 Dec 2026 – 26 Jan 2027");
  });
});

describe("correctionEffect and refundEffectText", () => {
  const running = (status: MembershipStatus = "ACTIVE") => ({ status, currentPeriodStart: at(-40 * DAY) });
  const payment = (periodStart: Date | null) => ({ periodStart, amountCents: 3000 });

  it("cancels when the payment activated the membership", () => {
    expect(correctionEffect(payment(at(-40 * DAY)), running(), TZ, NOW)).toBe("This cancels the membership.");
    expect(correctionEffect(payment(at(-41 * DAY)), running(), TZ, NOW)).toBe("This cancels the membership.");
  });

  it("moves the end back to the payment's period start", () => {
    expect(correctionEffect(payment(new Date("2026-12-20T08:00:00.000Z")), running(), TZ, NOW)).toBe(
      "The membership's end moves back to 20 Dec 2026.",
    );
  });

  it("names the last day of a midnight period start, not the next day", () => {
    expect(correctionEffect(payment(new Date("2026-12-20T22:00:00.000Z")), running(), TZ, NOW)).toBe(
      "The membership's end moves back to 20 Dec 2026.",
    );
  });

  it("treats a frozen membership as running", () => {
    expect(correctionEffect(payment(at(10 * DAY)), running("FROZEN"), TZ, NOW)).toContain("end moves back to 12 Dec 2026");
  });

  it("ends the membership when the new end has passed", () => {
    expect(correctionEffect(payment(at(-10 * DAY)), running(), TZ, NOW)).toBe(
      "The membership's end moves back to 22 Nov 2026, which has passed, so it ends now.",
    );
  });

  it.each<MembershipStatus>(["CANCELLED", "EXPIRED"])("leaves a %s membership as it is", (status) => {
    expect(correctionEffect(payment(at(-40 * DAY)), running(status), TZ, NOW)).toBe("The membership has ended, so it stays as it is.");
  });

  const refundable = (periodStart: Date | null, canRefundFull = true) => ({ ...payment(periodStart), canRefundFull });
  const PARTIAL = "A partial refund changes only the amounts; the membership stays as it is.";

  it("a full refund says what a void says", () => {
    const p = refundable(new Date("2026-12-20T08:00:00.000Z"));
    const text = refundEffectText(3000, p, running(), TZ, NOW);
    expect(text).toContain(correctionEffect(p, running(), TZ, NOW));
    expect(refundEffectText(3000, refundable(at(-40 * DAY)), running(), TZ, NOW)).toContain("This cancels the membership.");
  });

  it("a full refund on an ended membership leaves it as it is", () => {
    const text = refundEffectText(3000, refundable(at(-40 * DAY)), running("EXPIRED"), TZ, NOW);
    expect(text).toContain("The membership has ended, so it stays as it is.");
  });

  it("a partial or unparsed amount changes only the amounts", () => {
    const p = refundable(at(-40 * DAY));
    for (const amount of [1, 2999, null]) {
      expect(refundEffectText(amount, p, running(), TZ, NOW)).toBe(PARTIAL);
    }
  });

  it("never describes a full refund for a payment that can't be refunded in full", () => {
    const text = refundEffectText(3000, refundable(new Date("2026-12-20T08:00:00.000Z"), false), running(), TZ, NOW);
    expect(text).toBe(PARTIAL);
  });
});

describe("paymentHistoryLines", () => {
  const recorded = {
    recordedByName: "Front Desk",
    reference: null,
    note: null,
    voidedAt: null,
    voidedByName: null,
    voidReason: null,
    refundedAt: null,
    refundedByName: null,
    refundReason: null,
    amountRefundedCents: 0,
    currency: "usd",
  };

  it("names who recorded the payment, with its reference and note", () => {
    expect(paymentHistoryLines({ ...recorded, reference: "TX-42", note: "Paid at the desk" }, TZ)).toEqual([
      "Recorded by Front Desk",
      "Reference: TX-42",
      "Note: Paid at the desk",
    ]);
  });

  it("shows who voided the payment, when, and why", () => {
    const voided = { ...recorded, voidedAt: NOW, voidedByName: "MoeTahech", voidReason: "Recorded By Mistake" };
    expect(paymentHistoryLines(voided, TZ)).toEqual(["Recorded by Front Desk", "Voided 2 Dec 2026 by MoeTahech: Recorded By Mistake"]);
  });

  it("shows the refunded amount, who refunded it, when, and why", () => {
    const refunded = { ...recorded, refundedAt: NOW, refundedByName: "MoeTahech", refundReason: "Goodwill", amountRefundedCents: 1250 };
    expect(paymentHistoryLines(refunded, TZ)).toEqual([
      "Recorded by Front Desk",
      "Refunded US$12.50 on 2 Dec 2026 by MoeTahech: Goodwill",
    ]);
  });

  it("names the system when no person acted", () => {
    const voided = { ...recorded, recordedByName: null, voidedAt: NOW, voidReason: null };
    expect(paymentHistoryLines(voided, TZ)).toEqual(["Recorded by the system", "Voided 2 Dec 2026 by the system"]);
  });
});

describe("recordPaymentNotice", () => {
  const openBase = { planName: "Basic", remainingDays: 12, hasPartner: false };
  const plan = (replacement: OpenBaseReplacement, closedForToday = false) => ({ name: "Premium", replacement, closedForToday });

  it("says nothing when no open base is affected", () => {
    expect(recordPaymentNotice(plan({ action: "none" }), null)).toBeNull();
  });

  it("supersede: the trial or Day Pass ends now", () => {
    const notice = recordPaymentNotice(plan({ action: "supersede" }), { ...openBase, planName: "Gym Trial" });
    expect(notice).toMatchObject({ tone: "info", text: "Their Gym Trial ends now.", blocked: false, needsConfirm: false });
  });

  it("switch: warns with the days lost and asks for confirmation", () => {
    const notice = recordPaymentNotice(plan({ action: "switch" }), openBase);
    expect(notice).toEqual({
      tone: "warning",
      text: "Basic ends now and 12 days left will be lost; paid time isn't refunded.",
      blocked: false,
      needsConfirm: true,
      confirmTitle: "Switch Basic to Premium?",
      confirmText: "Basic ends now and 12 days left will be lost; paid time isn't refunded.",
    });
  });

  it("switch: mentions the partner who will be removed", () => {
    const notice = recordPaymentNotice(plan({ action: "switch" }), { ...openBase, hasPartner: true });
    expect(notice?.confirmText).toContain("The partner will be removed.");
  });

  it("same plan: points to Extend and blocks submit", () => {
    const notice = recordPaymentNotice(plan({ action: "same_plan" }), { ...openBase, planName: "Premium" });
    expect(notice).toMatchObject({ tone: "info", blocked: true, needsConfirm: false });
    expect(notice?.text).toMatch(/extend/i);
  });

  it.each(Object.keys(CONFLICT_REASON_MESSAGES) as (keyof typeof CONFLICT_REASON_MESSAGES)[])(
    "conflict %s: explains and blocks submit",
    (reason) => {
      const notice = recordPaymentNotice(plan({ action: "conflict", reason }), openBase);
      expect(notice).toMatchObject({ tone: "error", text: CONFLICT_REASON_MESSAGES[reason], blocked: true, needsConfirm: false });
    },
  );

  it("closed for today blocks submit, whatever the replacement", () => {
    for (const replacement of [{ action: "none" }, { action: "supersede" }] as const) {
      const notice = recordPaymentNotice({ name: "Day Pass", replacement, closedForToday: true }, null);
      expect(notice).toMatchObject({ tone: "warning", blocked: true, needsConfirm: false });
      expect(notice?.text).toContain("Day Pass");
    }
  });
});

describe("pastEntry", () => {
  const endedAt = at(-3 * DAY);
  const seatEndedAt = at(-1 * DAY);

  it.each(["CANCELLED", "EXPIRED"] as const)("an %s membership shows its status and end date", (status) => {
    expect(pastEntry({ status, endedAt, seat: { endedAt: seatEndedAt } })).toEqual({ status, endedAt });
  });

  it.each(["ACTIVE", "FROZEN", "PAST_DUE"] as const)("a %s membership the person left shows Left and their seat's end", (status) => {
    expect(pastEntry({ status, endedAt: null, seat: { endedAt: seatEndedAt } })).toEqual({ status: "LEFT", endedAt: seatEndedAt });
  });
});
