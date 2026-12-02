# Plan: Deployment trade-offs (going live step 4)

Branch: `fix/deploy-tradeoffs`, from `main` at `cca923c` (PR #13 merged).

Researched against the Better Auth 1.7.27 source (`@better-auth/core/dist/utils/ip.mjs`, the
`ipAddress` options in `init-options.d.mts`, the rate limiter in
`better-auth/dist/api/rate-limiter/index.mjs`), Next.js 16.4.6 `base-server.js`, the Vercel docs
("Request headers", "System environment variables", read 2026-12-01) and `npm audit` on 2026-12-01.

## Goal

Close three trade-offs before staging goes live:

1. No URL the app builds contains the invited person's email address.
2. One validated source of truth for the client IP, shared by our own helpers and Better Auth, that
   reads the header Vercel controls in production and can never silently trust a client-supplied
   header there.
3. A recorded `npm audit` result, with no dependency changes in this PR.

## Findings that shape the decisions

- **Better Auth already distrusts multi-value headers.** `getIPFromHeader` without
  `trustedProxies` returns null unless the header holds exactly one valid address (zod
  `ipv4`/`ipv6`). Then it normalizes: IPv4-mapped IPv6 becomes IPv4, IPv6 is masked to `/64`
  (`ipv6Subnet` defaults to 64). When there's no IP, it falls back to `127.0.0.1` in development and
  test. In production it returns null, and the rate limiter puts every such request into one shared
  `no-trusted-ip` bucket per path (logging a warning once). Our `getRequestIp()` takes the *first*
  `x-forwarded-for` value. So today the two already disagree on `a, b`: Better Auth sees no IP, and
  we see `a`, which the client can spoof.
- **Vercel:** `x-vercel-forwarded-for` "is identical to the `x-forwarded-for` header. However,
  `x-forwarded-for` could be overwritten if you're using a proxy on top of Vercel." The docs don't
  say it's a list; it is one public client IP.
- **`VERCEL=1`** is a system env var, available "both build and runtime". It depends on the
  project's "expose system environment variables" setting (on by default). So it can't be the only
  guard.
- **Next.js** (`base-server.js`) sets `x-forwarded-for ??= socket.remoteAddress`. So `next dev` and
  `next start` locally always have a single-value header (`::1` / `::ffff:127.0.0.1`).
- **`node:net` `isIP`** accepts zone ids (`fe80::1%eth0` → 6); zod's `ipv6` (Better Auth) doesn't.
  It rejects leading zeros, ports, brackets and padding.
- **`getIP` is a public export of `better-auth/api`** in 1.7.27 (the package's `./api` entry, typed
  in `dist/api/index.d.mts`); `server.ts` already imports it from there.

## Decisions

| # | Decision |
|---|---|
| 1 | **Option (a): drop the prefill.** The invite page already says "Use `<email>` so the invite can be matched to your account" and shows the address in its description; the sign-in and sign-up pages show nothing extra. Option (b) isn't cheap enough. The auth forms are client components reading `useSearchParams`, so (b) needs a server component that parses `next`, a public token lookup behind `<Suspense>` + `io()` on every invite-bound sign-in/sign-up render, and a skeleton where the form now renders at once. It also adds a second public surface that shows the invited email for a token. Token probing isn't a real risk (256-bit tokens), but it's one more unlimited DB read per page view. And the trainer invite has no prefill, so (a) makes both invites behave the same. The UX cost is one typed address, helped by `autoComplete="email"`. A generic hint on the auth pages when `next` is an invite path ("use the address the invite was sent to") was considered and left out. The invite page already says it, with the actual address. |
| 2 | **`authPageHref(path, next)` loses its `email` parameter; `prefillEmail` is deleted.** `redirect.ts` no longer imports `emailSchema`. The auth forms stop reading `email` and stop passing it in their cross links. Old links with `?email=` still work because nothing reads the param. The trainer invite page and the sign-up "Back to sign in" link switch from hand-built `/sign-in?next=…` strings to `authPageHref`, so every auth link is built in one place. |
| 3 | **One module owns the client IP: `src/lib/client-ip.ts` (server-only, no `next/headers`).** It exports `CLIENT_IP_HEADER` (from `env`) and `clientIpFromHeaders(headers, header = CLIENT_IP_HEADER)`. `src/lib/request-ip.ts` calls it with `await headers()`, and `src/lib/auth/server.ts` sets `advanced.ipAddress.ipAddressHeaders: [CLIENT_IP_HEADER]`. It's a separate file from `request-ip.ts` because three action tests `vi.mock("@/lib/request-ip")` with only the two getters. A `CLIENT_IP_HEADER` export there would be missing from those mocks the moment anything imports the auth server through it. |
| 4 | **Parsing matches Better Auth's rule, plus `isIP`.** The header value is split on `,`, then trimmed, and empty entries are dropped. Exactly one entry is required (two or more → null, as Better Auth does). It must contain no `%` (zone ids, which Better Auth rejects), and `isIP(value) !== 0`; anything else → null. We return the address as sent, without `/64` masking: audit hashes keep the full address. Both sides agree on the *source* and on *whether* there is an IP. Better Auth's `/64` keying is its own rate-limit granularity. A test pins the agreement against Better Auth's real `getIP` (step 2). |
| 5 | **The header is chosen in `src/lib/env.ts`, by two new variables.** `CLIENT_IP_HEADER` (optional enum `x-forwarded-for` \| `x-vercel-forwarded-for`) and `VERCEL` (optional string, read only for this). Resolution: (1) In production, `VERCEL=1` → default `x-vercel-forwarded-for`, and an explicit `x-forwarded-for` is refused. Only in production: `vercel env pull` writes `VERCEL="1"` into `.env.local`, and `next dev` sets only `x-forwarded-for`. (2) Otherwise in production, `CLIENT_IP_HEADER` is required, with no default. (3) Otherwise (development, test) the default is `x-forwarded-for`. Why: on Vercel it needs no configuration and can't be set wrong. A production server off Vercel (or on Vercel with system env vars hidden) refuses to start until someone names the header on purpose, so it never silently trusts a client header. Dev, tests and CI's test job stay as they are. `x-vercel-forwarded-for` off Vercel is client-supplied too, but choosing it there takes an explicit setting, which the doc comment warns about. |
| 6 | **`npm run build` off Vercel needs `CLIENT_IP_HEADER=x-forwarded-for`.** The build runs with `NODE_ENV=production`, so it must be set in the CI workflow `env:` and in `.env.example` (and so in the owner's local `.env`), like `EMAIL_TRANSPORT=smtp`. Locally, `next start` gets a single-value `x-forwarded-for` from Next itself. |
| 7 | **IPv6 subnet handling.** Better Auth needs nothing: `ipv6Subnet` defaults to 64, and with the shared header its per-IP limits and the per-email `signIn` identifier (built from `getIP`) already collapse `/64`. `trustedProxies` stays unset (Vercel's header is single-value). Only our trial limiter (`trialStartIp`) keys on the full IPv6 address, so a client could rotate inside its `/64`. **Out of scope:** the trial also needs a verified account and has a per-user limit, and `/64` masking without Better Auth's non-exported `normalizeIP` is new address math. Recorded as a follow-up. |
| 8 | **The rules in the `request-ip.ts` doc comment stay** (raw IP only for the trial rate-limit identifier; never stored, audited or logged; audit rows take `getRequestIpHash()`). They gain one line naming `client-ip.ts` as the source. |
| 9 | **npm audit (2026-12-01): 4 advisories (1 critical, 3 high), no change in this PR.** None of them reaches the running app's code (see the table). `cross-spawn` gets its own lockfile-only PR after this one merges; `effect` waits for a Prisma release (see Out of scope). |

### npm audit result

`npm audit` and `npm audit --omit=dev` print the same report. `prisma` is a devDependency, but
`@prisma/client` declares it as an optional peer, so `--omit=dev` keeps it.

| Package | Severity | Path | Reaches production runtime? | Fix |
|---|---|---|---|---|
| `cross-spawn` 7.0.6 ([GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), command injection when spawning batch files on Windows) | critical | `eslint` → `cross-spawn`; `prisma` → `@prisma/dev` → `foreground-child` → `cross-spawn` | No: lint and the Prisma CLI's dev server, never bundled. The bug is Windows-only and the dev machine is Windows, but it needs attacker-controlled command arguments; we only run our own trusted scripts | `npm audit fix`: lockfile-only bump to 7.1.x (both parents allow `^7.0.6`) |
| `effect` 3.20.0 ([GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw), ReDoS in `Schema.TemplateLiteral`) | high | `prisma` → `@prisma/config` (pins `effect` exactly `3.20.0`) | No: Prisma CLI config loading on our own trusted config; not in the app bundle | Only by changing Prisma: npm's suggested `--force` downgrades to `prisma@6.12.0` (rejected); a future Prisma 7.x with a newer `effect`, or an npm `overrides` entry |
| `@prisma/config` 7.10.1, `prisma` 7.10.1 | high (×2) | via `effect` | No (as above) | Same as `effect` |

## Steps

Each step is one conversation, ends with `/verify`, and stops before committing.

### Step 1: Invite email out of URLs (`fix: keep invite emails out of auth URLs`)

- `src/lib/auth/redirect.ts`: delete `prefillEmail`. `authPageHref(path, next)` gets no email
  parameter. Drop the `emailSchema` import.
- `src/app/(auth)/sign-in/sign-in-form.tsx`, `sign-up-form.tsx`: remove `invitedEmail`, the
  `defaultValue` on the email inputs and the email in the cross links. The sign-up "Back to sign in"
  uses `authPageHref("/sign-in", next)`.
- `src/app/invite/membership/[token]/page.tsx`: three `authPageHref` calls without
  `invite.email` (the text "Use … so the invite can be matched" stays).
- `src/app/invite/trainer/[token]/page.tsx`: the three hand-built auth links use `authPageHref`.

Tests:
- `redirect.test.ts`: remove the `prefillEmail` block and the two email cases. `authPageHref`
  returns only `next` (search param keys are exactly `["next"]`) and encodes `next`.
- New `src/app/(auth)/auth-forms.test.tsx` (`renderMarkup`, `next/navigation` mocked with
  `?next=/invite/membership/abc&email=pat@example.test`). For both forms: the email input has no
  `value` attribute, and no `href` in the markup contains `@` or `email=`.
- New `src/app/invite/membership/[token]/page.test.tsx` (`renderServerMarkup`, session mocked
  signed out, invite from `createOwnedMembership` + `createMembershipInvite` with a known token).
  The two links are exactly `/sign-in?next=%2Finvite%2Fmembership%2F<token>` and the `/sign-up`
  equivalent; no `href` contains `@`; the matching hint still shows the address.

### Step 2: Client IP (`fix: read the client IP from one validated header`)

- `src/lib/env.ts`: `CLIENT_IP_HEADER` and `VERCEL`, with resolution as in decision 5 (refinements
  plus a transform, so `env.CLIENT_IP_HEADER` is always set).
- New `src/lib/client-ip.ts` (decisions 3 and 4).
- `src/lib/request-ip.ts`: `getRequestIp()` → `clientIpFromHeaders(await headers())`. Update the
  doc comments (decision 8).
- `src/lib/auth/server.ts`: `ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] }`.
- `.env.example`: `CLIENT_IP_HEADER=x-forwarded-for`, with a comment (required for production
  builds off Vercel, leave unset on Vercel, never `x-forwarded-for` there).
- `.github/workflows/ci.yml`: workflow `env:` gets `CLIENT_IP_HEADER: x-forwarded-for` (the
  service `env:` copies hold only service values, so they don't change).

Tests:
- `src/lib/env.test.ts`: default `x-forwarded-for` in development and test, also with `VERCEL=1`;
  in production `VERCEL=1` → `x-vercel-forwarded-for` (with and without an explicit value) and
  `VERCEL=1` plus `x-forwarded-for` refused; production without `VERCEL` and without the variable refused, with an explicit value
  accepted; an unknown header name refused. Minimal change to existing tests: the production cases
  in "rejects the console transport and plain http in production" that expect success get
  `CLIENT_IP_HEADER: "x-forwarded-for"`, because production now requires it.
- New `src/lib/client-ip.test.ts`:
  - with `x-vercel-forwarded-for` as the source, a spoofed `x-forwarded-for` is ignored, and a
    request with only `x-forwarded-for` → null;
  - IPv4, IPv6 and a trimmed value are returned;
  - multiple values (`a, b`), empty, blank, `unknown`, port, brackets, zone id, leading zeros →
    null;
  - **agreement**: for every fixture and both headers, Better Auth's `getIP` (a public export of
    `better-auth/api` in 1.7.27, already imported by `server.ts`; never an internal dist path),
    with options `{ advanced: { ipAddress: { ipAddressHeaders: [header] } } }`, finds an address
    exactly when `clientIpFromHeaders` does (its test-mode fallback `127.0.0.1` counts as none; no
    fixture uses `127.0.0.1`).
- `src/lib/request-ip.test.ts`: "returns the first address" becomes "multiple values → null"; the
  other cases stay.
- `src/lib/auth/auth.test.ts`: one assertion that `auth.options.advanced.ipAddress.ipAddressHeaders`
  equals `[CLIENT_IP_HEADER]`. The existing per-IP tests and `bootstrap-admin.test.ts` keep sending
  one random `x-forwarded-for` value and pass unchanged. The action tests that mock
  `@/lib/request-ip` don't change.
- Locally, `npm run build` (after adding the variable to `.env`) checks the production rule.

### Step 3: Audit record and docs (`docs: record deployment trade-offs`)

- Re-run both `npm audit` commands. If the result changed, update the table above.
- Docs (below). No code changes.

## Docs to update (step 3)

- `docs/spec.md`, Couples invite: replace the `email=` "Accepted for now" bullet with "The invite
  page shows the invited email; its sign-in and sign-up links carry only `next`, never the email."
  Going live step 4: mark it done, with one line on the audit (4 advisories, none in the production
  runtime; `cross-spawn` fixed by lockfile in `chore/audit-fix`, `effect` waits for a Prisma
  release).
- `CLAUDE.md`: the `getRequestIp()` bullet names `client-ip.ts`, `CLIENT_IP_HEADER` and how
  it's chosen (decision 5), and says Better Auth reads the same header. The Testing note on random
  `x-forwarded-for` stays true; add "(the header outside Vercel)". The local CI reproduction note:
  `.env` also needs `CLIENT_IP_HEADER=x-forwarded-for` for `npm run build`.
- `docs/plans/auth.md` (line on `ipAddressHeaders`) and `docs/plans/memberships-ui.md`
  (decision 11, "first `x-forwarded-for` address"): add a one-line "superseded by
  `deploy-tradeoffs.md`" note instead of rewriting history.
- `.env.example` and `ci.yml` are already done in step 2.

## Verification

- Steps 1 and 2: `/verify` (tsc, lint, tests). Step 2 also runs `npm run build` locally.
- By hand (step 1, `npm run dev` + Playwright MCP): open a membership invite link signed out, follow
  "Create an account" and "Sign in". The URLs carry only `next`, the email field is empty, and an
  old `…&email=x@y.test` link opens with an empty field.
- Step 2 on Vercel itself is checked in the staging deploy (going live step 5). With
  `x-forwarded-for: 1.2.3.4` sent by hand, rate limiting still keys on the real address.

## Out of scope

- Staging deploy, security headers, Sentry, the domain.
- **Separate PR `chore/audit-fix`, approved, right after this PR merges:** `npm audit fix` (no
  `--force`), a lockfile-only `cross-spawn` bump to 7.1.x.
- **`effect` / Prisma: decided to wait** for a Prisma 7.x that moves off `effect` 3.20.0 (the
  upgrade needs the owner's approval). No `overrides` pin: it doesn't reach the app.
- **Admin search URLs** (`/admin/members?q=`, `/admin/users?q=`) are GET forms. An email an admin
  types ends up in the URL and the access logs. That's admin-entered, not built from stored data,
  and bookmarkable or paginated search depends on it. Decided in `docs/security.md` (Decisions):
  `?q=` stays in the URL.
- Invite tokens in URLs (`/invite/…/<token>`, and in `next` on the auth pages). That's inherent to
  emailed links: single use, stored hashed, valid 7 days, and the invite pages send `no-referrer`.
- `/64` masking for the trial IP limit (decision 7).
- A sign-in hint for invite-bound visits (decision 1).
