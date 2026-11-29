# Plan: Membership usage limits (milestone 2a.4)

Branch: `feat/membership-usage-limits`, from `main` at `537b96d`. Step 1 saves this plan as
`docs/plans/membership-usage-limits.md`.

## Context

The memberships backend (PR #4), the UI foundation and the membership pages (PR #6) are merged.
`docs/spec.md` listed "Membership usage limits" as Planned. This PR adds six items:
1. a 15-day partner cooldown;
2. a freeze cap set per plan;
3. end-of-day period ends;
4. freezes only on plans that allow them;
5. a required freeze reason;
6. a "change plan" hint for members.

It adds no dependencies. It needs one migration.

## Decisions

These were made on 2026-11-28 and are not reopened here.

| # | Decision |
|---|---|
| 1 | **Partner cooldown.** `PARTNER_CHANGE_COOLDOWN_DAYS = 15`. After a partner seat on a membership ends (the partner left, or the owner or an admin removed them), a new partner can join from the start of local day *(last partner seat's end day + 15)*. The service checks this when an invite is created or resent, and again when one is accepted. The error is `PARTNER_COOLDOWN { availableFrom: "YYYY-MM-DD" }`, and the invite form shows that date. Only the membership waits: the person who left can join another membership right away. Admins can still remove a partner at any time. |
| 2 | **Per-plan freeze cap.** This replaces the spec's fixed `MAX_FREEZE_DAYS_PER_YEAR = 60`. A new column `Plan.maxFreezeDaysPerYear Int NOT NULL DEFAULT 0`, `CHECK 0..60` (plus decision 11). 0 means the plan can't be frozen; there is no separate `freezable` flag. Seed values: 0 for Basic, Premium, Couples Basic and Couples Premium; 30 for the 3-month plans; 60 for the yearly plans. |
| 3 | **Cap window.** Count the freeze days of the membership's `APPROVED` and `COMPLETED` freezes that fall within the 12 months ending on the new freeze's last day, and add the new freeze's days. The total must be `<= plan.maxFreezeDaysPerYear`. The window's first day is the day after the same date 12 months earlier, clamped (29 Feb becomes 28 Feb). Only days inside the window count. The service checks at request and again at approval. A breach is `FREEZE_LIMIT_REACHED { daysLeft, capDays }`. A plan with 0 is refused with `FREEZE_NOT_ON_PLAN`, both at request and at approval. The existing checks stay: owner only, manual, recurring BASE, 1 to 30 days, the 2-day lead time, one open freeze. |
| 4 | **Freeze reason.** Each freeze request needs a category: Travel, Injury or illness, Work, or Other. There is no free text. It is stored as `MembershipFreeze.category` with enum `FreezeCategory { TRAVEL INJURY_OR_ILLNESS WORK OTHER }`, `NOT NULL`. It is named `category` because `reason` already holds the admin's rejection text. The UI labels it "Reason". Admins see it in the queue and on the membership page, and the owner sees it on their own requests. A Couples partner never sees it, and it never appears in audit details. |
| 5 | **Migration.** One migration covers both columns. `max_freeze_days_per_year` is backfilled to 30 where `interval_months = 3`, 60 where `interval_months = 12`, and 0 otherwise, so 6-month plans stay at 0 until an admin sets a value. `category` is backfilled to `OTHER`; only dev and test data exist. Stored period ends are not backfilled: the end-of-day rule applies only to ends computed from now on. |
| 6 | **End-of-day ends.** One helper, `periodEndOn(lastDay, clock)` in `rules.ts` next to `closingTimeOn`, returns the closing time of a local day, or the start of the next local day when the gym is closed that day. It is DST-safe and has no host-TZ dependency. Every place that computes an end uses it: new memberships (recurring and `ROLLING`), extensions, freeze approval, cancelling an approved freeze, and the payment `periodEnd`/`periodStart` that move with them. Freeze approval and cancel recompute the end from the shifted last day; they never add or subtract milliseconds. Void and full-refund rollbacks keep using the stored `periodStart`. `CALENDAR_DAYS` plans are unchanged. |
| 7 | **Last day of a stored end.** `periodLastDay(end, tz)` is the local date of `end - 1 ms`. A closing-time end therefore stays on its day, and a midnight end (closing at 1440, a closed day, or a DST gap at midnight) maps back to the day before. Extensions and freeze shifts start from this day, never from `end` itself, so a midnight end can't skip a day. |
| 8 | **Days left on the page** are computed for a freeze that ends on the earliest allowed start day. This is a lower bound: a later freeze can have more days left, never fewer. The server checks the exact window and its error carries the exact `daysLeft`. |
| 9 | **Change plan hint.** A member who **owns** a current recurring BASE membership (not a Day Pass or Gym Trial) sees the other active recurring BASE plans with their prices. The list leaves out their current plan, trials, Day Pass and add-ons. The text reads: "To change plan, visit the front desk. Days left on your current plan aren't refunded." Partners don't see it. There is no in-app switch request. |
| 10 | **Freeze tests** move from monthly Basic to a Basic 3 months preset. The new rule is not weakened to keep them passing. |
| 11 | **Plan shape CHECK.** Besides `0..60`, `max_freeze_days_per_year = 0` unless `type = 'BASE' AND billing = 'RECURRING'`, so a plan row can't claim freezes the service refuses. |
| 12 | **No days left.** When the page's lower-bound days left is 0, the form is hidden and the "used your {cap} freeze days" line shows instead. |
| 13 | **Accept page.** The accept error, with the date, is enough for v1. `findMembershipInviteByToken` doesn't report the cooldown. |
| 14 | **Every commit works.** Step 2 adds a plain reason select to the freeze form, so freeze requests work in every commit. |

## Shared helpers (reused, extended)

- `src/lib/time.ts` (existing; extended with calendar-date helpers on `LocalDate`, plus
  `localDateOf` for instants):
  - `addDaysToDate(date, days)`;
  - `addMonthsToDate(date, months)`, clamped like `addMonthsZoned`;
  - `localDaysBetween(from, to)`, moved here from `memberships-ui/forms.ts` (which then imports
    it);
  - `localDateOf(instant, tz)`;
  - `formatLocalDate(date)` ("12 Dec 2026"), for error details that carry a `LocalDate`.

  Reused as they are: `zonedParts`, `zonedToInstant`, `startOfZonedDay`, `isoDate`.
- `src/lib/services/memberships/rules.ts`:
  - `periodEndOn` and `periodLastDay` (decisions 6 and 7).
  - `extendPeriod(plan, currentEnd, clock)`.
  - `shiftPeriodEnd(end, days, clock)`, where `days` may be negative.
  - `computePeriod`, rewritten.
  - `freezeLocalDays(f, tz)`, which returns the first and last local day of a freeze.
  - `freezeDaysInWindow(freezes, lastDay, tz)`.
  - `freezeDaysLeft({ capDays, freezes, lastDay, timeZone })`.

  `display.ts` `freezeDayCount` and the service share `freezeLocalDays`.
- `src/lib/memberships-ui/display.ts`: `formatPeriodEnd(end, tz)` gives "26 Dec 2026, 23:00", or
  "26 Dec 2026, end of day" for a midnight end. `formatPeriodEndDay(end, tz)` gives the date of
  the last day only. Both go through `periodLastDay`.

---

## Step 1: docs (spec + this plan). **Sonnet**, mechanical

Files: `docs/spec.md`, `docs/plans/membership-usage-limits.md`.
- Plans table: add `maxFreezeDaysPerYear` (0 means the plan can't be frozen; at most 60, and only
  on recurring BASE plans).
- Seed table: add a "Freeze days / 12 months" column (0 / 30 / 60).
- Plan periods: replace the "Planned" sentence with the end-of-day rule.
- Freezes: add the plan's cap, the refusal on a plan with 0, and the required reason category.
- Membership usage limits:
  - drop "(Planned)" and "The constants are fixed, not per plan length";
  - replace `freezable` with `maxFreezeDaysPerYear`;
  - state the cap window precisely (decision 3), with the re-check at approval;
  - partner cooldown: the exact local-day rule, and the check at create, resend and accept;
  - days left shown as a lower bound (decision 8);
  - add the change plan hint.
- Membership pages:
  - member: the change plan hint (owners of a recurring base only), the reason select, and the
    line shown instead of the freeze form;
  - admin: the reason in the queue and on the membership page.
- Data model: `Plan.maxFreezeDaysPerYear`, `MembershipFreeze.category`.
- Milestones: 2a.4 wording ("per-plan freeze cap", "freeze reason category", "change plan hint").

## Step 2: `/migration` + seed + fixtures. **Opus** (migration with edited SQL)

Run the `/migration` skill:
- `prisma/schema.prisma`:
  - `Plan.maxFreezeDaysPerYear Int @default(0) @map("max_freeze_days_per_year")`;
  - `enum FreezeCategory { TRAVEL INJURY_OR_ILLNESS WORK OTHER @@map("freeze_category") }`;
  - `MembershipFreeze.category FreezeCategory`.
- `npx prisma migrate dev --create-only --name membership_usage_limits`. The migration isn't
  applied yet, so its generated SQL can be edited:
  - add `category` as nullable, `UPDATE membership_freezes SET category = 'OTHER'`, then
    `SET NOT NULL`;
  - backfill `max_freeze_days_per_year` (decision 5), only on `type = 'BASE' AND
    billing = 'RECURRING'` rows so the shape CHECK holds;
  - add `plans_max_freeze_days_check CHECK (max_freeze_days_per_year BETWEEN 0 AND 60 AND
    (max_freeze_days_per_year = 0 OR (type = 'BASE' AND billing = 'RECURRING')))` (decision 11).

  Then apply, run the drift check (it must print an empty migration), and run
  `npx prisma generate`.
- `prisma/seed.ts`: `maxFreezeDaysPerYear` on the four 3-month and yearly plans. The seed stays
  create-only; existing rows get their values from the backfill.
- `tests/support/factories.ts`:
  - `createThreeMonthPlan()` (`intervalMonths: 3`, `maxFreezeDaysPerYear: 30`, 8100);
  - `createYearlyPlan()` (12, 60, 28800);
  - `createFreeze` gets a `category` override, default `OTHER`.

  `createPlan()` stays monthly with cap 0.
- Category plumbing, with no rule logic yet (decision 14):
  - `requestFreeze` input gets `category: z.enum(FreezeCategory)` and stores it;
  - `freezeRequestFormSchema` gets `category` ("Choose a reason");
  - `requestFreezeAction` passes it through;
  - `FreezeRequestForm` gets a plain "Reason" `SelectField` with the 4 options, from
    `FREEZE_CATEGORY_LABELS` in `labels.ts` (added here).
- Move every test that calls `requestFreeze`/`approveFreeze` to `createThreeMonthPlan()` and pass
  a category. That covers `freezes.test.ts`, `queries.test.ts`, `corrections.test.ts`, and the
  `actions.test.ts` files under `account/membership` and `admin/memberships`. Recompute their
  expected ends for 3 months.
- Tests:
  - `tests/db/membership-constraints.test.ts`: on a recurring BASE plan, -1 and 61 are rejected
    and 0 and 60 accepted; a non-zero cap on a one-time plan (Day Pass shape) or on an ADDON is
    rejected, and 0 there is accepted; `category` NULL is rejected.
  - `actions.test.ts` (member): a request without a category gives a `category` field error.
  - `membership-card.test.tsx`: the reason select has the 4 options.
  - Re-running the seed stays idempotent.

## Step 3a: end-of-day period ends (services). **Opus**, logic

Files: `src/lib/time.ts`, `rules.ts`, `manual.ts` (extend), `freezes.ts` (`shiftPaidTime` becomes
`shiftPaidDays`), `queries.ts` (`extensionPreview`, trial `endsAt`), and `trials.ts`, which
changes only through `computePeriod`.
- `computePeriod`:
  - recurring: last day = `addMonthsToDate(localDateOf(start), intervalMonths)`;
  - `ROLLING`: last day = `addDaysToDate(…, durationDays)`;
  - end = `periodEndOn(lastDay)`;
  - `CALENDAR_DAYS` unchanged.
- `extendPeriod` returns
  `{ start: currentEnd, end: periodEndOn(addMonthsToDate(periodLastDay(currentEnd), months)) }`.
  It replaces `computePeriod(plan, previousEnd)` in `extendManualMembership` and
  `extensionPreview`. The month-end clamp still happens once (31 Jan, then 28 Feb, then 28 Mar).
- Freeze approval: `n = localDaysBetween(firstDay, lastDay) + 1`.
  - The new `currentPeriodEnd` is `shiftPeriodEnd(currentPeriodEnd, +n, clock)`.
  - Every valid payment boundary the old code shifted (`periodEnd > startsAt`, and
    `periodStart >= startsAt`) is recomputed with the same function. Boundaries that were equal
    stay equal.
  - Cancelling an approved freeze uses `-n`.
- No error codes in this step.
- Tests:
  - `time.test.ts`: `addMonthsToDate` clamp, negative months and leap years; `addDaysToDate`
    rollover; `localDaysBetween`; `formatLocalDate`.
  - `rules.test.ts` (replaces the "same local time" cases):
    - monthly from 26 Nov 2026 14:37 ends at closing on 26 Dec;
    - Class Trial from 26 Nov 21:17 ends at closing on 3 Dec;
    - a start at 23:30 still counts that day as the start day;
    - a closed last day ends at the start of the next day;
    - **closing at 1440** gives the same instant as end of day;
    - **DST on the last day**:
      - 27 Mar 2027, closing 1440 or closed, gives `2027-03-27T22:00Z` (01:00 on 28 Mar, since
        midnight is skipped);
      - 30 Oct 2027, closing 23:00, gives the earlier instant of the repeated hour;
      - 30 Oct 2027, closing 1440, gives `2027-10-30T22:00Z`;
    - **month-end clamp**:
      - 31 Jan 2027 monthly ends at closing on 28 Feb 2027;
      - 31 Jan 2028 ends on 29 Feb 2028;
      - extending from 28 Feb at closing ends at closing on 28 Mar;
    - an extension from a midnight end keeps the last day (it doesn't skip one);
    - `periodLastDay`: a closing end, a midnight end, and a DST-gap midnight end;
    - `shiftPeriodEnd` ±n across both DST changes;
    - `CALENDAR_DAYS` unchanged.
  - Integration:
    - manual create: membership and payment end at closing on the last day;
    - extend: the new payment's `periodStart` equals the old end, and the new end is end of day;
    - void of an extension rolls back to the stored `periodStart`;
    - approval shifts the membership end and the payment ends by n days to the new last day's
      closing time;
    - cancel restores the end; if the opening hours changed in between, cancel uses the current
      hours (documented);
    - CLASS trial and Class Pack end at closing.
  - Run the pure tests once with `$env:TZ="UTC"` and once with `Asia/Beirut`.

## Step 3b: period-end displays. **Sonnet**, mechanical

Files: `src/lib/memberships-ui/display.ts` (`formatPeriodEnd`, `formatPeriodEndDay`) and the pages
that show ends.
- Switch every period-end display to `formatPeriodEnd`/`formatPeriodEndDay`, so a midnight end
  doesn't show the next day:
  - `periodText` and its `endsAtClosing` branch;
  - payment "covers" ranges (member and admin), through `paymentCoversText`: an extension
    (period start after the membership's current period start) starts on the day after
    `periodLastDay(periodStart)`, so no day shows in two rows;
  - extend card "new end";
  - members list "Until" and the memberships list end column;
  - pending freezes "Current end";
  - the `correctionEffect` date;
  - the Class Trial "until {date}".
- Before committing, grep `formatDay(.*(End|periodEnd|newEnd|endsAt)` across `src/` and switch
  any period end that is still left. Freeze `endsAt` keeps `freezeLastDay`.
- Tests (`display.test.ts`): a closing-time end, a midnight end (closing 1440 or a closed day)
  with the right date and "end of day", a DST-gap midnight end, and `periodText` for both. Run
  them with `$env:TZ="UTC"` too.

## Step 4: freeze cap, plan check, and reason in services and read models. **Opus**, logic

Files: `errors.ts`, `freezes.ts`, `rules.ts`, `queries.ts`, `memberships-ui/messages.ts`.
- `requestFreeze`, in this order:
  1. `assertFreezable` (unchanged, `NOT_FREEZABLE`);
  2. `plan.maxFreezeDaysPerYear === 0` gives `FREEZE_NOT_ON_PLAN`;
  3. the date window;
  4. settle freezes and check for an open one;
  5. the cap, from the membership's `APPROVED`/`COMPLETED` freezes, with
     `freezeDaysLeft(…, lastDay)` (`FREEZE_LIMIT_REACHED { daysLeft, capDays }`).

  The audit details stay `{ membershipId, startsAt, endsAt }`, with no category.
- `approveFreeze`: after `assertFreezable`, the same plan check, then the same cap check over the
  other counted freezes, with the window ending on this freeze's last day. On failure nothing
  changes.
- Read models:
  - `MyFreeze.category` for the owner, `null` for a partner.
  - `freezeRequest` becomes one of:
    - `{ state: "available"; earliestStart; daysLeft; capDays }`: today's conditions, with
      `daysLeft = freezeDaysLeft(…, earliestStart day)` (decision 8), not capped at
      `MAX_FREEZE_DAYS`: the hint shows the 12-month balance, the last-day field the 30-day limit;
    - `{ state: "not_on_plan" }`: whenever the owner's manual recurring base has cap 0;
    - `{ state: "no_days_left"; capDays }`;
    - `null`.
  - `PendingFreeze.category` and `MembershipDetailFreeze.category`.
- New error codes and copy (`messages.ts`; details parsed with Zod; a fallback when the details
  are missing):

  | Code | Member | Admin |
  |---|---|---|
  | `FREEZE_NOT_ON_PLAN` | "Your plan doesn't include freezes." | "This membership's plan doesn't include freezes." |
  | `FREEZE_LIMIT_REACHED` (member: `lastDay` field) | "Only {n} freeze days left for these dates ({cap} per 12 months). Choose a shorter freeze." When n = 0: "No freeze days left for these dates. Your plan allows {cap} per 12 months." | "Approving would go over the plan's {cap} freeze days per 12 months ({n} left for these dates)." |

- Tests (`freezes.test.ts`, `rules.test.ts`, `queries.test.ts`, `messages.test.ts`; the
  constraint test stays as it is):
  - **exactly 30 days on 3-month** is accepted, and 31 in total (10 completed + 21) is refused
    with `daysLeft: 20`;
  - **exactly 60 on yearly** (30 completed + 30) is accepted, and 30 + 30 + 1 is refused with
    `daysLeft: 0`;
  - window edge: a freeze ending exactly 12 months before the new last day doesn't count; one
    ending a day later counts 1 day; a partial overlap counts only the days inside; a leap-day
    last day;
  - cancelled, rejected and lapsed freezes don't count;
  - monthly and 6-month plans (cap 0) give `FREEZE_NOT_ON_PLAN`;
  - re-check at approval: lowering the cap after the request gives `FREEZE_LIMIT_REACHED`; a cap
    of 0 gives `FREEZE_NOT_ON_PLAN`; nothing changes in either case;
  - a missing or invalid category is a Zod error; the stored category matches; audit details
    have no category key;
  - read models: who sees the category (owner yes, partner no), the three non-null
    `freezeRequest` states, and the category in the queue and on the detail page;
  - `messages.test.ts`: both audiences, with and without details.

## Step 5: partner cooldown service + read model. **Opus**, logic

Files: `invites.ts`, `errors.ts`, `rules.ts` (pure `partnerAvailableFrom(lastEndedAt, tz)`),
`queries.ts`, `messages.ts`.
- `PARTNER_CHANGE_COOLDOWN_DAYS = 15` goes in `invites.ts` (exported).
- `partnerCooldown(tx, membershipId, now, tz)` reads the latest `endedAt` of the membership's
  PARTNER seats under the membership lock. `availableFrom` is
  `startOfZonedDay(addDaysToDate(localDateOf(endedAt), 15))`. While `now < availableFrom`, it
  throws `PARTNER_COOLDOWN { availableFrom: isoDate }`.
- Called in `assertInvitable` (create and resend) and in `acceptMembershipInvite` after the seat
  check. `AcceptOutcome.fail` gains `details`. The invite stays `PENDING` on this failure.
- Read model: `MyMembership.partnerAvailableFrom: Date | null` (owner, during the cooldown, and
  only when the cooldown ends before the current period does); otherwise
  `partnerCooldownOutlastsPeriod: true`, and the card says "A new partner can't join before this
  membership ends." `canInvite` is false during the cooldown either way.
- New code and copy:

  | Code | Member | Admin |
  |---|---|---|
  | `PARTNER_COOLDOWN` | "This membership can take a new partner from {12 Dec 2026}." | same |

  The same neutral sentence works for the owner and for the accepter.
- Tests:
  - partner left at 23:30 on day D: an invite at 23:59 on D+14 is refused with
    `availableFrom` = D+15; at 00:00 on D+15 it is allowed (**day 15 vs 14**);
  - removal by the owner and removal by an admin both count;
  - the latest of two ended seats counts;
  - no partner history means no cooldown;
  - resend is refused during the cooldown;
  - accept during the cooldown (invite from the factory) is refused, nothing is written and the
    invite stays pending; after the date it succeeds;
  - the person who left can accept another membership's invite right away;
  - DST: an `availableFrom` on 28 Mar 2027 is 01:00 local (`2027-03-27T22:00Z`);
  - read model: `partnerAvailableFrom` and `canInvite`.

## Step 6: member page UI. **Sonnet**, mechanical

Files:
- `src/app/account/membership/membership-actions.tsx`: `FreezeRequestForm` (reason select from
  step 2) gets the hint "{n} of {cap} freeze days left (per 12 months)".
- `membership-card.tsx`:
  - the freeze area by `freezeRequest.state`: the form; or the line "{Plan} doesn't include
    freezes. Ask at the front desk about plans that do."; or "You've used your {cap} freeze
    days for the last 12 months.";
  - owner freeze rows show "Reason: Travel", and the rejection line becomes "Rejected: {text}";
  - `Partners` shows "You can invite a new partner from {date}." in place of the invite form,
    and still renders when only that line applies.
- `membership-view.tsx`: a `ChangePlanHint` section from `listJoinablePlans()`, filtered by a pure
  `changePlanOptions(plans, current)` in `display.ts`. It is shown only when the viewer owns a
  current manual recurring BASE membership (not a Day Pass or Gym Trial; a Stripe base can't be
  switched at the desk, `STRIPE_BASE`) and there are options. It
  lists names and prices, plus the fixed sentence (decision 9).
- `src/app/invite/membership/[token]/actions.ts`: map `PARTNER_COOLDOWN` with the date, using the
  `messages.ts` helper.

Tests:
- `actions.test.ts`: `FREEZE_LIMIT_REACHED` lands on `lastDay` with n; `FREEZE_NOT_ON_PLAN` copy;
  `PARTNER_COOLDOWN` on invite shows the formatted date.
- `membership-card.test.tsx`:
  - the days-left hint;
  - the `not_on_plan` and `no_days_left` lines, with no form;
  - the cooldown line in place of the invite form;
  - a partner sees no category, and the owner sees it.
- `display.test.ts` `changePlanOptions`: it excludes the current plan, Day Pass, trials and
  add-ons. It returns nothing for a viewer who only holds a partner seat, or for an owner whose
  base is a Day Pass or Gym Trial.
- A `ChangePlanHint` markup test.

## Step 7: admin UI. **Sonnet**, mechanical

Files: `src/app/admin/memberships/pending-freezes.tsx` ("Reason: {label}" under the freeze days,
also in the reject dialog's description) and `[id]/membership-detail.tsx` (reason on each freeze).
The approve result copy comes from step 4.

Tests:
- `admin/memberships/actions.test.ts`: approving over the cap shows the admin copy with the days
  left and changes nothing; approving on a cap-0 plan shows `FREEZE_NOT_ON_PLAN`.
- `admin-pages.test.tsx`: the ADMIN render of the memberships page and the detail page shows the
  reason label.

## Step 8: docs wrap-up. **Sonnet**, mechanical

- `CLAUDE.md`:
  - time helpers (`addDaysToDate`, `addMonthsToDate`, `localDaysBetween`, `localDateOf`,
    `formatLocalDate`);
  - rules (`periodEndOn`, `periodLastDay`, `extendPeriod`, `shiftPeriodEnd`, freeze cap helpers);
  - the freeze service summary (plan cap, cap window, category) and invites (cooldown);
  - displays use `formatPeriodEnd`/`formatPeriodEndDay` for ends;
  - factory presets.
- `docs/spec.md`: mark milestone 2a.4 done; settle any wording the pages changed.

## Verification

- `/verify` before every commit (PowerShell; Vitest fails under Git Bash), plus `npm run build`
  at the end. The drift diff is empty after step 2.
- Run the pure tests with `$env:TZ="UTC"`:
  `npx vitest run src/lib/time.test.ts src/lib/services/memberships/rules.test.ts src/lib/memberships-ui/display.test.ts`.
- Manual run (`docker compose up -d`, `npm run db:deploy`, `npm run db:seed`, `npm run dev`), at
  375 px:
  1. Record Basic: the period ends at closing time on the same date next month. Extend it: the
     end moves to closing time a month after the old last day.
  2. Monthly Basic member: no freeze form, and the one-line reason. The change-plan hint lists
     the other recurring plans without Basic or Day Pass.
  3. Basic 3 months: request a 30-day freeze (reason Travel; hint "30 of 30"). The admin sees
     "Reason: Travel" in the queue and approves. The end moves 30 days to closing. A second
     request now shows the "used your 30 freeze days" line.
  4. Couples: the owner removes the partner, and the Partner area shows "from {date + 15}". The
     removed partner can accept a different membership's invite.
  5. `audit_logs`: no category in freeze rows.

## Risks

- **Midnight ends on display.** Once an end can fall at local 00:00, every `formatDay(end)` shows
  the next day, until step 3b moves every period-end display to `formatPeriodEnd*` (with the
  grep). Between 3a and 3b this shows only for ends that fall at midnight.
- **Legacy rows** (dev only) keep ends at the start's time. The first extension or freeze shift
  turns them into end-of-day ends. A legacy end exactly at local midnight would read as the
  previous day's end.
- **Cancel after an hours change** gives the new closing time, not the exact end before approval.
  This follows decision 6 (the closing time is read when the end is computed). It is tested and
  documented. Likewise, approve then cancel on a legacy end (e.g. 14:37) leaves it at closing time
  on the same day: the round trip keeps the last day, not the time. Accepted; no previous end is
  stored on the freeze.
- **The cap resets with a new membership** (switch, or a late payer's new membership), because
  the spec counts per membership.
- **A refused invite counts toward the rate limit.** `consumeRateLimit` runs before the
  transaction, so a cooldown refusal still counts toward `membershipInvite`. This matches the
  other invite failures today.
- **No plan editor exists.** "6-month plans: 0 until the admin sets one" means through
  `db:studio` until a plans admin page exists.
- **Stripe (2b)** will bring its own period ends. The end-of-day rule covers manual and trial
  memberships now.
- **A far-ahead freeze can be blocked by the page.** With 0 days left on the page's lower bound,
  the form is hidden (decision 12). A freeze far enough ahead that old days leave its window
  then waits until the bound rises. Accepted.

## Resolved questions (2026-11-28)

1. Plan shape CHECK: yes (decision 11), tested in step 2.
2. Hide the form when days left is 0: yes, as planned (decision 12).
3. Change-plan hint: only for owners of a recurring BASE membership (decision 9).
4. Accept page: the accept error with the date is enough for v1 (decision 13).
