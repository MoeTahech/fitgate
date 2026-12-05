# Plan: Invite accept shows success and refreshes the user (fix)

Branch: `fix/invite-accept`, from `main` at `ff24667`.

Two bugs found in the code review of `fix/auth-form-state`, both in the invite accept flow.

## 1. The bugs (confirmed in code)

**1. Membership invite: the success view is replaced by "This invite has been used".**
`src/app/invite/membership/[token]/actions.ts` calls `refresh()` after `acceptMembershipInvite`
commits, then returns `{ status: "accepted" }`. `refresh()` re-renders the current route in the
same action response ("refreshes the client router", `04-functions/refresh.md`). `InviteView` in
`page.tsx` calls `findMembershipInviteByToken` again, which now returns `state: "accepted"`
(`invites.ts:484`), so it renders the `UNUSABLE.accepted` card instead of the card that holds
`<ResetWhenHidden><AcceptInviteForm/></ResetWhenHidden>`. The form unmounts with its `accepted`
state: the success `FormAlert` ("You've joined the … membership") and the "View your membership"
link never show, and the live region that would announce them is gone.

**2. Trainer invite: same success-view problem, and no hard navigation after an own role change.**
`src/app/invite/trainer/[token]/actions.ts` does the same: `refresh()` then `accepted`;
`findInviteByToken` now returns `accepted` (`trainer-invites.ts:217`), so the page shows "This invite
has been used". `acceptTrainerInvite` changes the user's own role (MEMBER → TRAINER, audited as
`user.role_changed`). CLAUDE.md requires leaving with `hardNavigate()` after that: the header reads
`getCurrentUser()` (`"use cache: private"`, `cacheLife({ stale: 300 })`), which the client router
keeps in memory, and only a reload clears it for certain ("This client-side cache does not persist
across page reloads", `01-directives/use-cache-private.md`). Today the stale role has no visible
effect, because `MAIN_NAV` shows TRAINER the same links as MEMBER, but it will show once the trainer
nav ships. Better Auth's `cookieCache` is off, so server checks already see the new role.

Not verified in a browser yet; the manual check (section 4) reproduces both bugs on `main` before
testing the fix.

## 2. Fix (decided: a confirmation on the invite page)

After a successful accept, the client reloads the invite URL with `hardNavigate`. The page reads
`acceptedById` from the database and shows the person who accepted an **"Invite accepted"** card
with a button to where the result is visible. Everyone else still sees "This invite has been used".

| Flow | Card title | Description | Button |
|---|---|---|---|
| Membership | Invite accepted | You accepted the invite to share the {planName} membership. | View your membership → `/account/membership` |
| Trainer | Invite accepted | You accepted the trainer invite. | Go to your account → `/account` |

The copy is past tense, so it stays true on a later visit (partner removed, role changed by an
admin). The button leads to the current state.

There is no trainer area yet (`/trainer` has no pages), so the trainer button goes to `/account`,
which shows "Role: Trainer". Change it when the trainer area ships.

### Changes

1. **Actions** (both `actions.ts`): remove `refresh()` and its import. Return `{ status: "accepted" }`
   as now. Error paths are unchanged (message in the form's `FormAlert`, no refresh).
2. **Accept forms** (both `accept-form.tsx`): on `state.status === "accepted"`, a `useEffect` calls
   `hardNavigate(`/invite/<kind>/${token}`)`. This is the same pattern as
   `src/app/admin/users/role-form.tsx`, and `location.replace` keeps Back history clean. Until the
   new page loads, the submit button stays disabled with its pending text ("Joining…" /
   "Accepting…"), so nothing flashes. The in-form success view (success `FormAlert` + `TextLink`)
   is removed, and the `FormAlert` stays mounted at the same position for errors.
3. **Lookups** (no migration; both tables already have `accepted_by_id`):
   - `findMembershipInviteByToken`: the `accepted` state becomes
     `{ state: "accepted"; acceptedById: string | null; planName: string }`. Other states are
     unchanged, and the `REVOKED`-by-system → `ended` rule still comes first.
   - `findInviteByToken` (trainer): selects `acceptedById`; `{ state: "accepted"; acceptedById: string | null }`.
   Both stay unguarded server-only lookups. The page never renders the id, only compares it.
4. **Pages** (both `page.tsx`, inside `InviteView`): before the `UNUSABLE` branch, for
   `state === "accepted"` with a non-null `acceptedById`, read `getSessionUser()` (allowed: signed-out
   visitors get a normal response). If its id matches, render the accepted card:
   `CenteredCard` with a `Link` styled by `buttonVariants({ size: "lg", className: "w-full" })`, like
   the reset-password done view. Otherwise fall through to `UNUSABLE.accepted` as now.

### Rules kept

- **hardNavigate**: both flows leave with a full document load, so the header, the mobile nav and
  every cached `getCurrentUser()` result show the new role. The membership flow doesn't change
  the role, but it uses the same path for consistency and so the landing page is server-rendered.
- **`ResetWhenHidden`**: placement unchanged (wraps `AcceptInviteForm` inside `InviteView`), so the
  guard `tests/ui/reset-when-hidden-forms.test.ts` passes unchanged. The accepted card is
  server-rendered from the database, so leaving and returning shows the same truth.
- **`FormAlert` live region**: always mounted in the form, same position, now errors only. A
  success is not announced in the old document. It would be cut off by the unload anyway. The new
  page's title and `<h1>` carry it.
- **`focusTitle`**: not used on the accepted card. It is for a client-side swap that removes a
  focused button. Here a new document loads (focus starts at the top), and focusing the heading
  on mount would also pull focus on every Activity re-show, the latent bug fixed in
  `auth-form-state.md`.
- **Without JavaScript**: the native form POST re-renders the page after the action, which now
  shows the accepted card. Before the fix it showed "This invite has been used".

### Accepted trade-offs

- One extra click: the invitee confirms on the invite page and then opens the membership or
  account page.
- The card's copy is past tense, so a later visit still reads true. It shows only to the person
  who accepted, and its button leads to the current state of the membership or account.
- Leaving the page while the accept is in flight skips the hard navigation: `ResetWhenHidden`
  remounts the form, so its effect never sees `accepted`. The accept still commits, the header
  can show the old role until its `getCurrentUser()` cache expires (300 s), and Back shows the
  form, which then says "This invite has already been used." Calling `hardNavigate` from a client
  wrapper around the action would cover it, but would drop the no-JS submit for a one-request
  window (found in code review).

### Docs

CLAUDE.md (Conventions, the `hardNavigate` bullet): the invite accept forms hard-navigate to their
own invite URL after success, and the page shows the accepted card to the user in `acceptedById`.
`docs/plans/auth-form-state.md`: point its deferred step 4 (invite accept) to this plan's manual check.

## 3. Tests

- `src/app/invite/membership/[token]/actions.test.ts` (extend; keep its `next/cache` mock so it can
  assert `refresh` is never called):
  - Change "accepts once the cooldown is over" to `expect(cache.refresh).not.toHaveBeenCalled()`.
  - Plain accept: `{ status: "accepted" }`, active partner seat, invite `ACCEPTED` with
    `acceptedById` set to the invitee, no `refresh`.
  - Second accept with the same token: "This invite has already been used.", one seat.
  - Signed out: "Sign in to accept this invite.", invite still `PENDING`.
  - Signed in with another email: the `EMAIL_MISMATCH` copy, nothing changed.
  - Token over 128 chars: "This invite link is not valid."
- `src/app/invite/trainer/[token]/actions.test.ts` (new; same mocks: `getSessionUser`, `next/cache`,
  `@/lib/request-ip`). Invites come from the service `createTrainerInvite` with a fresh admin per
  test, as in `trainer-invites.test.ts`.
  - MEMBER accepts: `accepted`, the role in the DB is TRAINER, the invite is `ACCEPTED` by them,
    and a `user.role_changed` audit row exists. No `refresh`.
  - ADMIN accepts: `accepted`, role stays ADMIN.
  - Signed out, wrong email, overlong token, already used: each returns its message, and role and
    invite status are unchanged.
- Page tests (`renderServerMarkup`, `getSessionUser` mocked as in the existing page test):
  - `src/app/invite/membership/[token]/page.test.tsx` (extend): accepted invite, signed in as the
    accepter → `<h1>` "Invite accepted", the text "You accepted the invite to share the Couples
    Premium membership.", a link "View your membership" to `/account/membership`, no `<form>`.
    Signed in as someone else, or signed out → "This invite has been used".
  - `src/app/invite/trainer/[token]/page.test.tsx` (new): the same three cases, with the text
    "You accepted the trainer invite." and a link "Go to your account" to `/account`.
- Service tests: `invites.test.ts` expects
  `{ state: "accepted", acceptedById: partner.id, planName: "Couples Premium" }`;
  `trainer-invites.test.ts` adds one case: an accepted invite reports `acceptedById`.
- Not testable without a DOM: the `useEffect` → `hardNavigate` and the pending button during the
  reload. These are covered by the manual check.

## 4. Manual browser check

`npm run build` + `npm run start` (production mode), plus one pass in `npm run dev`. Use Mailpit for
the invite links. Use Playwright MCP if it connects; otherwise check by hand in Chrome.

0. On `main`: reproduce both bugs ("This invite has been used" right after accepting).
1. Membership: sign in as the invitee → open the link → Join. The button shows "Joining…" until a
   full reload; then the accepted card appears ("You accepted the invite to share the …
   membership."). "View your membership" shows the membership as partner. Reloading the invite URL
   shows the card again. Opening it as the owner or signed out shows "This invite has been used".
   Back after accepting skips the pre-accept view.
2. Trainer as a MEMBER: Accept → reload → card. `/account` shows Role: Trainer. Header and mobile
   nav have no stale state. Trainer as an ADMIN: card shows, Admin nav still present.
3. Error path: accept in tab A, then submit in tab B. "This invite has already been used." appears
   in the form's alert and a screen reader announces it.
4. JavaScript disabled: Join → the accepted card renders.
5. Focus after the reload starts at the top of the document. Leaving the invite page and returning
   does not move focus. No console errors and no flash of the "used" card.
6. The `auth-form-state` deferred step 4: an error message on the invite form, then leave and
   return → no stale message.

## 5. Implementation steps

1. `docs: plan invite accept fix` (this file).
2. Tests first: action, page and service tests (they fail on the current code).
3. Lookups, actions, accept forms, pages; CLAUDE.md; the `auth-form-state.md` pointer.
4. `/verify`, then the manual check, then `fix: show a confirmation after accepting an invite`
   after review.
