# Plan: Auth and invite form state survives navigation (fix)

Branch: `fix/auth-form-state`, from `main` at `f4096ab`.

Found in the staging smoke test: after signing up, going to Sign in or home and then clicking Join
again shows the old "Check your email" view with the previous address until a full reload. On a
shared computer that shows the previous person's email.

Researched against the Next.js 16.4.6 docs in `node_modules/next/dist/docs/`:
`02-guides/preserving-ui-state.md`, `05-config/01-next-config-js/cacheComponents.md`,
`04-functions/use-router.md` (`bfcacheId`).

## 1. The cause (confirmed)

`cacheComponents.md`, "Navigation with Activity":

> Rather than unmounting the previous route when you navigate away, Next.js sets the Activity mode
> to `"hidden"`. This means:
> - Component state is preserved when navigating between routes
> - When you navigate back, the previous route reappears with its state intact
> - Effects are cleaned up when a route is hidden, and recreated when it becomes visible again

`preserving-ui-state.md`:

> Activity keeps the DOM in the document (hidden with `display: none`), so both React state and DOM
> state are preserved: form drafts, … Next.js preserves up to 3 routes.

> Activity preserves form input values (text fields, selected options, checkbox states),
> submission results, and status messages across navigations. […] **When to reset it:** […] a form
> where stale success/error messages would be confusing in a new context.

> Activity preserves local component state (`useState`, DOM input values) across navigations,
> including authentication changes. […] A draft composed by one user shouldn't be visible to
> another.

So `/sign-up` stays mounted (hidden) after the user leaves it, `submittedEmail` keeps its value,
and clicking Join shows the same instance again. A full reload is the only thing that clears it
today. Signed-in flows are mostly safe because sign-in success and sign-out use `hardNavigate`
(`window.location.replace`), which drops all client state; the signed-out pages never reload.

## 2. Affected forms

| Form | State that survives | Personal data? |
|---|---|---|
| `(auth)/sign-up/sign-up-form.tsx` | `submittedEmail` ("Check your email" view with the address), `ResendVerification` status, typed name/email/password (uncontrolled DOM values) after a failed submit | **Yes**: address shown; typed values |
| `(auth)/sign-in/sign-in-form.tsx` | `unverifiedEmail` (verify notice + resend button bound to that address), `formError`, field errors, **typed email and password** in the DOM after a failed attempt | **Yes**: next visitor finds the previous email *and password* filled in |
| `(auth)/forgot-password/forgot-password-form.tsx` | `sent` view; typed email before submit | Typed email (sent view shows no address) |
| `(auth)/reset-password/reset-password-form.tsx` | `done` view, `formError`; typed passwords | Typed passwords; token is from the URL, not state |
| `(auth)/verify-email/verify-email-view.tsx` (`ResendForm`) | status message, typed email | Typed email |
| `(auth)/resend-verification.tsx` | status message (nested in sign-up and sign-in) | No (address is a prop; reset with its parent) |
| `invite/membership/[token]/accept-form.tsx`, `invite/trainer/[token]/accept-form.tsx` | `useActionState` result (accepted view or error) | No; URL-scoped token, server part re-renders on each visit. Stale message only |

Not affected: the server-rendered parts of the invite pages (`io()` + session read per request),
and admin/account forms (signed-in only; sign-out is a hard navigation). Out of scope here.

## 3. Fix

Two options that follow the docs (the third, `<Fragment key={router.bfcacheId}>`, is rejected: the
docs call it "a last resort" and it **restores** state on browser Back/Forward, so Back would still
show the previous person's address).

**A. Per-form reset in a `useLayoutEffect` cleanup** (the docs' "Resetting stale status messages"
pattern, plus the `form.reset()` callback ref for DOM values). Each form resets every `useState`
it has; invite forms need a `RESET` branch wrapped around their server action for
`useActionState`. Downsides: every form must list all its state and remember the DOM reset; a new
field is easy to miss; a request in flight when the route hides still resolves into the old
instance afterwards and sets `submittedEmail` again.

**B. (Chosen) One wrapper that remounts its subtree when the route is hidden.**
`src/components/reset-when-hidden.tsx` (client):

```tsx
export function ResetWhenHidden({ children }: { children: ReactNode }) {
  const [generation, setGeneration] = useState(0);
  useLayoutEffect(() => () => setGeneration((g) => g + 1), []);
  return <Fragment key={generation}>{children}</Fragment>;
}
```

It combines the docs' two recommendations: the `useLayoutEffect` cleanup ("runs synchronously
before the component is hidden, avoiding any flash of stale state") and keying ("key components …
to let React handle the reset"). Why B:
- One mechanism for all seven forms, no per-field lists: React state, nested `ResendVerification`
  state, and uncontrolled DOM input values (new DOM nodes) all reset together, so the hidden DOM
  no longer holds the address or password either.
- An in-flight request that resolves after the route was hidden calls `setState` on the old,
  removed instance, which React ignores. (Its side effect still happens, e.g. the account is
  created; sign-in success still `hardNavigate`s, as now.)

### Decisions

| # | Decision |
|---|---|
| 1 | **Option B**: one `ResetWhenHidden` wrapper, no per-form reset code. |
| 2 | **A half-typed form is cleared after leaving the page, on purpose.** The reset is unconditional, not only after a submit (unlike the docs' `shouldReset` ref): on a shared browser an unsubmitted email or password is as private as a submitted one (docs: "a draft composed by one user shouldn't be visible to another"). Cost: a half-typed sign-up is gone after a detour to Sign in. |
| 3 | **Placement: where the form is rendered, inside the page segment.** Not in `(auth)/layout.tsx`: the layout stays visible when moving between sibling auth pages, so it would never hide. The five auth `page.tsx` files wrap their form directly: `<Suspense><ResetWhenHidden><SignUpForm /></ResetWhenHidden></Suspense>` (forgot-password has no `<Suspense>`, as before: `<ResetWhenHidden><ForgotPasswordForm /></ResetWhenHidden>`). The two invite pages wrap `<AcceptInviteForm>` inside `InviteView` (same `page.tsx`), not the whole view, whose server parts re-render per request anyway. `ResendVerification` and `ResendForm` are reset with the form that renders them. No form component changes. |
| 4 | **Work on mount re-runs on remount; checked, harmless.** None of the wrapped forms has a `useEffect`/`useLayoutEffect`. `CardTitleHeading`'s effect focuses only when `focus` is true, which is false in every default view. `verify-email-view.tsx` does **not** verify a token: Better Auth's `GET /api/auth/verify-email` consumes it server-side and then redirects to `/verify-email?next=…` (`verificationCallbackURL`), and the page reads only `next` and `error`. Its only mount work is `authClient.useSession()`: the session atom is module-level (not reset by a remount), and subscribing again triggers a read-only `GET /get-session`, deduped within nanostores' `STORE_UNMOUNT_DELAY`. That already happens today on every re-show (Activity tears down the subscription when hidden), so the remount adds nothing. Pre-existing, not changed here: for a signed-out visitor that refetch sets `isPending` (data is null), which briefly shows "Checking your email…" on return. The invite accept forms run nothing on mount (`useActionState` with an idle initial state). |
| 5 | **Accepted trade-off: a request in flight when the route hides loses its visible result.** The removed instance's `setState` is ignored, so a user who submits sign-up (or forgot-password, verify-email resend) and leaves before the response comes back to a blank form, although the account was created or the email sent; submitting sign-up again then gets the existing-account error. A sign-in that succeeds after the user left still calls `hardNavigate(next)` from the removed instance and takes them to `next`, as it did before this change. Not handled (no navigation blocking while `pending`): the window is one request long, nothing is lost on the server, and the alternative, keeping the result across the hide, is exactly the state this fix removes. |
| 6 | **The invite accept forms are signed-in forms.** They render only for a signed-in user whose email matches the invite, and sign-out is a full reload, so the shared-browser argument doesn't apply to them; they are wrapped only so a stale accepted view or error doesn't come back. |

CLAUDE.md rules kept:
- `FormAlert`/`InlineStatus` live regions: no change inside a visible lifetime. The remount
  happens while hidden, so on return the regions are mounted empty before any new message.
- `focusTitle`: unchanged while visible (`CardTitleHeading` focuses when `focus` turns on). It also
  fixes a latent bug: today, re-showing a hidden success view re-runs that effect and pulls focus
  to the heading.
- Dev Strict Mode runs the cleanup once on mount, so children remount once in development only.

Docs: CLAUDE.md (component list: `ResetWhenHidden`; Conventions: the auth and invite pages wrap
their client form in it, and why), `docs/security.md` (client state on shared browsers).

## 4. Tests

With `renderMarkup` (no DOM; effects never run on the server):
- `src/components/reset-when-hidden.test.tsx`: renders its children unchanged (the `renderMarkup`
  tree with the wrapper equals the tree without it, so no extra element).
- A guard test (`tests/ui/reset-when-hidden-forms.test.ts`, source scan like `no-raw-styles`),
  matching decision 3's placement exactly:
  - an explicit list of (file that renders the form, form component): the five auth `page.tsx`
    files with `SignInForm`, `SignUpForm`, `ForgotPasswordForm`, `ResetPasswordForm`,
    `VerifyEmailView`, and the two invite `page.tsx` files with `AcceptInviteForm`. In each file
    the form must be the first child of a `<ResetWhenHidden>` (its props and later siblings may
    contain anything);
  - completeness: every client file (`"use client"`, with or without a semicolon) under
    `src/app/(auth)` and `src/app/invite` that uses `useState`, `useActionState` or `useReducer`,
    or renders a `<form>`, `<input>` or `InputField` (uncontrolled values need no hook to leak),
    must be the source of a listed form or on a short "rendered inside a listed form" list
    (`resend-verification.tsx`). A new auth or invite form fails the test until it is wrapped and
    listed.
- Existing `auth-forms.test.tsx` keeps passing; add a `renderMarkup(<SignUpPage />)` check that the
  form's fields still render through the wrapper.

Cannot be tested without a DOM (hide/show, effects, focus), so a manual check on
`npm run build` + `npm run start` (the bug is a production-mode one; also once in `npm run dev`):
1. Sign up with address A → "Check your email" → Back to sign in → Create an account: empty form,
   no address. Same via header home → Join, and via the browser Back button.
2. Sign-in with a wrong password → go to Join → back to Sign in: empty email and password, no error.
   Unverified account → verify notice → leave and return: notice gone.
3. Forgot password (sent view), reset password (done view), verify-email (status): leave and
   return shows the fresh form.
4. Invite accept with an error message → leave and return: no stale message.
5. DevTools Elements after step 1: the hidden route's DOM no longer contains address A.
6. Focus: the success heading still takes focus after submit; returning to a page does not move
   focus to its heading; a first error after returning is announced (screen reader or the
   accessibility tree).
7. No console errors or stale-content flash on return.

Driven with Playwright MCP where it can; screen reader checks in step 6 are by hand.

**Result (by hand in Chrome, `npm run build` + `npm run start`):** passed for sign-up (including
the browser Back button), the sign-in error, the unverified notice, forgot-password, the hidden
DOM, focus, and the console. **Deferred to the accessibility pass:** step 4 (invite accept) and
the screen reader part of step 6. Step 4 is now part of the manual check in
`docs/plans/invite-accept.md` (step 6 there).

## 5. Implementation steps

1. `docs: plan auth form state fix` (this file).
2. Tests first: wrapper test and the form guard (guard fails on `main`).
3. `reset-when-hidden.tsx`, the five auth `page.tsx` files, the two invite `page.tsx` files,
   CLAUDE.md, `docs/security.md`.
4. `/verify`, then the manual check, then
   `fix: reset auth and invite forms when their route is hidden` after review.
