import { describe, expect, it } from "vitest";
import { ActionResultsProvider } from "@/components/action-results";
import type { JoinablePlan } from "@/lib/services/memberships/queries";
import type { TrialEligibility } from "@/lib/services/memberships/trials";
import { byTag, findAll, renderMarkup, textOf } from "../../../../tests/support/markup";
import { ChangePlanHint, TrialCards, trialCopy } from "./membership-view";

const TZ = "Asia/Beirut";
// Wednesday 2 December 2026 in Beirut (UTC+2): closing at 21:00 local, or at the end of the day.
const CLOSING_21 = new Date("2026-12-02T19:00:00.000Z");
const MIDNIGHT = new Date("2026-12-02T22:00:00.000Z");

const eligible = (endsAt: Date): TrialEligibility => ({ eligible: true, planId: "plan-1", planName: "Gym Trial", endsAt });

describe("trialCopy for the Gym Trial", () => {
  it("names the closing time", () => {
    const { summary, dialog } = trialCopy("GYM", eligible(CLOSING_21), TZ);
    expect(summary).toBe("Train today, free. Valid today until closing (21:00); it can be used once.");
    expect(dialog?.description).toBe("It's valid today until closing (21:00) and can be used once.");
  });

  it("says until the end of the day when closing is at midnight, not 00:00", () => {
    const { summary, dialog } = trialCopy("GYM", eligible(MIDNIGHT), TZ);
    expect(summary).toBe("Train today, free. Valid today until the end of the day; it can be used once.");
    expect(dialog?.description).toBe("It's valid today until the end of the day and can be used once.");
    expect(`${summary} ${dialog?.description}`).not.toContain("00:00");
  });
});

describe("TrialCards", () => {
  it("shows the end of the day on the Gym Trial card when closing is at midnight", () => {
    const root = renderMarkup(
      <ActionResultsProvider>
        <TrialCards offers={[{ kind: "GYM", eligibility: eligible(MIDNIGHT) }]} timeZone={TZ} />
      </ActionResultsProvider>,
    );
    expect(textOf(root)).toContain("Valid today until the end of the day");
    expect(textOf(root)).not.toContain("00:00");
  });
});

describe("ChangePlanHint", () => {
  const plan = (overrides: Partial<JoinablePlan>): JoinablePlan => ({
    id: "premium",
    name: "Premium",
    type: "BASE",
    billing: "RECURRING",
    openAccess: true,
    classAccess: "UNLIMITED",
    credits: null,
    intervalMonths: 1,
    durationDays: null,
    durationMode: null,
    maxMembers: 1,
    trialKind: null,
    priceCents: 4500,
    currency: "USD",
    description: null,
    ...overrides,
  });

  it("lists the plans with their prices and says to change at the front desk without a refund", () => {
    const root = renderMarkup(
      <ChangePlanHint plans={[plan({}), plan({ id: "couples", name: "Couples Basic", priceCents: 6000, description: "Two people" })]} />,
    );
    expect(textOf(findAll(root, byTag("h2"))[0])).toBe("Change plan");
    expect(textOf(root)).toContain("To change plan, visit the front desk. Days left on your current plan aren't refunded.");

    const items = findAll(root, byTag("li")).map(textOf);
    expect(items).toHaveLength(2);
    expect(items[0]).toContain("Premium");
    expect(items[0]).toContain("$45.00");
    expect(items[1]).toContain("Couples Basic");
    expect(items[1]).toContain("$60.00");
    expect(items[1]).toContain("Two people");
  });

  it("renders nothing when there are no plans to change to", () => {
    expect(textOf(renderMarkup(<ChangePlanHint plans={[]} />))).toBe("");
  });
});
