import type { FreezeStatus, MembershipStatus } from "@/generated/prisma/client";
import { formatMoney } from "@/lib/money";
import type {
  JoinablePlan,
  MembershipDetailPayment,
  MyMembership,
  OpenBaseView,
  RecordablePlan,
} from "@/lib/services/memberships/queries";
import { freezeDisplayStatus, periodLastDay, type FreezeWindow } from "@/lib/services/memberships/rules";
import { addDaysToDate, addDaysZoned, formatLocal, formatLocalDate, formatLocalTime, localDateOf, zonedParts } from "@/lib/time";
import { CONFLICT_REASON_MESSAGES, switchLossText } from "./messages";

const DATE_ONLY = { dateStyle: "medium" } as const;
const DAY_MS = 86_400_000;

/** A date as "12 Nov 2026" in the gym's time zone. */
export function formatDay(instant: Date, timeZone: string): string {
  return formatLocal(instant, timeZone, DATE_ONLY);
}

/** The last day a period end covers, as "26 Dec 2026": a midnight end shows the day before. */
export function formatPeriodEndDay(end: Date, timeZone: string): string {
  return formatLocalDate(periodLastDay(end, timeZone));
}

/** An end at the start of a local day (closing at 1440, a closed day, or a DST-gap midnight) covers the whole last day. */
function isMidnightEnd(end: Date, timeZone: string): boolean {
  const lastDay = periodLastDay(end, timeZone);
  const endDay = localDateOf(end, timeZone);
  return lastDay.year !== endDay.year || lastDay.month !== endDay.month || lastDay.day !== endDay.day;
}

/** When a pass ends: "closing (21:00)", or "the end of the day" when the end falls at midnight (closing at 1440). */
export function closingText(end: Date, timeZone: string): string {
  return isMidnightEnd(end, timeZone) ? "the end of the day" : `closing (${formatLocalTime(end, timeZone)})`;
}

/** A period end as "26 Dec 2026, 23:00", or "26 Dec 2026, end of day" for a midnight end. */
export function formatPeriodEnd(end: Date, timeZone: string): string {
  const time = isMidnightEnd(end, timeZone) ? "end of day" : formatLocalTime(end, timeZone);
  return `${formatPeriodEndDay(end, timeZone)}, ${time}`;
}

export function pluralDays(days: number): string {
  return `${days} ${days === 1 ? "day" : "days"}`;
}

function isEndedStatus(status: MembershipStatus): boolean {
  return status === "CANCELLED" || status === "EXPIRED";
}

// ─── Periods and freezes ─────────────────────────────────────────────────────

type PeriodView = { currentPeriodStart: Date; currentPeriodEnd: Date; endsAtClosing: boolean };

/**
 * The period with its end ("26 Nov 2026 – 26 Dec 2026, 23:00"): memberships end at closing time
 * on their last day, or "end of day" when that end falls at midnight. A pass that ends at closing
 * time (Day Pass, Gym Trial) shows "Valid today until closing (21:00)" on its day, else its date
 * with the closing time.
 */
export function periodText(m: PeriodView, timeZone: string, now: Date): string {
  if (m.endsAtClosing) {
    const until = closingText(m.currentPeriodEnd, timeZone);
    const lastDay = periodLastDay(m.currentPeriodEnd, timeZone);
    const today = localDateOf(now, timeZone);
    if (lastDay.year === today.year && lastDay.month === today.month && lastDay.day === today.day) {
      return `Valid today until ${until}`;
    }
    return `${formatPeriodEndDay(m.currentPeriodEnd, timeZone)}, until ${until}`;
  }
  return `${formatDay(m.currentPeriodStart, timeZone)} – ${formatPeriodEnd(m.currentPeriodEnd, timeZone)}`;
}

type FreezeDates = Pick<FreezeWindow, "startsAt" | "endsAt">;

/** The freeze's last day: `endsAt` is the start of the day after it. */
export function freezeLastDay(f: FreezeDates, timeZone: string): Date {
  return addDaysZoned(f.endsAt, -1, timeZone);
}

/** Whole local days the freeze covers (a DST shift inside it changes nothing). */
export function freezeDayCount(f: FreezeDates, timeZone: string): number {
  const first = zonedParts(f.startsAt, timeZone);
  const last = zonedParts(freezeLastDay(f, timeZone), timeZone);
  return Math.round((Date.UTC(last.year, last.month - 1, last.day) - Date.UTC(first.year, first.month - 1, first.day)) / DAY_MS) + 1;
}

/** "4 Dec 2026 – 10 Dec 2026 (7 days)", or "4 Dec 2026 (1 day)". */
export function freezeDaysText(f: FreezeDates, timeZone: string): string {
  const days = freezeDayCount(f, timeZone);
  const first = formatDay(f.startsAt, timeZone);
  const range = days === 1 ? first : `${first} – ${formatDay(freezeLastDay(f, timeZone), timeZone)}`;
  return `${range} (${pluralDays(days)})`;
}

const CANCELLABLE_FREEZE_STATUSES: readonly FreezeStatus[] = ["REQUESTED", "APPROVED"];

/** The owner (or an admin) can cancel a requested or approved freeze until it starts. */
export function canCancelFreeze(f: FreezeWindow, now: Date): boolean {
  return CANCELLABLE_FREEZE_STATUSES.includes(freezeDisplayStatus(f, now)) && f.startsAt.getTime() > now.getTime();
}

// ─── Change plan ─────────────────────────────────────────────────────────────

/**
 * The plans to show a member who could change plan: the other recurring base plans, when they own
 * a current manual recurring base membership (not a Day Pass or Gym Trial, not a partner seat, not
 * an online subscription, which the front desk can't switch). Trials, the Day Pass and add-ons
 * never appear. Empty for anyone else.
 */
export function changePlanOptions(
  plans: readonly JoinablePlan[],
  current: readonly Pick<MyMembership, "plan" | "seat" | "source">[],
): JoinablePlan[] {
  const owned = current.find(
    ({ plan, seat, source }) => seat.role === "OWNER" && source === "MANUAL" && plan.type === "BASE" && plan.billing === "RECURRING",
  );
  if (!owned) return [];
  return plans.filter(
    (plan) => plan.id !== owned.plan.id && plan.type === "BASE" && plan.billing === "RECURRING" && plan.trialKind === null,
  );
}

// ─── Past memberships ────────────────────────────────────────────────────────

export type PastEntry = { status: MembershipStatus | "LEFT"; endedAt: Date | null };

/**
 * What the Past list shows for a membership: its status and end when it has ended, else the
 * person's seat on a running membership has ended (they left, or the owner removed them).
 */
export function pastEntry(m: { status: MembershipStatus; endedAt: Date | null; seat: { endedAt: Date | null } }): PastEntry {
  return isEndedStatus(m.status) ? { status: m.status, endedAt: m.endedAt } : { status: "LEFT", endedAt: m.seat.endedAt };
}

// ─── Payment periods ─────────────────────────────────────────────────────────

/**
 * The local days a payment covers, as "27 Dec 2026 – 26 Jan 2027". An extension (its period
 * starts after the membership's current period start) starts at the previous end, so it covers
 * from the day after that end's last day; the first payment covers from its start's day.
 */
export function paymentCoversText(
  payment: { periodStart: Date; periodEnd: Date },
  membershipPeriodStart: Date | null,
  timeZone: string,
): string {
  const isExtension = membershipPeriodStart !== null && payment.periodStart.getTime() > membershipPeriodStart.getTime();
  const firstDay = isExtension ? addDaysToDate(periodLastDay(payment.periodStart, timeZone), 1) : localDateOf(payment.periodStart, timeZone);
  return `${formatLocalDate(firstDay)} – ${formatPeriodEndDay(payment.periodEnd, timeZone)}`;
}

// ─── Payment corrections ─────────────────────────────────────────────────────

type CorrectedPayment = { periodStart: Date | null; amountCents: number };
type CorrectedMembership = { status: MembershipStatus; currentPeriodStart: Date };

/**
 * What voiding the payment (or refunding it in full) does to its membership, as the service
 * decides it: nothing once the membership has ended; cancellation when the payment activated it
 * (its period starts at or before the current period start); else the end moves back to the
 * payment's period start, which ends the membership when that is already past.
 */
export function correctionEffect(payment: CorrectedPayment, membership: CorrectedMembership, timeZone: string, now: Date): string {
  if (isEndedStatus(membership.status) || payment.periodStart === null) return "The membership has ended, so it stays as it is.";
  if (payment.periodStart.getTime() <= membership.currentPeriodStart.getTime()) return "This cancels the membership.";
  const date = formatPeriodEndDay(payment.periodStart, timeZone);
  return payment.periodStart.getTime() <= now.getTime()
    ? `The membership's end moves back to ${date}, which has passed, so it ends now.`
    : `The membership's end moves back to ${date}.`;
}

/**
 * The refund dialog's description for the amount typed so far: a full refund withdraws the paid
 * period like a void; a partial one (or an amount not parsed yet) changes only the amounts. A
 * payment that can't be refunded in full (`canRefundFull`) only ever gets the partial text.
 */
export function refundEffectText(
  amountCents: number | null,
  payment: CorrectedPayment & { canRefundFull: boolean },
  membership: CorrectedMembership,
  timeZone: string,
  now: Date,
): string {
  if (payment.canRefundFull && amountCents !== null && amountCents === payment.amountCents) {
    return `Refunding the full amount withdraws the paid period. ${correctionEffect(payment, membership, timeZone, now)}`;
  }
  return "A partial refund changes only the amounts; the membership stays as it is.";
}

// ─── Payment history (admin only) ────────────────────────────────────────────

type PaymentHistory = Pick<
  MembershipDetailPayment,
  | "recordedByName"
  | "reference"
  | "note"
  | "voidedAt"
  | "voidedByName"
  | "voidReason"
  | "refundedAt"
  | "refundedByName"
  | "refundReason"
  | "amountRefundedCents"
  | "currency"
>;

function actorName(name: string | null): string {
  return name ?? "the system";
}

/**
 * What happened to a payment, for the admin's membership page: who recorded it, its reference
 * and note, and who voided or refunded it, when, and why. Never shown to members.
 */
export function paymentHistoryLines(p: PaymentHistory, timeZone: string): string[] {
  const lines = [`Recorded by ${actorName(p.recordedByName)}`];
  if (p.reference) lines.push(`Reference: ${p.reference}`);
  if (p.note) lines.push(`Note: ${p.note}`);
  if (p.voidedAt) {
    const reason = p.voidReason ? `: ${p.voidReason}` : "";
    lines.push(`Voided ${formatDay(p.voidedAt, timeZone)} by ${actorName(p.voidedByName)}${reason}`);
  }
  if (p.refundedAt) {
    const reason = p.refundReason ? `: ${p.refundReason}` : "";
    const amount = formatMoney(p.amountRefundedCents, p.currency);
    lines.push(`Refunded ${amount} on ${formatDay(p.refundedAt, timeZone)} by ${actorName(p.refundedByName)}${reason}`);
  }
  return lines;
}

// ─── Record payment ──────────────────────────────────────────────────────────

export type RecordPaymentNotice = {
  tone: "info" | "warning" | "error";
  text: string;
  /** Recording this plan can't succeed; submit is disabled. */
  blocked: boolean;
  /** Submit opens a confirmation (a switch) that sends `confirmSwitch`. */
  needsConfirm: boolean;
  confirmTitle: string | null;
  confirmText: string | null;
};

type NoticePlan = Pick<RecordablePlan, "name" | "replacement" | "closedForToday">;
type NoticeOpenBase = Pick<OpenBaseView, "planName" | "remainingDays" | "hasPartner">;

function notice(tone: RecordPaymentNotice["tone"], text: string, blocked: boolean): RecordPaymentNotice {
  return { tone, text, blocked, needsConfirm: false, confirmTitle: null, confirmText: null };
}

/** What recording `plan` does to the member's open base (decision 3), or null when nothing needs saying. */
export function recordPaymentNotice(plan: NoticePlan, openBase: NoticeOpenBase | null): RecordPaymentNotice | null {
  if (plan.closedForToday) {
    return notice("warning", `The gym is closed for the rest of today, so a ${plan.name} can't start now.`, true);
  }

  const current = openBase?.planName ?? "current membership";
  const { replacement } = plan;
  switch (replacement.action) {
    case "none":
      return null;
    case "supersede":
      return notice("info", `Their ${current} ends now.`, false);
    case "same_plan":
      return notice("info", `They already have ${plan.name}. Use Extend on that membership to add a period.`, true);
    case "conflict":
      return notice("error", CONFLICT_REASON_MESSAGES[replacement.reason], true);
    case "switch": {
      const text = switchLossText({
        fromName: openBase?.planName ?? "The current membership",
        remainingDays: openBase?.remainingDays ?? 0,
        hasPartner: openBase?.hasPartner ?? false,
      });
      const confirmTitle = openBase ? `Switch ${openBase.planName} to ${plan.name}?` : `Switch to ${plan.name}?`;
      return { tone: "warning", text, blocked: false, needsConfirm: true, confirmTitle, confirmText: text };
    }
  }
}
