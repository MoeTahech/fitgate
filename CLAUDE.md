# RackLane

The product name lives in `APP_NAME`; the repository, the npm package name and the lowercase `fitgate` internal ids (cookie prefix, keyedHash prefix, lock keys, DB names) keep the old name on purpose.

Gym management web app: memberships + billing, QR check-in with live occupancy,
class booking with waitlists. Goal: production-quality, deployed, portfolio piece.
Full spec: docs/spec.md (read it before planning a new feature).

## Next.js version warning
Per [AGENTS.md](AGENTS.md): this is Next.js 16.4.6 / React 19.3 with breaking
changes versus common training data. Before writing Next.js code, read the
relevant guide in `node_modules/next/dist/docs/` and heed deprecation notices.
Leave the AGENTS.md block in place (auto-written by `next dev`).

## Environment
- Windows + PowerShell. Use PowerShell syntax, not bash (no `rm -rf`, `export`).
- Package manager: npm.
- Windows PowerShell 5.1 reads UTF-8 files without a BOM as ANSI, so
  `Get-Content`/`Set-Content` round-trips corrupt non-ASCII text (e.g. `…`).
  Edit files with editor tools, not PowerShell read/write.
- Edit files only with the Edit/Write tools, never with Python or shell one-liners.
- Line endings: `.gitattributes` (`* text=auto eol=lf`) keeps LF in the repository and in
  checkouts on every OS, so Windows shows no LF/CRLF warnings. Don't set per-file `eol`
  overrides.
- Node: `engines.node` in `package.json` (`24.x`) is the one source of truth. CI's
  `actions/setup-node` and Vercel both read it; there is no `.nvmrc`.

## Stack
- Next.js (App Router, `src/` dir) + TypeScript strict + Tailwind v4
- PostgreSQL 17 (local: Docker on host port 5433; prod: Neon, must be PG 17)
- Prisma 7.10.1 pinned (npm `latest` tag points to an 8.x RC; do not upgrade
  without asking). Driver adapter `@prisma/adapter-pg`.
- Better Auth 1.7.27 (email/password, `@better-auth/prisma-adapter`; no admin
  plugin). Roles MEMBER, TRAINER, ADMIN in `users.role`. CLI only via
  `npx auth@1.7.27`, not installed.
- Zod 4 for validation. Vitest 5 for tests.
- Redis via `@upstash/redis` (prod: Upstash; local: `redis` + `srh` REST proxy
  in compose). Rate limiter is our own Lua script, not `@upstash/ratelimit`
  (its scripts use an Upstash-only flag that local Redis rejects).
- Hosting (staging): Vercel Hobby, functions in `fra1`; Neon Postgres 17 and Upstash in AWS
  `eu-central-1`; Resend over SMTP in test mode. Setup, smoke test, backups and rollback:
  `docs/deploy.md` (plan in `docs/plans/staging-deploy.md`).
- Email via nodemailer: Mailpit locally (`EMAIL_TRANSPORT=smtp`) or `console`; Resend SMTP
  on Vercel (`SMTP_USER`/`SMTP_PASSWORD`, both or neither; required in production unless
  `SMTP_HOST` is loopback, so CI and local builds use Mailpit without them). Ports 465 and
  2465 are implicit TLS; any other port to a non-loopback host requires STARTTLS. The sender is `{ name: APP_NAME, address:
  env.EMAIL_FROM_ADDRESS }` (a bare address, `z.email()`), passed to nodemailer as an address
  object; never put a display name in env.
- UI: shadcn/ui (`base-nova` style, `components.json`) on Base UI (`@base-ui/react`),
  `class-variance-authority`, `lucide-react` icons, `tw-animate-css`. Class merging via
  `cn` from `@/lib/utils` (re-exports the `cn` package; never import `cn` directly). The
  shadcn CLI only via `npx shadcn@4.23.0`, not installed; the state variants its
  `tailwind.css` would add are copied into `globals.css`.
- Playwright MCP server for driving the app in a browser: project-scoped in `.mcp.json`,
  `npx -y @playwright/mcp@<exact version>` (not an npm dependency; bump the pin by hand).
  A new or changed project MCP server needs a one-time approval in `/mcp` after a window
  reload before its tools connect. It uses the installed Chrome. No Playwright Test, no E2E yet.
- Planned, not installed yet: Stripe (test mode only).

## Commands
- `npm run dev` / `npm run build` / `npm run start`
- `npm run build:vercel` is Vercel's build command (`vercel.json`): `next build`, then
  `prisma migrate deploy` against `DIRECT_URL`. It refuses to run unless `VERCEL=1` and
  `VERCEL_ENV=production`, and refuses a pooled `DIRECT_URL`; never run it locally.
- `npm run lint` (ESLint 9 flat config in `eslint.config.mjs`)
- `npx shadcn@4.23.0 add <item>` add a UI primitive to `src/components/ui/`; then switch
  its `cn` import to `@/lib/utils` and adjust it to our tokens.
- `npx tsc --noEmit` type check. Route types (`PageProps`, `LayoutProps`) are
  generated: after adding or renaming routes run `npx next typegen` first.
- `docker compose up -d` start local services (Postgres, Redis + SRH REST proxy
  on 8079, Mailpit SMTP 1025 / UI http://localhost:8025); `docker compose ps` status
- `npm run db:migrate` (`prisma migrate dev`), `npm run db:deploy` (prod migrations)
- `npm run db:seed` seed plans, gym settings, opening hours (create-only, safe to re-run)
- `npm run db:studio`; `npx prisma generate` (also runs on `postinstall`; Prisma 7
  `migrate dev` does not run it, so run it after schema changes)
- `/verify` (project skill in `.claude/skills/verify/`): tsc, lint, tests in order;
  stops at the first failure.
- `/migration` (project skill in `.claude/skills/migration/`): the full schema
  change workflow (create-only, raw SQL, drift check, generate, constraint tests).
- `npm test` (`vitest run`) / `npm run test:watch`. Needs Docker running and
  `TEST_DATABASE_URL` (database name must end in `_test`).
- `npm run auth:create-admin` create the first admin (only while none exists);
  prompts, or reads `ADMIN_NAME`/`ADMIN_EMAIL`/`ADMIN_PASSWORD`. Scripts that
  import server code run with `tsx --conditions=react-server --env-file-if-exists=.env`.
- CI (`.github/workflows/ci.yml`, plan in `docs/plans/ci.md`) runs on every PR to `main` and
  on pushes to `main`, with no secrets. Jobs `check` (`npm ci`, `next typegen`, type check, lint,
  build; no services) and `test` (Postgres 17, Redis + SRH, Mailpit service containers; then
  `prisma migrate deploy` on an empty scratch database, the drift check with `--exit-code`, the
  seed, and `npm test`) run in parallel; `ci-passed` ("CI passed") fails unless both succeed and
  is the one required status check in branch protection. Reproduce it locally in PowerShell.
  The scratch database is `fitgate_scratch` on the compose Postgres: `<port>` is `POSTGRES_PORT`
  from `.env` (default 5433); take it, the user and the password from `.env` without printing
  them. `loadEnvFile` and `--env-file` never override variables already set, so these win over
  `.env`. `npm run build` runs with `NODE_ENV=production`, so `.env` must pass the production env
  rules: `EMAIL_TRANSPORT=smtp` (`console` is refused) and `CLIENT_IP_HEADER=x-forwarded-for`
  (required in production off Vercel). The migration checks match CI's empty
  database only on a fresh `fitgate_scratch` (`migrate deploy` creates it): on one kept from an
  earlier run it applies only new migrations and the seed changes nothing, so drop it first (the
  separate command below). Each step runs only if the previous one exited 0 (PowerShell 5.1 has
  no `&&`), so the last output shows the failure:
  ```powershell
  docker compose up -d
  if ($LASTEXITCODE -eq 0) { npx next typegen }
  if ($LASTEXITCODE -eq 0) { npx tsc --noEmit }
  if ($LASTEXITCODE -eq 0) { npm run lint }
  if ($LASTEXITCODE -eq 0) { npm run build }
  $env:DATABASE_URL = "postgresql://<user>:<password>@localhost:<port>/fitgate_scratch"
  $env:DIRECT_URL = $env:DATABASE_URL
  if ($LASTEXITCODE -eq 0) { npx prisma migrate deploy }
  if ($LASTEXITCODE -eq 0) { npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script --exit-code }
  if ($LASTEXITCODE -eq 0) { npm run db:seed }
  Remove-Item Env:DATABASE_URL, Env:DIRECT_URL
  if ($LASTEXITCODE -eq 0) { npm test }
  if ($LASTEXITCODE -ne 0) { Write-Error "Stopped: exit code $LASTEXITCODE" }
  ```
  Dropping the scratch database (before a run, for a fresh one, or afterwards) is destructive
  and separate:
  `docker compose exec postgres psql -U <user> -d <POSTGRES_DB> -c "DROP DATABASE IF EXISTS fitgate_scratch"`.

## Testing
- Vitest, config in `vitest.config.mts`. Tests are colocated as `src/**/*.test.ts(x)`
  and `scripts/**/*.test.ts` (e.g. `scripts/vercel-build.test.ts`); shared setup and helpers live
  in `tests/`.
- Component tests (`.test.tsx`, Node environment, no DOM) render with `renderMarkup` from
  `tests/support/markup.ts` (`renderToStaticMarkup` + a small parser) and assert structure and
  attributes with `find`/`findAll`/`byTag`/`byAttr`/`textOf`/`classesOf`. Behaviour that needs
  a browser (focus, events) is checked by hand. Async server components: `renderMarkup` doesn't
  wait (a pending one shows its `<Suspense>` fallback), so on a route tree it gives the
  prerendered shell; `renderServerMarkup` awaits every boundary and rejects with the first error
  React reports, e.g. a `notFound()`/`redirect()` digest (see `src/app/admin/layout.test.tsx`).
- Global setup runs `prisma migrate deploy` against `TEST_DATABASE_URL` (creating
  the database if missing); workers get it as `DATABASE_URL`. Test files run
  sequentially and all tables are truncated before each file.
- `server-only` is aliased to its empty module so server code can be imported.
- Integration tests hit real local services: Redis through SRH (use a unique key
  prefix) and Mailpit (`tests/support/mailpit.ts`). Requests to Better Auth go
  through the route handler with a random `x-forwarded-for` (the header outside Vercel) so per-IP
  limits don't collide across runs. Factories in `tests/support/factories.ts` (plan presets, e.g.
  `createThreeMonthPlan` (30 freeze days) and `createYearlyPlan` (60); `createPlan` defaults to
  `maxFreezeDaysPerYear: 0`, so freeze tests use one of those; `createFreeze` takes a `category`,
  default `OTHER`; `createOwnedMembership`); `expectMembershipError` in `tests/support/membership-errors.ts`.
- Tests never reach the internet: `tests/setup.ts` installs the `fetch` guard from
  `tests/support/outbound-fetch.ts`. Only the hostnames `localhost`, `127.0.0.1` and `[::1]` pass
  through, on any port (SRH, Mailpit); any other host throws `Outbound request to <host> blocked
  in tests`. Requests to `api.pwnedpasswords.com` are answered by a fake that defaults to "clean"
  and is reset after each test; steer it with the `pwned` helpers (`breached`, `malformed`,
  `unavailable`, `requests`, `reset`). The guard covers `fetch` only, not `node:http`/`https` or
  raw sockets, so new code that reaches the network another way needs its own stub.
- CI runs the same suite with fixed throwaway env values (workflow-level `env:` in `ci.yml`,
  none of them secrets) and service containers published on `localhost`: Postgres 5432 (compose
  uses 5433 on the host only), SRH 8079, Mailpit SMTP 1025 / UI 8025. Tests must not assume
  5433, and the Mailpit helpers honour `MAILPIT_UI_PORT`. Service `env:` values in the workflow
  are literal copies of the workflow `env:`; keep them in step.
- Time-dependent tests fake only `Date`: `vi.useFakeTimers({ toFake: ["Date"] })` +
  `vi.setSystemTime(...)`, restored with `vi.useRealTimers()` in `afterEach`.
- Code that calls `requireUser`/`requireRole` is tested by mocking `@/lib/auth/session` with the
  real guards over a hoisted user: `vi.mock("@/lib/auth/session", async () => (await
  import("@/lib/auth/guards")).createGuards(async () => session.user))`, with `session` from
  `vi.hoisted` and reset in `afterEach` (see `memberships/queries.test.ts`). `requirePageUser`
  comes from `createGuards` too, so the mock covers page guards (`src/app/admin/admin-pages.test.tsx`).
- Server action tests (`actions.test.ts` beside `actions.ts`) call the real action on the test
  database. Same session mock, but spread the guards module too (`{ ...guards,
  ...guards.createGuards(...) }`) so `isAuthError` stays; mock `next/cache` (`refresh: vi.fn()`)
  and `@/lib/request-ip` (`getRequestIp`, `getRequestIpHash`). Build the FormData with the
  form's field names (dialog fields too) and check every action is refused for the wrong roles
  and changes nothing (see `src/app/admin/memberships/actions.test.ts`).

## Architecture
- `next.config.ts` enables `cacheComponents` and `partialPrefetching`; consult
  the bundled docs before writing data fetching or caching code.
- Security headers: `src/lib/security-headers.ts` (pure, imported relatively by `next.config.ts`,
  which loads in plain Node: no `server-only`, `env.ts` or `@/` imports there) builds the
  `headers()` rules: a static CSP (no nonces: they would make every page dynamic; `script-src`
  has `'unsafe-inline'`, plus `'unsafe-eval'` only in `next dev`), HSTS without preload,
  `X-Frame-Options`, `nosniff`, `Referrer-Policy` (`no-referrer` on invite and reset pages),
  `Permissions-Policy`, and `X-Robots-Tag: noindex` unless `ALLOW_INDEXING=true`. A new external
  origin (scripts, images, `fetch` from the browser) needs a CSP change. `src/instrumentation-client.ts`
  sets Zod `jitless` so its `Function("")` probe doesn't trip the CSP in production.
- Tailwind v4 runs through a Turbopack rule; imported via `@import "tailwindcss"`
  in `src/app/globals.css`.
- Path alias: `@/*` -> `src/*`.
- The app name lives only in `APP_NAME` (`src/lib/brand.ts`, client-safe), guarded by
  `tests/ui/app-name.test.ts`, which fails when APP_NAME's current value appears (case-sensitive) in
  any `.ts`/`.tsx` under `src/` or `tests/` outside `brand.ts` and `src/generated`, so a rename is
  a one-line edit in `brand.ts`. Lowercase `fitgate` internal identifiers (cookie prefix, keyedHash
  prefix, lock keys, DB names) are not the brand and must not follow a rename. The guard scans only
  `.ts`/`.tsx` under `src/` and `tests/`, and `GymSettings.name` (seeded in `prisma/seed.ts`) is
  the gym's name, not the product name, so it does not follow a rename.
- Business logic goes in `src/lib/services/`; route handlers stay thin.
- Audit rows: `audit(tx, entry)` from `src/lib/services/audit.ts`, always with the
  transaction of the change.
- Memberships: `src/lib/services/memberships/`. `rules.ts` pure rules (usability, overdue,
  periods, `freezeDisplayStatus`, `remainingUsableDays`, and `openBaseReplacement`: decision 13's
  supersede/switch/conflict outcome, shared by `resolveOpenBase` and the record-payment read
  model). Period ends are end-of-day: `periodEndOn(lastDay, clock)` is the closing time of a local
  day (the start of the next day when closed), `periodLastDay(end, tz)` the local day of `end - 1 ms`
  (a midnight end maps to the day before). `computePeriod`, `extendPeriod` and `shiftPeriodEnd(end,
  days, clock)` (negative `days` moves back) all go through them: extensions and freeze shifts move
  whole days from `periodLastDay`, never by milliseconds. Freeze cap helpers: `freezeLocalDays`,
  `freezeCapWindowStart`, `freezeDaysInWindow`, `freezeDaysLeft`. `partnerAvailableFrom` and
  `PARTNER_CHANGE_COOLDOWN_DAYS` (15) give the partner cooldown. `internal.ts` shared transaction helpers for the membership services only
  (`lockUsers`/`lockMembership`, `requireActiveAdmin`, `authorizeOwnerOrAdmin`, `getGymClock`,
  overdue cleanup and `endIfOverdue`, `endMembership`, `resolveOpenBase`, `consumeRateLimit`); `errors.ts` `MembershipError(code, details?)` and
  `toMembershipError`, which maps backstop unique-index violations to domain codes;
  `schemas.ts` shared Zod schemas (`noteSchema`/`reasonSchema`: trimmed, max 500, no email
  or URL; `referenceSchema`, `manualPaymentMethodSchema`); `manual.ts` manual create/extend;
  `corrections.ts` void and manual refund of manual payments (`correctionOptions` reports which
  corrections a payment accepts); `freezes.ts` request, approve,
  reject, cancel (a request needs a `category`, never stored in audit details; the plan's
  `maxFreezeDaysPerYear` is the cap: 0 is `FREEZE_NOT_ON_PLAN`, and approved plus completed freeze
  days in the 12 months ending on the new freeze's last day plus the new ones over it is
  `FREEZE_LIMIT_REACHED { daysLeft, capDays }`, both checked at request and again at approval;
  approval shifts the period end and valid payment periods; cancel undoes it);
  `trials.ts` `startTrial` (rate limited per user and IP before its transaction) and the
  read-only `trialEligibility`, which share one check and report the same codes; `invites.ts`
  couples invites (create/resend share the `membershipInvite` limit; send the email with
  `sendMembershipInvite` after commit; create, resend and accept refuse a membership still in its
  partner cooldown with `PARTNER_COOLDOWN { availableFrom }`, and an accept refusal leaves the invite
  pending), accept, remove partner, leave, and the public
  `findMembershipInviteByToken` for `/invite/membership/[token]`. Accept failures that record a
  change (invite found expired, overdue membership ended) commit it, then throw.
  `queries.ts` read models for pages: member (`getMyMemberships`, `getMyTrialEligibility`,
  `listJoinablePlans`) and admin (`listMembers`, `getMemberDetail`, `listMemberships`,
  `listPendingFreezes`, `getMembershipDetail`, `listPayments`). Each calls `requireUser`/
  `requireRole("ADMIN")` first, works out display status from stored dates via the rules (SQL
  status filters mirror `effectiveStatus`), never writes, and returns the gym `timeZone`.
  `getPaymentCurrency(paymentId)` (admin) gives the refund action a payment's currency; the form
  never sends it. The member read model reports `freezeRequest` (`available` with `daysLeft`, a
  lower bound, and `capDays`; `not_on_plan`; `no_days_left`), `partnerAvailableFrom` (null when the
  cooldown outlasts the period: `partnerCooldownOutlastsPeriod`) and `canInvite`; a freeze's `category` is null for a partner.
- Membership pages: member `/account/membership` and admin `/admin/members[/[userId]]`,
  `/admin/memberships[/[id]]`, `/admin/payments`. A page's data component sits in a sibling file
  (`members-list.tsx`, …) because `page.tsx` may only export what Next allows. `admin/layout.tsx`
  gates the whole admin area: inside its `<Suspense>` (neutral `AdminAreaFallback`), `AdminArea`
  (`admin-area.tsx`) awaits `requirePageUser(ADMIN_HOME, "ADMIN")` and only then renders the
  sidebar and the page, so no admin markup (headings, `<main>`, skeletons) is in the prerendered
  HTML shell. New admin pages get this from the layout. Accepted gaps (decision 10 in
  `docs/plans/memberships-ui.md`): the `metadata` title, and the static headers in the list pages'
  prefetch segments. An admin data component still first calls
  `requirePageUser(returnTo, "ADMIN")` (built in `createGuards`, re-exported by `session.ts`;
  keeps the exact sign-in return path), then a read model that checks the role again.
  Non-admins get the not-found UI with status 200 + `noindex`: Cache Components sends the shell
  with a 200 before any check, and a 404 status would need a DB session read in Proxy (deferred).
  In dev, non-admin visits to admin pages show a "could not validate instant" overlay; expected,
  because the layout calls `notFound()`.
- Membership server actions: `actions.ts` beside the pages, each `(previous, formData) =>
  ActionResult` over `runMembershipAction` (`src/lib/membership-actions.ts`, server-only). It checks
  the actor (`audience: "admin"` means `requireRole("ADMIN")`), parses the FormData with Zod,
  calls the service with `ipHash`, maps errors to copy, and `refresh()`es on success. `schema` may
  be a function, built after the admin check from server-side data (the refund schema uses
  `getPaymentCurrency`). An error on a field not in `visibleFields` (a stale id) becomes the
  message; `refreshOnError` refreshes a stale page. Invite emails go out after commit.
- `src/lib/memberships-ui/` (client-safe): `labels.ts` (incl. `FREEZE_CATEGORY_LABELS`); `display.ts`
  (period, freeze and correction text, record-payment notice; show a period end only through
  `formatPeriodEnd`/`formatPeriodEndDay`, never `formatDay(end)`, since a midnight end would show
  the next day, and a payment's covered days only through `paymentCoversText`, which starts an
  extension on the day after the previous end; `changePlanOptions` for the member page's
  change-plan hint (owned manual recurring base only); `paymentHistoryLines`: recorder, reference, note,
  void/refund who/when/why, admin pages only); `messages.ts` (typed `Record` per audience over
  every `MembershipErrorCode`, so a new code fails `tsc`); `forms.ts` (schemas shared by client
  and server, `ActionResult`); `use-membership-form.ts` (`useMembershipForm(action, schema)` for
  forms with fields: dispatches the action itself so a failed submit keeps what was typed, resets
  only after success; `onStart`/`onSettled` options hand the pending text and outcome to an
  `ActionResultsProvider`'s `announce`/`report` when the form may unmount on success, as the member
  freeze-request and invite forms do).
- `src/lib/money.ts`: `formatMoney`, `parseAmountToCents` (strict decimal, currency-aware),
  `centsToAmountInput`. Forms take currency units.
- `getRequestIp()` (`src/lib/request-ip.ts`): raw client IP, only for `startTrialAction`'s
  rate-limit identifier (hashed by the limiter). Never store, audit or log it; use
  `getRequestIpHash()`. It reads `CLIENT_IP_HEADER` through `clientIpFromHeaders` in
  `src/lib/client-ip.ts` (a separate file so the `@/lib/request-ip` mocks stay valid): a header
  holding exactly one valid address, else null (multiple values, ports, zone ids). Better Auth reads
  the same header (`advanced.ipAddress.ipAddressHeaders`); in production both agree on whether there
  is an IP, while in development and test Better Auth falls back to `127.0.0.1` when there is no
  valid IP and `getRequestIp()` returns null. `env.ts` chooses the header: in production `VERCEL=1`
  forces `x-vercel-forwarded-for` and refuses `x-forwarded-for`; otherwise production requires
  `CLIENT_IP_HEADER` (no default, so a client header is never trusted silently); development and
  test default to `x-forwarded-for`, even with `VERCEL=1` (`vercel env pull`). Off Vercel,
  `CLIENT_IP_HEADER` must name a header that holds exactly one address: a proxy that appends to
  `x-forwarded-for` gives every request no IP.
- Database: schema in `prisma/schema.prisma`, config in `prisma.config.ts`
  (loads `.env` itself; migrations use `DIRECT_URL`, falling back to `DATABASE_URL`).
  Import the client only via `db` from `src/lib/db.ts`. Generated client lives in
  `src/generated/prisma` (git-ignored). Seed: `prisma/seed.ts`.
- Tables/columns are snake_case (`@@map`/`@map`), table names plural. App IDs are
  UUIDv7 generated by Prisma (no DB default); Better Auth tables use string IDs.
  All timestamps are `timestamptz`.
- Env: read server config only via `env` from `src/lib/env.ts` (Zod-validated;
  `src/instrumentation.ts` validates at startup). Add new vars there and to `.env.example`.
  One exception: `ALLOW_INDEXING` is read at build time in `next.config.ts` (strict
  `true`/`false`/unset; only the future production project sets `true`).
  Never set `BETTER_AUTH_TRUSTED_ORIGINS`: Better Auth reads it directly from the environment,
  bypassing `env.ts`, and it would widen the trusted origins beyond `BETTER_AUTH_URL` (see
  `docs/security.md`).
- Auth (`src/lib/auth/`): `server.ts` is the Better Auth instance, `client.ts`
  the browser client (forms call it over HTTP so every attempt is rate limited),
  `session.ts` the guards, `schemas.ts` shared Zod schemas.
  `src/app/api/auth/[...all]/route.ts` mounts it. `breached-password.ts` wraps Better Auth's
  `haveIBeenPwned` plugin (`breachedPasswordCheck().plugin`, first in `plugins` so it captures the
  configured hasher, `nextCookies()` stays last) for `BREACHED_PASSWORD_PATHS` (sign-up, reset,
  change password; a new path that sets a password goes into that list). The plugin fails closed,
  so `withFailOpen` runs only its lookup (the plugin over a no-op hash) under the timeout, then
  the configured hasher once: a breached password (error code `PASSWORD_COMPROMISED`) is refused,
  while an unreachable service (its 500 without a code) or a timeout (`BREACH_CHECK_TIMEOUT_MS`)
  logs one line without personal data and accepts the password; errors are sorted by code, never
  by message text. `bootstrapAdmin` has no request context, which the plugin needs, so it checks
  `isBreachedPassword` itself (after the ADMIN_EXISTS/EMAIL_TAKEN checks) and hashes with
  `hashPasswordWithoutBreachCheck` from `server.ts` (the configured hasher; never import
  `hashPassword` from `better-auth/crypto`).
- `src/proxy.ts` only redirects signed-out visitors (cookie presence) on
  `/admin`, `/trainer`, `/account`. It is never an authorization decision.
- Security: `SECURITY.md` (how to report), `docs/security.md` (threat model, OWASP Top 10
  mapped to the code, known gaps and which PR owns each). Update it when a change touches a row.
- Rate limiting: `rateLimit(policy, identifier)` from `src/lib/rate-limit`;
  policies in its `index.ts`. Redis failures fall back to a per-instance memory limiter.
- Email: `sendEmail` + templates from `src/lib/email`.
- Crypto: `generateToken`, `sha256`, `keyedHash(purpose, value)` from `src/lib/crypto.ts`.
- Time zones: all zone math and local-time display go through `src/lib/time.ts`
  (`zonedParts`, `zonedToInstant`, `addDaysZoned`, `addMonthsZoned`, `startOfZonedDay`,
  `localMinutes`, `localElapsedMs`, `formatLocal`, `formatLocalTime`). Calendar-date math on a
  `LocalDate`: `addDaysToDate`, `addMonthsToDate` (clamped), `localDaysBetween`, `localDateOf`
  (instant to date), `formatLocalDate` ("12 Dec 2026"). New code does no ad-hoc offset
  arithmetic and builds no own `Intl.DateTimeFormat`. DST gaps resolve forward, overlaps
  to the earlier instant.
- UI: design tokens in `src/app/globals.css` (`:root` light, shipped; `.dark` defined, applied
  only under a `.dark` class that nothing sets yet). Brand orange is only `primary`, `link`,
  `ring`, `header-active`; statuses use the `status-*` tokens, feedback `success`/`warning`/
  `info`/`destructive` (+ `-subtle`). `tests/ui/theme-contrast.test.ts` checks every token pair
  for WCAG AA; add new pairs there. `src/components/ui/` holds the shadcn primitives (edit
  freely). `src/components/` holds the app components pages use: `PageContainer`,
  `PageHeader`/`SectionHeader`, `CenteredPage`/`CenteredCard` (auth and invite pages; pass
  `focusTitle` on a success view that replaces a form without a page load so focus moves to its
  heading),
  `ResetWhenHidden` (remounts its children when Activity hides the route; see Conventions),
  `FormField`/`InputField`/`SelectField`/`TextareaField`/`CheckboxField` (native, submits without script), `SubmitButton`, `FormAlert` (form-level messages),
  `InlineStatus` (result line next to a row action; both are always-mounted live regions built
  on `LiveRegions`: in client components render them unconditionally and pass the message or
  nothing, and keep them at the same tree position when a success view replaces a form), `TextLink`, `Pagination`, `EmptyState`, `StatusBadge` (+ `MembershipStatusBadge`, `InviteStatusBadge`; each status enum
  gets a typed tone/label map there; also `FreezeStatusBadge`, `PaymentStatusBadge`), `ConfirmDialog` (destructive or irreversible actions; posts its own hidden form to `action`, or
  submits an existing form via `form` (id); pass `finalFocus` when the action can remove its own
  trigger, and show row-action results above the list, not in the row. `fields(formId)` renders
  inputs in the dialog body; give each control `form={formId}` (the dialog is a portal).
  `validate(form)` runs on confirm when `fields` is set (failure keeps the dialog open; call
  `showFieldErrors`), otherwise before opening. `submitValue` makes the confirm button the
  submitter, so only a confirmed submit carries that name/value (`confirmSwitch`);
  `open`/`onOpenChange` control it from outside),
  `ActionResultsProvider` + `ActionResults` + `useActionResults()` (row actions via `run({ key,
  pendingMessage, action, formData })`; render `<ActionResults />` once above the list and use its
  `resultsRef` as `finalFocus`, since rows and cards move or unmount after an action; forms with
  fields use `useMembershipForm` instead), `DetailList` (responsive `dl` grid),
  `DataTable` (record lists: column config; a table when its container is at least `@2xl`
  wide, a stack of cards below; a `grow` column takes the remaining width and wraps, never
  truncates, so keep the other columns few and narrow. Table pattern: group secondary details
  under the main column as muted extra lines, not extra columns, with `stackedLabel: false` on
  it); plus primitives `Button`/`buttonVariants` (links styled as buttons), `Card`,
  `Skeleton` (Suspense fallbacks).
- Layout (`src/components/layout/`): `nav.ts` holds the nav config (`MAIN_NAV` with role
  filters, `ADMIN_NAV`; add new sections there; `exact` marks an item active only on its own
  path, e.g. `/account` vs `/account/membership`) and link styles. `SiteHeader` (near-black bar,
  user part behind `<Suspense>` via `getCurrentUser()`), `MobileNav` (Sheet below `md`, includes
  admin sections for admins), `AdminNav` (sidebar from `md`, rendered by `AdminArea` in `src/app/admin/admin-area.tsx`;
  admin pages render their own `<main>`). `NavLinks` reads `usePathname`, which suspends under
  dynamic params: always wrap it in `<Suspense fallback={<NavLinksFallback …/>}>`.

## Conventions
- Pages and feature components build only from the shared components and tokens: no raw
  Tailwind palette classes (`zinc-`, `red-`, …), no `dark:` utilities, no one-off styling of
  buttons, inputs, cards, badges, alerts or tables. Layout utilities (flex, grid, gap, margin,
  width, responsive visibility) are fine. If a pattern is missing, add it to `src/components/`
  first. Displayed dates go through `formatLocal`/`formatLocalTime`. Record lists use
  `DataTable`, never the `Table` primitive directly in pages.
  `tests/ui/no-raw-styles.test.ts` fails on palette colors, black/white, arbitrary colors,
  `dark:` or a `ui/table` import in `src/app` and `src/components` (`src/components/ui/` excluded).
- Validate all external input with Zod. Client forms show Zod field errors with
  `showFieldErrors(form, errors, setErrors)` from `src/lib/forms/field-errors.ts` (flushes the
  errors, then focuses the first invalid field so its error is read out).
- With `cacheComponents`, a route the user leaves stays mounted in a hidden `<Activity>` (up to
  3 routes) and comes back with its React state and DOM input values. The auth forms (signed-out)
  and the invite accept forms (signed-in, matching email) are rendered inside `<ResetWhenHidden>`
  where the page renders them (directly around the form, inside the page segment, never in a
  shared layout, which doesn't hide between sibling pages). For the auth forms that is privacy: a
  typed or submitted email, a password or a success view never shows for the next person on a
  shared browser, and half-typed input is cleared on purpose. For the invite forms it only clears
  a stale accepted view or error (`docs/plans/auth-form-state.md`).
  `tests/ui/reset-when-hidden-forms.test.ts` lists each form and the file that renders it, and
  fails on a client component under `src/app/(auth)` or `src/app/invite` that holds state or
  renders a `<form>`, `<input>` or `InputField` and isn't listed. Other forms keep their state
  across navigations unless a stale message would mislead; then reset per the bundled
  "Preserving UI state" guide.
- Authorization is enforced on the server, never only in the UI.
- Store times in UTC; convert to the gym's time zone (`GymSettings.timeZone`) only for
  display and for local-calendar math (periods, opening hours), via `src/lib/time.ts`.
- Money as integer cents.
- Booking, waitlist, and credit changes run inside a DB transaction.
- Explicit time in membership (and later booking) services: take one `now` per call and pass
  it down; every timestamp written comes from it, including `createdAt` on inserted rows and
  audit rows. No SQL `now()`/`CURRENT_TIMESTAMP` or column defaults in time-dependent logic,
  queries, or constraints: tests fake only the JS `Date`.
- Row locks via `tx.$queryRaw ... FOR UPDATE`; lock order is always
  User -> Membership -> ClassSession to avoid deadlocks.
- Audit log rows are written in the same transaction as the change. Details
  never contain emails, links, tokens, or other personal data; IPs only as
  `keyedHash("ip", ...)` (`getRequestIpHash()`).
- Authorization: every server action, route handler, and data-access function
  that requires a signed-in user calls `requireUser()`/`requireRole(...)`
  (uncached, reads the DB session). `getSessionUser()` (the same uncached read,
  returning null when signed out) is allowed only where a signed-out visitor gets
  a normal response, e.g. the invite accept pages and actions showing "sign in to
  accept". Pages use `requirePageUser(returnTo, ...roles)` (sign-in redirect, 404
  on a missing role). `getCurrentUser()` is browser-cached and for display only.
  Services that change privileges also verify the actor inside their transaction.
- After the current user's auth state changes on the client (sign-in, sign-out,
  own role change), leave with `hardNavigate()` from `src/lib/auth/navigation.ts`,
  not `router.push/replace/refresh`: client navigations keep the root layout and
  the browser-cached `getCurrentUser()` result, so the old user would still show.
  The invite accept forms (`src/app/invite/*/[token]/accept-form.tsx`) hard-navigate to their own
  invite URL after every successful accept (their actions don't call `refresh()`); the page then
  shows an "Invite accepted" card to the user in the invite's `acceptedById`, and "This invite has
  been used" to anyone else (`docs/plans/invite-accept.md`).
- Session reads and other request data sit behind `<Suspense>` (`cacheComponents`).
  With `partialPrefetching`, prefetch prerenders can read `headers()`/`cookies()`/
  `params`, so those are no suspension point: call `await io()` (from `next/cache`)
  before rendering code that reads the current time or randomness, directly or
  inside a library (e.g. Better Auth session validation, `new Date()` in queries).
- Tokens (invites, etc.): `generateToken()` in the link only, `sha256` stored.
- Keep the Better Auth logger at `warn` or above (the default; `server.ts` sets no `logger`): its
  info line for a sign-up with an existing email contains the email.
- Rate limit new sensitive endpoints; limited responses must not reveal whether
  an account exists.
- The last active admin can't be demoted, anonymized, or deleted
  (`changeUserRole` locks admin rows; trigger `users_last_admin_guard` is the backstop).
- Stripe webhooks: verify signature, handle idempotently.

## Rules
- Ask before adding a dependency.
- Never edit an applied migration; create a new one.
- Migrations are backward compatible (expand/contract): deployed databases migrate in the
  Vercel build while the previous deployment is live, and an instant rollback runs old code on
  the new schema. Drops, renames and tightened constraints ship in a later PR.
- Deployment: only `main` deploys (no PR previews; `vercel.json` skips non-production builds).
  Never "Redeploy" an old commit in Vercel (it would migrate with an older migrations folder);
  roll back with Instant Rollback (`docs/deploy.md`).
- Prisma can't express CHECK constraints or partial unique indexes. Create the
  migration with `npx prisma migrate dev --create-only`, append the raw SQL, then
  apply. Afterwards `npx prisma migrate diff --from-config-datasource --to-schema
  prisma/schema.prisma --script` must print an empty migration.
- Never read, print, or commit `.env`; keep `.env.example` updated.
- Changes to booking, billing, or access logic need tests.

## Git
- Never work on `main`; one branch per feature (`feat/...`, `fix/...`, `ci/...`).
- Conventional commit messages (`feat:`, `fix:`, `chore:`), small commits.
- Never push, force-push, or delete branches without asking me.

## Workflow
- Non-trivial work: plan first, wait for my approval, then implement in small steps.
- Before saying a task is done: run lint and type check (and tests once they exist).
- After each task, give a short, clear summary: what changed, which files,
  and anything I need to do or decide. No tutorials or long explanations
  unless I ask.
- Always implement the production-grade approach. No tutorial-style comments in code.
- When the setup changes (new tool installed, new command, new folder
  convention), update CLAUDE.md in the same branch and mention it in your summary.