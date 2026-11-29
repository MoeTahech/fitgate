import { describe, expect, it } from "vitest";
import { ActionResultsProvider } from "@/components/action-results";
import type { MyFreeze, MyMembership, PlanSummary } from "@/lib/services/memberships/queries";
import { startOfZonedDay } from "@/lib/time";
import { byAttr, byTag, findAll, find, renderMarkup, textOf } from "../../../../tests/support/markup";
import { MembershipCard } from "./membership-card";

const TZ = "Asia/Beirut";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// Wednesday 2 December 2026, 10:00 in Beirut (UTC+2).
const NOW = new Date("2026-12-02T08:00:00.000Z");
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

const PLAN: PlanSummary = {
  id: "plan-1",
  name: "Couples Premium",
  type: "BASE",
  billing: "RECURRING",
  openAccess: true,
  classAccess: "UNLIMITED",
  credits: null,
  intervalMonths: 1,
  durationDays: null,
  durationMode: null,
  maxMembers: 2,
  trialKind: null,
  priceCents: 8500,
  currency: "USD",
};

function membership(overrides: Partial<MyMembership> = {}): MyMembership {
  return {
    id: "0190f2a0-0000-7000-8000-000000000001",
    plan: PLAN,
    source: "MANUAL",
    status: "ACTIVE",
    usable: true,
    endedAt: null,
    endsAtClosing: false,
    startsAt: at(-5 * DAY),
    currentPeriodStart: at(-5 * DAY),
    currentPeriodEnd: at(25 * DAY),
    cancelAtPeriodEnd: false,
    creditBalance: null,
    seat: { role: "OWNER", joinedAt: at(-5 * DAY), endedAt: null },
    ownerName: "Sam Owner",
    partners: [],
    pendingInvite: null,
    freezes: [],
    freezeRequest: null,
    partnerAvailableFrom: null,
    partnerCooldownOutlastsPeriod: false,
    canInvite: false,
    ...overrides,
  };
}

function render(overrides: Partial<MyMembership> = {}) {
  return renderMarkup(
    <ActionResultsProvider>
      <MembershipCard membership={membership(overrides)} timeZone={TZ} now={NOW} />
    </ActionResultsProvider>,
  );
}

const buttonLabels = (root: ReturnType<typeof render>) => findAll(root, byTag("button")).map(textOf);
const detail = (root: ReturnType<typeof render>, term: string) => {
  const dts = findAll(root, byTag("dt"));
  const index = dts.findIndex((dt) => textOf(dt) === term);
  return index === -1 ? undefined : textOf(findAll(root, byTag("dd"))[index]);
};

/** The form holding the named field. */
const formWith = (root: ReturnType<typeof render>, name: string) =>
  findAll(root, byTag("form")).find((form) => find(form, byAttr("name", name)));

const FREEZE: MyFreeze = {
  id: "0190f2a0-0000-7000-8000-0000000000f1",
  status: "APPROVED",
  startsAt: startOfZonedDay({ year: 2026, month: 12, day: 10 }, TZ),
  endsAt: startOfZonedDay({ year: 2026, month: 12, day: 17 }, TZ),
  category: "TRAVEL",
  reason: null,
};

describe("MembershipCard period", () => {
  it("shows the period as dates", () => {
    expect(detail(render(), "Period")).toBe("27 Nov 2026 – 27 Dec 2026, 10:00");
  });

  it("shows a pass that ends at closing as valid today until the closing time", () => {
    const root = render({
      endsAtClosing: true,
      plan: { ...PLAN, name: "Gym Trial", maxMembers: 1 },
      currentPeriodStart: at(-HOUR),
      currentPeriodEnd: new Date("2026-12-02T19:00:00.000Z"),
    });
    expect(detail(root, "Period")).toBe("Valid today until closing (21:00)");
  });

  it("shows the end time of a 7-day plan", () => {
    const root = render({
      plan: { ...PLAN, name: "Class Pack", type: "ADDON", billing: "ONE_TIME", durationMode: "ROLLING", durationDays: 7, intervalMonths: null, maxMembers: 1 },
      currentPeriodStart: new Date("2026-11-26T19:15:00.000Z"),
      currentPeriodEnd: new Date("2026-12-03T19:15:00.000Z"),
    });
    expect(detail(root, "Period")).toBe("26 Nov 2026 – 3 Dec 2026, 21:15");
  });

  it("shows credits left only on a credit plan", () => {
    expect(detail(render(), "Credits left")).toBeUndefined();
    expect(detail(render({ creditBalance: 3 }), "Credits left")).toBe("3");
  });
});

describe("MembershipCard as a partner", () => {
  const partner = { seat: { role: "PARTNER" as const, joinedAt: at(-DAY), endedAt: null } };

  it("shows who shares the membership and offers Leave", () => {
    const root = render(partner);
    expect(detail(root, "Shared by")).toBe("Sam Owner");
    expect(buttonLabels(root)).toContain("Leave membership");
    expect(find(root, byAttr("name", "membershipId"))?.attrs.value).toBe("0190f2a0-0000-7000-8000-000000000001");
  });

  it("shows no invite form and no partner management", () => {
    const root = render({ ...partner, canInvite: true });
    expect(find(root, byAttr("name", "email"))).toBeUndefined();
    expect(buttonLabels(root)).not.toContain("Remove");
    expect(buttonLabels(root)).not.toContain("Send invite");
  });

  it("shows an approved freeze without a Cancel button", () => {
    const root = render({ ...partner, freezes: [FREEZE] });
    expect(textOf(root)).toContain("Approved");
    expect(buttonLabels(root)).not.toContain("Cancel");
  });
});

describe("MembershipCard as the owner", () => {
  it("shows no Leave and no 'Shared by'", () => {
    const root = render();
    expect(buttonLabels(root)).not.toContain("Leave membership");
    expect(detail(root, "Shared by")).toBeUndefined();
  });

  it("shows the invite form when a partner can be invited", () => {
    const root = render({ canInvite: true });
    expect(find(root, byAttr("name", "email"))).toBeDefined();
    expect(buttonLabels(root)).toContain("Send invite");
  });

  it("submits the invite form by script, so a refused invite keeps the email", () => {
    const form = formWith(render({ canInvite: true }), "email");
    expect(form).toBeDefined();
    expect(form?.attrs.action).toBeUndefined();
    expect(form?.attrs.noValidate).toBeDefined();
  });

  it("shows the pending invite with Resend and Revoke instead of the invite form", () => {
    const root = render({
      canInvite: true,
      pendingInvite: { id: "invite-1", email: "partner@example.test", createdAt: at(-HOUR), expiresAt: at(2 * DAY) },
    });
    expect(textOf(root)).toContain("partner@example.test");
    expect(find(root, byAttr("name", "email"))).toBeUndefined();
    expect(buttonLabels(root)).toEqual(expect.arrayContaining(["Resend", "Revoke"]));
  });

  it("lists each partner with a Remove button", () => {
    const root = render({ partners: [{ seatId: "seat-1", name: "Pat Partner", joinedAt: at(-DAY) }] });
    expect(textOf(root)).toContain("Pat Partner");
    expect(buttonLabels(root)).toContain("Remove");
    expect(find(root, byAttr("name", "seatId"))?.attrs.value).toBe("seat-1");
  });

  it("shows nothing about partners when none can join or is waiting", () => {
    expect(textOf(render())).not.toContain("Partner");
  });
});

describe("MembershipCard freezes", () => {
  const request = {
    state: "available",
    earliestStart: startOfZonedDay({ year: 2026, month: 12, day: 4 }, TZ),
    daysLeft: 30,
    capDays: 30,
  } as const;

  it("shows the request form only when a freeze can be requested", () => {
    expect(find(render(), byAttr("name", "firstDay"))).toBeUndefined();
    expect(find(render(), byAttr("name", "lastDay"))).toBeUndefined();
    for (const freezeRequest of [{ state: "not_on_plan" }, { state: "no_days_left", capDays: 30 }] as const) {
      expect(find(render({ freezeRequest }), byAttr("name", "firstDay"))).toBeUndefined();
    }

    const root = render({ freezeRequest: request });
    const first = find(root, byAttr("name", "firstDay"));
    const last = find(root, byAttr("name", "lastDay"));
    expect(first?.attrs.type).toBe("date");
    expect(last?.attrs.type).toBe("date");
    expect(first?.attrs.min).toBe("2026-12-04");
    expect(buttonLabels(root)).toContain("Request freeze");
  });

  it("asks for a required reason from the four categories, with none chosen yet", () => {
    const root = render({ freezeRequest: request });
    const select = find(root, byAttr("name", "category"));
    expect(select?.tag).toBe("select");
    expect(select?.attrs.required).toBeDefined();
    expect(formWith(root, "category")).toBe(formWith(root, "firstDay"));
    const label = find(root, (el) => el.tag === "label" && el.attrs.for === select?.attrs.id);
    expect(label && textOf(label)).toBe("Reason");

    const options = findAll(select!, byTag("option"));
    expect(options.map((option) => [option.attrs.value, textOf(option)])).toEqual([
      ["", "Choose a reason"],
      ["TRAVEL", "Travel"],
      ["INJURY_OR_ILLNESS", "Injury or illness"],
      ["WORK", "Work"],
      ["OTHER", "Other"],
    ]);
    expect(options[0].attrs.disabled).toBeDefined();
    expect(options[0].attrs.selected).toBeDefined();
  });

  it("submits the freeze request form by script, so a refused request keeps the dates", () => {
    const form = formWith(render({ freezeRequest: request }), "firstDay");
    expect(form).toBeDefined();
    expect(form?.attrs.action).toBeUndefined();
    expect(form?.attrs.noValidate).toBeDefined();
  });

  it("lists the freezes with their dates and status", () => {
    const root = render({ freezes: [FREEZE] });
    expect(textOf(root)).toContain("10 Dec 2026 – 16 Dec 2026 (7 days)");
    expect(textOf(root)).toContain("Approved");
  });

  it("offers Cancel on a freeze that hasn't started, and not on one that has", () => {
    expect(buttonLabels(render({ freezes: [FREEZE] }))).toContain("Cancel");
    const started: MyFreeze = { ...FREEZE, startsAt: at(-DAY), endsAt: at(5 * DAY) };
    expect(buttonLabels(render({ freezes: [started] }))).not.toContain("Cancel");
  });

  it("shows the gym's rejection text apart from the member's own reason", () => {
    const rejected: MyFreeze = { ...FREEZE, status: "REJECTED", reason: "Closed for repairs" };
    const text = textOf(render({ freezes: [rejected] }));
    expect(text).toContain("Rejected");
    expect(text).toContain("Reason: Travel");
    expect(text).toContain("Rejected: Closed for repairs");
  });

  it("shows the owner the reason on every freeze", () => {
    const text = textOf(render({ freezes: [FREEZE, { ...FREEZE, id: "freeze-2", category: "INJURY_OR_ILLNESS" }] }));
    expect(text).toContain("Reason: Travel");
    expect(text).toContain("Reason: Injury or illness");
  });

  it("shows a partner no reason, since the read model hides it", () => {
    const partner = { seat: { role: "PARTNER" as const, joinedAt: at(-DAY), endedAt: null } };
    const root = render({ ...partner, freezes: [{ ...FREEZE, category: null }] });
    expect(textOf(root)).toContain("Approved");
    expect(textOf(root)).not.toContain("Reason:");
  });

  it("tells the owner how many freeze days are left, out of the plan's cap", () => {
    const root = render({ freezeRequest: { ...request, daysLeft: 12, capDays: 60 } });
    expect(textOf(root)).toContain("12 of 60 freeze days left (per 12 months)");
  });

  it("shows the whole balance above 30, with 30 days as the limit for one freeze", () => {
    const root = render({ freezeRequest: { ...request, daysLeft: 60, capDays: 60 } });
    expect(textOf(root)).toContain("60 of 60 freeze days left (per 12 months)");
    expect(textOf(root)).toContain("Whole days, up to 30.");
  });

  it("explains a plan without freezes, with no form", () => {
    const root = render({ freezeRequest: { state: "not_on_plan" } });
    expect(textOf(root)).toContain("Couples Premium doesn't include freezes. Ask at the front desk about plans that do.");
    expect(find(root, byAttr("name", "firstDay"))).toBeUndefined();
    expect(buttonLabels(root)).not.toContain("Request freeze");
  });

  it("says when the freeze days are used up, with no form", () => {
    const root = render({ freezeRequest: { state: "no_days_left", capDays: 30 } });
    expect(textOf(root)).toContain("You've used your 30 freeze days for the last 12 months.");
    expect(find(root, byAttr("name", "firstDay"))).toBeUndefined();
    expect(buttonLabels(root)).not.toContain("Request freeze");
  });
});

describe("MembershipCard partner cooldown", () => {
  const availableFrom = startOfZonedDay({ year: 2026, month: 12, day: 16 }, TZ);

  it("shows the date a new partner can be invited, in place of the invite form", () => {
    const root = render({ partnerAvailableFrom: availableFrom, canInvite: false });
    expect(textOf(root)).toContain("You can invite a new partner from 16 Dec 2026.");
    expect(find(root, byAttr("name", "email"))).toBeUndefined();
    expect(buttonLabels(root)).not.toContain("Send invite");
  });

  it("renders the partner section for this line alone", () => {
    const root = render({ partnerAvailableFrom: availableFrom });
    expect(textOf(root)).toContain("Partner");
    expect(buttonLabels(root)).toEqual([]);
  });

  it("says no new partner can join when the cooldown outlasts the membership, with no date or invite form", () => {
    const root = render({ partnerCooldownOutlastsPeriod: true });
    expect(textOf(root)).toContain("Partner");
    expect(textOf(root)).toContain("A new partner can't join before this membership ends.");
    expect(textOf(root)).not.toContain("You can invite a new partner from");
    expect(find(root, byAttr("name", "email"))).toBeUndefined();
    expect(buttonLabels(root)).toEqual([]);
  });

  it("shows no cooldown line once the invite form is available", () => {
    const root = render({ partnerAvailableFrom: null, canInvite: true });
    expect(textOf(root)).not.toContain("You can invite a new partner from");
    expect(buttonLabels(root)).toContain("Send invite");
  });
});
