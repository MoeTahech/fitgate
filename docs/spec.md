# RackLane — Product Spec

Gym management web app for a single gym (multi-gym is out of scope for v1).
Members get open gym access and/or class access depending on their plan.

The gym is in Lebanon: gym time zone `Asia/Beirut` (observes DST), currency USD.

## Roles
- **Member** — buys a plan, checks in, books classes, sees own history.
- **Trainer** — sees and manages own classes, marks attendance.
- **Admin** — manages plans, members, classes, trainers; sees analytics; scans check-ins.

## Plans
A plan defines what a membership grants.

| Field | Meaning |
|---|---|
| `type` | `BASE` (main membership) or `ADDON` (bought on top of, or without, a base plan) |
| `openAccess` | Can enter the gym freely |
| `classAccess` | `NONE`, `UNLIMITED`, or `CREDITS` |
| `credits` | Class credits granted (when `CREDITS`) |
| `billing` | `RECURRING` or `ONE_TIME` |
| `intervalMonths` | Billing period for recurring plans: 1, 3, 6, or 12 |
| `durationDays` | For one-time plans (e.g. Day Pass = 1, Class Pack = 60) |
| `durationMode` | For one-time plans: `CALENDAR_DAYS` or `ROLLING` (see Plan periods) |
| `trialKind` | `GYM` or `CLASS` for the free trial plans, empty otherwise |
| `priceCents` | Price per billing period in integer cents (USD) |
| `maxMembers` | People covered by one membership (1 = single, 2 = couple) |
| `maxFreezeDaysPerYear` | Freeze days allowed per 12 months (see Freezes); 0 means the plan can't be frozen. At most 60, and only recurring `BASE` plans may allow any |
| `active` | Whether new members can buy it (old plans stay valid for existing members) |

Example plans: Basic (open access), Premium (open + unlimited classes),
Day Pass (open access until closing), Class Pack (add-on, see below).

### Plan periods
All period math runs in the gym time zone and is DST-safe. The period start is the
exact start time. Recurring and `ROLLING` periods end at the closing time of their last
local day, or at the end of that day when the gym is closed then (see End-of-day period
ends under Membership usage limits).
- **Recurring:** the last day is `intervalMonths` calendar months after the start day
  (clamped to the last day of a shorter month).
- **One-time `ROLLING`:** the last day is `durationDays` days after the start day
  (Class Pack: 60 days, Class Trial: 7 days).
- **One-time `CALENDAR_DAYS`:** ends at the closing time of the start day (Day Pass,
  Gym Trial). Only `durationDays = 1` is allowed. The end is computed from the
  opening hours when the membership starts and stored; a later change to the opening
  hours doesn't move it. Such a plan can't start once today's closing time has
  passed, or on a day with no opening hours.

### Base plans and add-ons
- A person has at most one active `BASE` membership at a time, whether as its
  owner or as a couples partner.
- `ADDON` plans can be held alongside a base membership, or on their own.
- **Class Pack** (add-on): one-time purchase, 10 credits, valid 60 days from
  purchase, no open access. Members buy it to add classes to a plan without classes
  (e.g. Basic + Class Pack); non-members buy it to come for classes only.
- When booking, a person with `UNLIMITED` class access never uses credits;
  otherwise credits are taken from the active pack that expires soonest.

### Entry rules
- **Open access** (e.g. Basic, Premium, Day Pass, Gym Trial): check-in allowed
  any time during opening hours while the membership is usable.
- **Class-only** (Class Pack or Class Trial, no open-access base plan): check-in allowed only
  for a class they have booked, from 30 minutes before start until 15 minutes
  after start. The check-in marks the booking `ATTENDED` and auto-closes when
  the class ends. No free gym use outside it.

### Bundles and offers
- **Multi-month plans:** the same plan sold for 3, 6, or 12 months at a lower
  monthly price (e.g. Basic: 30/month, 81 per 3 months, 288 per year).
  Each is its own plan row with its own `intervalMonths` and `priceCents`.
- **Couples plan:** available as Couples Basic and Couples Premium, monthly
  only in v1. One membership with `maxMembers = 2`. The buyer pays and
  invites a second person by email; both get their own account, QR code, and
  check-in history, sharing one membership status.
  - The owner sends the invite from their membership page; an admin can see and
    revoke it. Invites are valid 7 days, single use, and stored hashed. A new invite
    revokes the previous pending one. Only the most recent invite can be resent.
    Sends and resends are rate limited.
  - The accepter's verified email must match the invite. Sending an invite never
    reveals whether the email already holds a base seat; that is only checked at
    acceptance and shown to the accepter.
  - The invite page shows the invited email; its sign-in and sign-up links carry only
    `next`, never the email.
  - The owner or an admin can remove the partner, and the partner can leave; either
    frees the seat. A new partner can join only after a cooldown (see Partner cooldown
    under Membership usage limits). Ending the membership ends all its seats and revokes
    its pending invite.
- **Promo codes:** time-limited discounts (e.g. 20% off the first month) handled
  with Stripe coupons and promotion codes, created by the admin.

### Free trials
Two free trials, price 0, no payment. The member starts them from their membership
page (verified email required; verified phone optional later to limit abuse).
- **Gym Trial** (`BASE`, open access, no classes): valid from when it starts until
  today's closing time (a `CALENDAR_DAYS` plan). Before starting, the app shows
  "valid today until closing (HH:MM)" and asks for confirmation, with "Not now".
  It can't start after closing, on a closed day, or while the person holds a base seat.
- **Class Trial** (`ADDON`, class-only, 1 credit): valid 7 days from activation.
  It grants entry only for the class booked with it (check-in, milestone 3).
- **Eligibility goes by access type.** Gym Trial: the person never held a seat on a
  paid membership with open access. Class Trial: the person never held a seat on a
  paid membership with class access (`UNLIMITED` or `CREDITS`). So a past Day Pass,
  or a paid open-access membership without classes (e.g. Basic), blocks the Gym Trial
  but not the Class Trial. Memberships that were superseded or switched still count;
  a membership cancelled because its activating payment was voided or fully refunded
  doesn't. A partial refund still counts.
- Each kind can be used once per account and once per email address (tracked by
  hash, so a new account with the same email can't repeat it).
- When a trial ends, the app shows the active plans with a "join at the front desk"
  message (with Stripe: online purchase, optionally with a first-month promo code).

### Seed plans (demo and tests)
Prices are placeholders in USD, editable by the admin; not final.

| Plan | Type | Open access | Classes | Billing | Price | Freeze days / 12 months |
|---|---|---|---|---|---|---|
| Basic | BASE | Yes | NONE | Recurring, 1 month | 30 | 0 |
| Basic 3 months | BASE | Yes | NONE | Recurring, 3 months | 81 | 30 |
| Basic Yearly | BASE | Yes | NONE | Recurring, 12 months | 288 | 60 |
| Premium | BASE | Yes | UNLIMITED | Recurring, 1 month | 50 | 0 |
| Premium 3 months | BASE | Yes | UNLIMITED | Recurring, 3 months | 135 | 30 |
| Premium Yearly | BASE | Yes | UNLIMITED | Recurring, 12 months | 480 | 60 |
| Couples Basic | BASE | Yes | NONE | Recurring, 1 month, 2 people | 50 | 0 |
| Couples Premium | BASE | Yes | UNLIMITED | Recurring, 1 month, 2 people | 85 | 0 |
| Day Pass | BASE | Yes | NONE | One-time, until today's closing | 10 | 0 |
| Gym Trial | BASE | Yes | NONE | One-time, until today's closing | 0 | 0 |
| Class Trial | ADDON | No | CREDITS (1) | One-time, 7 days | 0 | 0 |
| Class Pack | ADDON | No | CREDITS (10) | One-time, 60 days | 70 | 0 |

## Modules

### 1. Auth & users
- Email/password sign-up and login (Better Auth), email verification required
  before sign-in. Passwords 10–128 characters. Password reset by single-use link
  (1 hour) signs the user out everywhere.
- Signing up with an existing email returns the same response and emails the
  owner instead (no account-existence leak).
- Sessions: database-backed, 7 days, refreshed daily, `HttpOnly`, `SameSite=Lax`,
  `Secure` over https. No cookie cache, so revocations and role changes apply
  on the next request.
- Role-based access, enforced on the server.
- Admin can change roles (`/admin/users`). At least one active admin always
  remains. Demoting someone revokes their sessions. Demoting to member is
  blocked while they have upcoming classes or active class templates.
- Admin can invite trainers by email (`/admin/trainers`): the link is valid
  7 days and single use. The invitee signs in or signs up with that email and
  accepts; an admin who accepts stays admin. Invites can be revoked or resent.
- The first admin is created with `npm run auth:create-admin`.
- Every role change and invite action is audit-logged.

### 2. Memberships & billing
- Member chooses a plan and pays via Stripe Checkout (test mode).
- Subscriptions renew automatically; one-time plans end as described under Plan periods.
- Membership status: `ACTIVE`, `PAST_DUE`, `FROZEN`, `CANCELLED`, `EXPIRED`.
- Failed payment → `PAST_DUE` with a grace period (3 days), then access denied.
- Member can cancel (effective at period end) and request a freeze (see Freezes).
- Stripe webhooks drive status changes; handlers verify signatures and are idempotent.
- **Memberships are non-refundable.** There is no refund feature or refund request
  flow for members. Stripe cancellations take effect at period end with no proration.
  Refunds or disputes made outside the app (Stripe dashboard, chargebacks) arrive via
  webhook and are only recorded, so revenue stays accurate; they do not change the
  membership automatically.

**Membership usability.** A membership grants access at time `t` only if it is
`ACTIVE` and `currentPeriodStart <= t < currentPeriodEnd`, or `PAST_DUE` and
`t < pastDueSince + 3 days`, and in both cases no `APPROVED` freeze covers `t`.
`FROZEN`, `CANCELLED`, and `EXPIRED` never grant access.
Booking also requires that a non-auto-renewing membership (including a credit pack)
is still valid when the class starts. Access never depends on a background job having run.

**Ended memberships.** A non-auto-renewing membership counts as ended once
`currentPeriodEnd <= now`, even before anything marks it; the app shows it as `EXPIRED`.
Manual and trial memberships never auto-renew.

**Overdue cleanup.** Purchase, manual membership creation and extension, invite
acceptance, and trial start first end the person's non-auto-renewing memberships whose
period is over (`EXPIRED`, or `CANCELLED` for a Stripe subscription cancelled at period
end, with `endedAt = currentPeriodEnd`) in the same transaction, then apply the
one-base-membership rule. Ending a membership ends its open seats, revokes its pending
invite, and settles its freezes. Auto-renewing Stripe subscriptions are only ended by
Stripe webhooks.

### Freezes
- Only the owner can request a freeze, and only on a recurring `BASE` membership
  (not a Day Pass, trial, or Class Pack) whose plan allows freezes
  (`maxFreezeDaysPerYear > 0`; see Freeze cap under Membership usage limits). Until the
  Stripe milestone adds pausing the subscription in Stripe, only manual memberships can
  be frozen.
- Freezes cover whole local days, start at least 2 days ahead (the day after tomorrow
  or later), last 1 to 30 days, and must start before the period end. One open freeze
  per membership. Each request has a reason category (see Freeze reason category).
- An admin approves or rejects the request before its start date. A request whose
  start passes undecided lapses (`CANCELLED`).
- Approval re-checks the plan and its freeze cap. It leaves the stored status `ACTIVE`
  and pushes the period end back by the freeze length; the membership isn't usable
  inside the freeze window and is shown as `FROZEN` there. Access never depends on a job
  flipping the status.
- The owner or an admin can cancel a freeze before it starts; cancelling an approved
  one undoes the shift. A freeze that has started can't be ended early.

### Membership usage limits
Limits on partner changes and freezes, and how periods end (milestone 2a.4; plan in
`docs/plans/membership-usage-limits.md`). The partner cooldown is a fixed constant;
the freeze cap is set per plan.
- **Partner cooldown.** After a Couples partner seat ends (the partner left, or the owner
  or an admin removed them), a new partner can join from the start of the local day
  `PARTNER_CHANGE_COOLDOWN_DAYS = 15` days after the day the last partner seat ended
  (a partner who left on 1 Dec can be replaced from 00:00 on 16 Dec). This is checked
  when an invite is sent or resent and again when one is accepted; the error names that
  date. While the cooldown runs, the owner's invite form is replaced by "You can invite a
  new partner from {date}." Admins can still remove a partner at any time. Only the
  membership waits, not the person who left: they can join any other membership right
  away.
- **Freeze cap.** Each plan sets `maxFreezeDaysPerYear`: 0 for the monthly plans (Basic,
  Premium, Couples Basic, Couples Premium), 30 for the 3-month plans, 60 for the yearly
  plans. Other plans (e.g. 6-month) have 0 until an admin sets a value. The freeze days
  of the membership's approved and completed freezes that fall within the 12 months
  ending on the new freeze's last day, plus the new freeze's days, may not exceed the
  plan's value. The window starts the day after the same date 12 months earlier (29 Feb
  clamps to 28 Feb), and only days inside it count. Cancelled, rejected, and lapsed
  requests don't count. The cap is checked when the freeze is requested and again when
  it is approved, so a lowered cap applies to pending requests; the error says how many
  days are left for those dates. Each freeze still lasts 1 to 30 days. The cap counts per
  membership, so a new membership (a switch, or a late payer's new one) starts afresh.
- **Freezes only on plans that allow them.** A plan with `maxFreezeDaysPerYear = 0` can't
  be frozen: requests and approvals are refused, and instead of the freeze form the
  member page says in one line that the plan doesn't include freezes. A monthly member
  who wants a break doesn't renew. Only recurring `BASE` plans may have a value above 0
  (database constraint).
- **Days left.** The freeze form shows the freeze days left, counted for a freeze ending
  on the earliest allowed start day. That is a lower bound: a later freeze may have more
  days left, never fewer, and the server checks the exact dates. When it is 0 the form is
  hidden and the page says the plan's freeze days for the last 12 months are used up.
- **Freeze reason category.** A freeze request requires a category: Travel, Injury or
  illness, Work, or Other. There is no free text, so no health details are stored. The
  owner sees it on their own requests; admins see it in the pending freeze queue and on
  the membership's freezes. A Couples partner never sees it. It is kept out of audit
  details, like notes and reasons.
- **Change plan hint.** A member who owns a current recurring `BASE` membership (not a Day
  Pass or Gym Trial) sees the other active recurring `BASE` plans with their prices (not
  their current plan, trials, Day Pass, or add-ons), with "To change plan, visit the front
  desk. Days left on your current plan aren't refunded." Partners don't see it. There is
  no in-app switch request; the switch itself is the admin's (see Replacing an open base).
- **End-of-day period ends.** Recurring and one-time `ROLLING` plans end at the closing
  time of their last local day instead of at the start's local time. The last day is
  the one Plan periods gives today (`intervalMonths` months or `durationDays` days after
  the start day). For example, a Class Trial started 26 Nov at 21:17 is valid until
  closing on 3 Dec, and a monthly plan recorded 26 Nov at 14:37 is valid until closing
  on 26 Dec. If the gym is closed on the last day, the period ends at the end of that
  local day. The period start stays the exact start time. Like `CALENDAR_DAYS` ends, the
  end is computed from the opening hours and stored; a later change to the opening hours
  doesn't move it. Day Pass and Gym Trial (`CALENDAR_DAYS`) are unchanged. Extensions
  and freezes keep moving whole days: an extension moves the last day by the plan's
  months, a freeze by its length, and the new end is the closing time of the new last
  day (end of day when closed). The closing time is read when the new end is computed
  and stored, like Day Pass, so later opening-hour changes don't move it; cancelling an
  approved freeze recomputes the end the same way, from the last day moved back. Void
  and full-refund rollbacks still return to the payment's stored period start. Stored
  ends from before this rule are not rewritten; it applies to ends computed from then on.
  A displayed end shows its last day (an end at local midnight reads as "end of day" on
  the day before).

### Manual payments
Admins can record payments made outside Stripe.
- Methods: `CASH`, `WHISH`, `OMT`, `BANK_TRANSFER`, `OTHER`, with an optional
  `reference` (transaction number), the recording admin, and a note. The same
  method + reference cannot be recorded twice. Notes and reasons (void, refund,
  freeze rejection) are capped at 500 characters and must not contain personal data:
  text with an email address or a URL is rejected.
- The amount always comes from the plan's price on the server.
- A first manual payment creates the membership (no Stripe). Manual memberships
  never auto-renew and end at period end unless a new payment extends them.
- Extension applies only to manual memberships on recurring plans, while the period
  is still running (`now < currentPeriodEnd`). The new period starts at the current
  period end, so coverage has no gaps. A plan that is no longer active can still be
  extended, at its current price.
- Manual extensions add months from the current end, not from the start date, so a
  month-end start clamps once and stays there (31 Jan -> 28 Feb -> 28 Mar). This is
  accepted; Stripe billing anchors come in milestone 2b.
- A lapsed membership is not extended: a late payer gets a new membership, and
  overdue cleanup closes the old one in the same transaction.
- One-time plans (Day Pass, Class Pack, trials) are never extended; buying one again
  always creates a new membership.
- **Replacing an open base.** When the member already holds an open base seat,
  recording a new base plan works as follows:
  - An open trial or Day Pass is superseded by a recurring base plan: it ends now,
    without confirmation.
  - A manual recurring membership the member owns can be switched to a different
    recurring base plan after the admin confirms. The old membership ends now; its remaining
    days are lost (no refund), and on a Couples plan the partner is removed. The form
    shows the usable days left (excluding a future approved freeze).
  - The same plan is rejected; use Extend instead.
  - Everything else is rejected: a one-time base plan (e.g. a Day Pass) on an open
    manual recurring membership, a Day Pass on an open trial or Day Pass, a Stripe
    base, or a member who is only the partner on someone else's membership (the
    owner's membership is never ended by the partner's purchase).
  - Scheduled switches at period end come with the Stripe milestone.
- Every manual payment is audit-logged.

### Manual payment corrections
- An admin can **void** a manual payment recorded by mistake (status `VOIDED`,
  reason required). Only a `SUCCEEDED` payment with nothing refunded can be voided.
  Payments are never deleted.
- In exceptional cases an admin can record a **manual refund** with a reason.
  This is an admin correction, not a member-facing refund flow. Each payment gets
  at most one refund, partial or full, of at most the payment amount.
- Only the latest valid manual payment of a membership can be voided or fully
  refunded. Voiding or a full refund rolls the membership's period end back to
  that payment's period start, or ends the membership (`CANCELLED`) if it was the
  activating payment. Open freezes that would start at or after the new end are
  cancelled; if the rolled-back period is already over, the membership ends in the
  same transaction. A partial refund changes amounts only.
- On a membership that has already ended, a correction changes only the payment.
- Stripe payments are never voided or refunded in the app.
- All corrections are audit-logged.

### Membership pages
Built for the manual-payment phase; Stripe checkout comes in milestone 2b.
- **Member** (`/account/membership`, one column of cards, phone first):
  - Current memberships show status, period, and credits left when the plan has credits. On
    a Couples membership the owner manages the partner (invite, resend, withdraw the invite,
    remove) and the partner can leave. Everyone on a membership sees its freezes, including
    the reason of a rejected one; the owner requests, withdraws or cancels them. The owner's
    request form asks for a reason category and shows the freeze days left; on a plan without
    freezes, or with no days left, a one-line explanation replaces it. Only the owner sees
    the reason category. During the partner cooldown the invite form is replaced by the date
    from which a partner can be invited.
  - "Change plan" (owners of a current recurring base only): the other recurring base plans
    with their prices and the front desk message (see Change plan hint).
  - Free trials: a trial the member can start shows a card and a confirmation dialog (see
    Free trials; "Not now" cancels). If it can't start only because the gym is closed for
    the rest of today or the email isn't verified, the card says so; any other ineligible
    trial is hidden.
  - "Join at the front desk" lists the active plans (trials excluded) with their prices,
    while the member holds no current base membership. With no current membership at all,
    the page tells them to start a trial (if one is offered) or visit the front desk.
  - Payments (date, plan, amount and refunded amount, method, status, period covered) and
    past memberships (status, including "Left", end date, period). Members never see
    who recorded a payment, its reference or note, or void and refund reasons.
- **Admin Members** (`/admin/members`): search by name or email, with each member's base
  membership. A member's page shows their profile, a record-payment form (only when a
  payment can be recorded; the switch confirmation described under Replacing an open base
  appears only when recording would end another membership), an extend card for each
  membership that can be extended, their memberships, payments (with recorder and
  reference) and trials used.
- **Admin Memberships** (`/admin/memberships`): the pending freeze queue (soonest start
  first, with each request's reason category; approve, or reject with an optional reason
  the member sees) above every
  membership, filterable by status, plan, source, and "ending in the next 7 days". A
  membership's page shows its summary, extend card, seats, invites, payments with their
  full history and the void or refund each still accepts, freezes with their reason
  category (approve, reject, or cancel an approved one), credits for credit plans, and its audit trail.
- **Admin Payments** (`/admin/payments`): every recorded payment, filterable by method,
  status, and paid date (local days, inclusive), with totals per currency (gross, refunded,
  net, count) over all payments matching the filters, not just the page. Totals exclude
  voided, pending, and failed payments. Disputed payments are counted for now; the Stripe
  milestone revisits that.
- **Confirmations.** These actions ask in a dialog: void (reason required), refund (amount
  and reason), reject a freeze (optional reason), cancel an approved freeze, remove a
  partner, revoke or withdraw an invite, leave a membership, cancel or withdraw a freeze
  (member), start a trial, and a switch. Approving a freeze asks nothing.
- **Access.** Each admin page here 404s for members and trainers and redirects signed-out
  visitors to sign-in. Its read models and actions check the ADMIN role again, and the
  services check the actor in their transaction.

### 3. Check-in & occupancy
- Each member has a QR code in the app containing a short-lived signed token
  (rotates every 30 s) so screenshots can't be shared.
- Staff scan it on a check-in screen; server validates token + membership and
  logs a `CheckIn`, applying the entry rules above. Result shown clearly:
  allowed / denied + reason (e.g. "Class-only: no booked class right now").
- One open check-in per member at a time; check-out optional.
- Open check-ins auto-close after 4 hours.
- Live occupancy = open check-ins that have not passed their auto-close time;
  shown to members as a busy level (occupancy relative to the gym capacity set by the admin).

### 4. Classes
- Admin/trainer creates a class template (name, trainer, capacity, duration,
  weekly recurrence); sessions are generated for the coming weeks.
- A person can book a session if their base plan has `UNLIMITED` class access
  or they have credits left (from an active Class Pack or Class Trial).
  - With credits: 1 credit deducted on booking, refunded on valid cancellation.
- Free cancellation until 2 hours before start; later = late cancel (credit kept).
- Fair-use rules (apply to everyone, including unlimited plans):
  - Max 1 class booking per day.
  - Max 3 upcoming bookings at a time (waitlist entries count).
  - 3 no-shows within 30 days → booking blocked for 7 days.
- Full session → waitlist; when a spot frees up, the first waitlisted member is
  promoted automatically and notified.
- Waitlist and credits: joining a waitlist deducts 1 credit (reserved); it is
  refunded if the person is never promoted or cancels in time. Unlimited plans
  use no credits.
- Waitlist cutoff: auto-promotion stops 1 hour before start, and nobody can join
  a waitlist after that. A spot freed later stays open for direct booking until
  start. When the session starts, remaining waitlisted bookings are cancelled
  and their reserved credit is refunded.
- Booking statuses: `BOOKED`, `WAITLISTED`, `CANCELLED`, `LATE_CANCELLED`,
  `ATTENDED`, `NO_SHOW`.
- Checking in for a booked class marks it `ATTENDED` and counts as gym entry.
- After a session ends, unattended bookings become `NO_SHOW`.

### 5. Trainer view
- List of own upcoming sessions, attendee list, mark attendance.

### 6. Admin dashboard
- Active members, new sign-ups, churn, revenue (from payments).
- Attendance by hour and weekday (peak times).
- Class fill rate and no-show rate.
- Memberships expiring soon.

## Data model
Source of truth: `prisma/schema.prisma`. CHECK constraints and partial unique
indexes live as raw SQL in the migrations.

- `User`, `Session`, `Account`, `Verification` — Better Auth tables; `User` adds
  role, phone, Stripe customer id, booking block, and `anonymizedAt` (GDPR).
- `TrainerInvite` (email, hashed token, inviter, status PENDING | ACCEPTED |
  REVOKED | EXPIRED, expiresAt, acceptance and revocation details); one pending
  invite per email.
- `GymSettings` (singleton: name, time zone, capacity) and `OpeningHours` (per weekday).
- `Plan` — as described under Plans (including `durationMode`, `trialKind` with one
  active plan per trial kind, and `maxFreezeDaysPerYear`, 0–60 and above 0 only on
  recurring `BASE` plans), plus `sortOrder`, Stripe product/price ids.
- `Membership` (owner, plan, source: STRIPE | MANUAL | TRIAL, status, period dates,
  cancelAtPeriodEnd, pastDueSince, endedAt, Stripe ids, createdBy for manual).
- `MembershipMember` (membership, user, role OWNER | PARTNER, plan type, joinedAt,
  endedAt) — who is covered; every membership has an OWNER seat, a couples partner
  gets a PARTNER seat with plan type `BASE`; one active base seat per person.
- `MembershipInvite` (membership, email, hashed token, status PENDING | ACCEPTED |
  REVOKED | EXPIRED, expiresAt, revokedAt and revoker; no revoker means the system
  revoked it when the membership ended).
- `MembershipFreeze` (start and end at local day starts, status REQUESTED | APPROVED |
  REJECTED | CANCELLED | COMPLETED, reason category TRAVEL | INJURY_OR_ILLNESS | WORK |
  OTHER, requester, admin decision with an optional rejection reason) — one open freeze
  per membership.
- `TrialRedemption` (user, membership, kind GYM | CLASS, hashed email/phone) — each
  kind once per user, per email hash, and per phone hash.
- `Payment` (membership, payer, method, status, amount and refunded amount,
  covered period, Stripe ids, manual reference/recorder/note, void and refund details).
- `StripeEvent` (processed webhook event ids, for idempotency).
- `CheckIn` (user, membership, booking for class entries, source QR | CLASS,
  enteredAt, autoCloseAt, exitedAt, close reason) — one open check-in per member.
- `ClassTemplate` (name, trainer, capacity, duration, weekdays, local start time, validity).
- `ClassSession` (template, trainer, startsAt/endsAt, capacity, status).
- `Booking` (session, user, status, cancel reason) — waitlist order by creation time.
- `CreditLedger` (membership, user, delta, reason, booking) — balance = sum of deltas;
  at most one debit and one refund per booking.
- `AuditLog` (actor, action, target, details without personal data, createdAt).

## Key business rules
- Access is checked on the server for every check-in and booking.
- A session can never exceed capacity, even with concurrent bookings
  (transaction + row lock on the session).
- Credit balance never goes negative; every change is a ledger entry.
- Membership usability is checked from stored dates and status at request time
  (see Memberships & billing), never only by background jobs.
- All times stored in UTC; gym time zone used for display and recurrence.
- Money stored as integer cents.

## Security
- Auth via Better Auth: hashed passwords, email verification, secure session
  cookies; password reset by single-use, expiring links.
- Passwords on sign-up, reset and change are checked against Have I Been Pwned
  (k-anonymity: only a 5-character SHA-1 prefix leaves the server). A breached password
  is refused; if the service can't be reached the password is accepted and the outage
  is logged. The first admin's password gets the same check.
- Every response carries security headers: a Content Security Policy that allows nothing
  external, HSTS, frame denial, `nosniff`, a strict `Referrer-Policy` and a
  `Permissions-Policy`. Only the production deployment may be indexed; staging is
  `noindex` and behind Vercel Authentication.
- Admin accounts get two-factor authentication before the production deployment
  (planned, own PR).
- Vulnerability reports go through GitHub private vulnerability reporting (`SECURITY.md`).
  The threat model, the OWASP Top 10 mapped to the code, and the known gaps and who owns
  them are in `docs/security.md`.
- Every request checks role and ownership: users only access their own data,
  whatever ID is sent.
- Prices always come from the server's plan record, never from the client.
- Invite and reset tokens are single-use, expire, and are stored hashed.
- Sensitive actions (role changes, freezes, manual membership edits and switches,
  manual payments, voids, manual refunds, trial starts, couples invites and seat
  changes) are written to an audit log in the same transaction as the change.
- Account deletion (GDPR): personal data is removed or anonymized; payment and
  attendance records are kept anonymized for the gym's accounting.
- Secrets only in environment variables; never logged. Card data is handled
  by Stripe Checkout and never reaches the server.

## Non-functional requirements
- Deployed on Vercel + Neon, with a seeded demo account per role.
- Tests for booking/capacity (including concurrency), waitlist promotion,
  credits, access rules, and webhook handling.
- CI on GitHub Actions on every PR to `main`: type check, lint, build, migrations applied to an
  empty database, the schema drift check, the seed, and the tests (with Postgres and Redis).
- Input validated with Zod; rate limiting on auth and check-in endpoints.
  Auth limits (sliding window, Redis with an in-memory fallback): sign-in
  5 / 15 min per IP + email and 20 / 15 min per IP; sign-up 5 / hour per IP;
  reset request 3 / hour per email and 10 / hour per IP; reset 10 / 15 min per IP;
  sign-up emails 3 / hour per address; trial start 3 / day per user and 10 / day
  per IP; couples invites (sends and resends together) 10 / day per user.
  Limited requests get 429 with `Retry-After`. Rate-limit keys hold only
  HMAC-hashed identifiers.
- Responsive UI (members use phones; check-in screen used on a tablet).

## Milestones
The order below goes live before online payments: payments are recorded at the desk
until Stripe arrives (2b).

1. **Foundation:** auth, roles, database schema, plans. Done. (The deployment
   pipeline moved to Going live.)
2. **2a — Memberships and manual payments.** Done (PRs #4-#8). Plan in
   `docs/plans/memberships.md`, in this order:
   1. Backend PR: schema, membership services (manual payments, corrections,
      freezes, free trials, couples invites), tests. Done (PR #4).
   2. **UI foundation:** design tokens, shared components, layout (plan in
      `docs/plans/ui-foundation.md`). Done.
   3. Pages PR: member membership page, admin members, memberships, and
      payments pages (plan in `docs/plans/memberships-ui.md`). Done.
   4. **Membership usage limits** (plan in `docs/plans/membership-usage-limits.md`):
      partner cooldown, per-plan freeze cap (freezes only on plans that allow them), a
      freeze reason category, a change plan hint, and end-of-day period ends (see
      Membership usage limits). Done.

### Going live (before online payments) — current milestone
In this order:
1. **CI** on GitHub Actions: type check, lint, tests with Postgres and Redis, build,
   and the migration drift check. Moved up from the old milestone 5. Done (plan in
   `docs/plans/ci.md`); requiring the `CI passed` check in branch protection is the owner's
   setting in GitHub.
2. **App name** in one `APP_NAME` constant, also used as the email sender name (the
   address comes from `EMAIL_FROM_ADDRESS`). Done.
3. **Name and domain:** name chosen (RackLane) and `APP_NAME` renamed. Buying the domain is
   deferred (budget): racklane.com is taken, so it will be racklane.app or getracklane.com,
   bought when staging must email other people, at the latest before the production
   deployment.
4. **Deployment trade-offs:** take the invited email out of invite URLs, read the client
   IP from Vercel instead of the first `x-forwarded-for` value, and recheck `npm audit`.
   Done (plan in `docs/plans/deploy-tradeoffs.md`). Audit on 2026-12-01: 4 advisories, none in
   the production runtime; `cross-spawn` is fixed by lockfile in `chore/audit-fix`, `effect`
   waits for a Prisma release.
5. **Staging deploy** on `*.vercel.app`, like PR previews (Vercel + Neon + Upstash + an
   email provider). The email provider stays in test mode (sends only to the account owner)
   until the domain is bought. Moving staging to `staging.<domain>` later is configuration
   only (Vercel domain, DNS, app URL env vars, email domain verification). Plan in
   `docs/plans/staging-deploy.md`, runbook in `docs/deploy.md`: Vercel Hobby (`fra1`), Neon
   Postgres 17 and Upstash in Frankfurt, Resend over SMTP; no PR previews; migrations in the
   Vercel production build after `next build`; security headers and a CSP; staging behind
   Vercel Authentication and `noindex`. Code done; provisioning and the smoke test follow.
6. **Responsive and accessibility pass**, tested on real phones against staging. Moved up
   from the old milestone 6.
7. **Notifications (email v1):** freeze approved or rejected; partner removed or left (tell
   the removed partner, and tell the owner when a partner leaves); membership ends in 3
   days; payment recorded (receipt). Reminders run as a scheduled job (Vercel Cron);
   access never depends on it. In-app notifications and class reminders come later with
   Classes. Stripe sends its own payment emails.
8. **Security before production** (baseline in `docs/plans/security-baseline.md`, gaps in
   `docs/security.md`): admin two-factor authentication (own PR), a manual IDOR pass over
   the actions and read models, and a `/security-review` of the branch.
9. **Logo and landing page**, then the **production deployment** on the real domain.

### Remaining milestones
In this order:
1. **2b — Stripe:** Checkout, subscriptions (incl. multi-month plans and promo
   codes), webhooks, Stripe-driven membership status, Stripe purchase of
   couples plans, Stripe membership freezes (pause in Stripe).
2. **3 — Check-in:** QR tokens, scan screen, occupancy.
3. **4 — Classes:** templates, sessions, booking, waitlist, credits, tests.
4. **5 — Trainer view, admin dashboard, README, demo data.**

## Out of scope for v1
Multiple gyms, mobile native app, personal training slots, workout logs,
in-app chat, door hardware integration.
