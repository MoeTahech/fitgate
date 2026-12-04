# Security: threat model and OWASP checklist

How to report a vulnerability: [`SECURITY.md`](../SECURITY.md). Plan behind this page:
[`plans/security-baseline.md`](plans/security-baseline.md); deployment:
[`plans/staging-deploy.md`](plans/staging-deploy.md) and [`deploy.md`](deploy.md). Last reviewed
2026-12-02, against the code on `feat/staging-deploy`.

## Assets

- Member personal data: names, emails, membership and payment history.
- Credentials and sessions (password hashes, session cookies).
- Admin privileges (role changes, manual payments, voids, refunds, freezes).
- Audit log integrity.
- Invite, email-verification and password-reset tokens.
- Money records (payments, refunds, prices).

## Attackers

- **Anonymous internet users:** credential stuffing, sign-up abuse, email flooding, token
  guessing, probing which emails have accounts.
- **A signed-in member** reaching other members' data or admin actions (IDOR, privilege
  escalation, sending ids that are not theirs).
- **A compromised member or admin account** (reused or phished password).
- **Supply chain:** a malicious or vulnerable npm package or GitHub Action.

## Trust boundaries

| Boundary | What crosses it | Control |
|---|---|---|
| Browser ↔ app | Form data, route params, search params, auth requests | Every input is parsed with Zod on the server. Authorization runs on the server in every action, route handler and read model; the UI hiding a button is never the check |
| Proxy headers ↔ app | Client IP | One header, chosen in `env.ts` (`x-vercel-forwarded-for` on Vercel), accepted only when it holds exactly one valid address (`src/lib/client-ip.ts`). Better Auth reads the same header. The raw IP is used only as a rate-limit identifier and stored only as `keyedHash("ip", …)` |
| `src/proxy.ts` | Requests to `/admin`, `/trainer`, `/account` | Redirects visitors without a session cookie to sign-in. It is never an authorization decision |
| App ↔ Postgres, Redis (SRH/Upstash), SMTP | Queries, rate-limit counters, emails | Credentials only in env vars, validated by `src/lib/env.ts` at startup, never logged. Rate-limit keys hold only HMAC-hashed identifiers. SMTP to any non-loopback server is authenticated and encrypted (implicit TLS on 465, required STARTTLS otherwise; `src/lib/email/transports.ts`) |
| App role ↔ owner role (deployed databases) | Queries vs schema changes | The app connects as `fitgate_app` through the pooler: DML only, no DDL, nothing on `_prisma_migrations`, no `UPDATE`/`DELETE` on `audit_logs`. The owner role (`DIRECT_URL`) is used only by `prisma migrate deploy` in the Vercel production build (`deploy.md`) |
| Internet ↔ staging | Every request | Vercel Authentication on all deployments (only the owner gets in), `X-Robots-Tag: noindex` |
| App → Have I Been Pwned | The first 5 hex characters of the password's SHA-1 (k-anonymity) | No email, no user id, no full hash. 3 s timeout; fails open (see Decisions) |

## OWASP Top 10:2025 checklist

Edition checked against <https://top10.owasp.org/2025> on 2026-12-02.

| # | Category | Where the code handles it | Gaps |
|---|---|---|---|
| A01 | Broken Access Control | `requireUser`/`requireRole`/`requirePageUser` (`src/lib/auth/guards.ts`, uncached DB session read) in every action, route handler and read model. Membership services lock the rows and check the actor in the transaction (`authorizeOwnerOrAdmin`, `requireActiveAdmin` in `memberships/internal.ts`), so an id from the client never grants access. The admin layout gate (`src/app/admin/admin-area.tsx`) renders no admin markup before the role check. Action tests check every action refuses the wrong roles and changes nothing (e.g. `src/app/admin/memberships/actions.test.ts`). CSRF (verified 2026-12-02): `src/lib/auth/server.ts` sets no `disableCSRFCheck`, `disableOriginCheck`, `trustedOrigins` (so only the `BETTER_AUTH_URL` origin is trusted; Better Auth would also read a `BETTER_AUTH_TRUSTED_ORIGINS` env var, which is in neither `env.ts`, `.env.example` nor CI) or cookie-attribute override, so Better Auth's origin check stays on and its session cookie keeps the default `SameSite=Lax`, `HttpOnly`; `next.config.ts` sets no `serverActions.allowedOrigins`, so Server Actions keep Next's same-origin check | Manual IDOR pass before production. Non-admins on admin URLs get the not-found UI with status 200, not 404 (decision 10 in `plans/memberships-ui.md`) |
| A02 | Security Misconfiguration | `env.ts` validates all config at startup; production refuses the console email transport, an `http://` app URL other than localhost, and an unset client-IP header off Vercel. Secure cookies on HTTPS. Reset and invite pages send `no-referrer`; invite pages are `noindex`. Security headers on every response (`src/lib/security-headers.ts` via `next.config.ts`): CSP, HSTS without preload, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` (`no-referrer` on invite and reset pages), `Permissions-Policy`, and `X-Robots-Tag: noindex` unless `ALLOW_INDEXING=true` (production only). PR previews are off (`vercel.json` skips non-production builds; the build script refuses them) | None known |
| A03 | Software Supply Chain Failures | `package-lock.json` with `npm ci` in CI. GitHub Actions pinned to commit SHAs, workflow `permissions: contents: read`, no secrets in CI. New dependencies need the owner's approval; CLIs run as exact `npx <pkg>@<version>`; Prisma pinned. `npm audit` recorded in `plans/deploy-tradeoffs.md` (none in the production runtime) | No Dependabot or scheduled audit. `effect` advisory (Prisma CLI only) waits for a Prisma release |
| A04 | Cryptographic Failures | Better Auth's scrypt password hashing (`bootstrapAdmin` uses the same configured hasher, `hashPasswordWithoutBreachCheck`). Tokens from `generateToken()` (32 random bytes), only their `sha256` stored; Better Auth verification identifiers stored hashed. IPs and rate-limit identifiers HMAC'd with `HASH_SECRET` (`keyedHash`). TLS from Vercel, Neon and Upstash; SMTP over TLS with authentication. HSTS (`max-age=63072000; includeSubDomains`) | HSTS preload for our own domain is a production decision |
| A05 | Injection | Prisma queries, and raw SQL only as tagged `$queryRaw` templates (parameterized; no `$queryRawUnsafe`/`$executeRawUnsafe`). React escapes output; no `dangerouslySetInnerHTML`. Email templates escape user-supplied text in HTML (`src/lib/email/templates.ts`). Notes and reasons reject emails and URLs (`memberships/schemas.ts`). A static CSP allows nothing external: no foreign scripts, no plugins, no `<base>` hijacking, no off-site form posts, `connect-src 'self'`, no framing. Zod runs `jitless` in the browser (`src/instrumentation-client.ts`), so production needs no `'unsafe-eval'` | `script-src` needs `'unsafe-inline'`: nonces would make every page dynamic, which the prerendered shells (Cache Components) can't do, and the streamed RSC scripts change per request, so hashes can't cover them. Revisit when Next supports nonces or hashes with prerendered shells |
| A06 | Insecure Design | Business rules in `src/lib/services/`, each change in one transaction with row locks in a fixed order (User → Membership → ClassSession). Database backstops: CHECK constraints, partial unique indexes, the `users_last_admin_guard` trigger. Prices come from the plan record, never the client. Money in integer cents. One `now` per call, no SQL `now()` | Online payments (Stripe) not built yet: webhook signature and idempotency are planned rules |
| A07 | Authentication Failures | Better Auth email/password with required email verification, 10-128 character passwords, 7-day sessions, no cookie cache (a role change applies on the next request), sessions revoked on password reset. Rate limits per IP and per email (`src/lib/rate-limit/index.ts`, numbers in `spec.md`). Breached-password check on sign-up, reset and change password, and on the first admin (`src/lib/auth/breached-password.ts`). Sign-up and reset requests answer the same for known and unknown emails. The last active admin can't be demoted (`changeUserRole` plus the trigger) | No 2FA, including for admins. Refused breached passwords count against the per-IP limits (see Known gaps) |
| A08 | Software or Data Integrity Failures | `audit(tx, …)` rows written in the change's own transaction, so a change and its audit row commit or fail together. Single-use, expiring, hashed tokens. CI (`ci-passed`) is the required check on `main`. Lockfile integrity hashes checked by `npm ci`. On deployed databases the app role has no `UPDATE`/`DELETE` on `audit_logs`, so the audit table is append-only for the app (`deploy.md`). Deploys come only from `main`, whose merges require `CI passed`; migrations run only after a successful build | Locally and in tests the audit table is append-only by convention only (tests truncate it). Stripe webhook verification comes with Stripe |
| A09 | Security Logging and Alerting Failures | Sensitive actions audited (role changes, freezes, manual memberships and payments, voids, refunds, trials, invites). Audit details and logs hold no emails, links, tokens or other personal data; IPs only as `keyedHash`. Email failures log only the error class and SMTP codes. Better Auth's logger stays at its default `warn`: its `info` line for sign-ups with an existing email contains the address. Staging: Vercel runtime logs (kept 1 hour on Hobby), failed-deployment notifications, and the providers' usage emails | No error alerting (see Known gaps) |
| A10 | Mishandling of Exceptional Conditions | Authorization fails closed: a missing session or role throws before any work. The HIBP check fails open only on its two known "could not check" outcomes (timeout, its own 500 without a code) and rethrows anything else. Redis failures fall back to a per-instance memory limiter rather than no limit. `toMembershipError` maps unique-index violations to domain codes; unknown errors are rethrown, not shown to users. Email delivery errors become a generic `EmailDeliveryError` | None known |

## Known gaps and owners

| Gap | Owner |
|---|---|
| CSP `script-src 'unsafe-inline'` (see A05) | Revisit when Next supports nonces or hashes with prerendered shells |
| Error alerting. Proposal: Sentry (`@sentry/nextjs`, a new dependency; free Developer plan, 1 user, about 5K errors/month). It adds instrumentation files, `SENTRY_DSN`, a source-map upload token in the build, and `connect-src` for its ingest host (or a tunnel route). It must scrub: `sendDefaultPii: false`, and a `beforeSend` that strips cookies, headers, query strings and the token segment of `/invite/*` paths | Production deployment |
| Database backups: Neon Free restores only the last 6 hours (enough for staging; the test restore is recorded in `deploy.md`) | Production deployment (paid Neon plan or a daily `pg_dump`) |
| Vercel has no build-only env vars, so functions can read `DIRECT_URL` (the owner role) at runtime. The app never reads it (`env.ts` and `db.ts` use `DATABASE_URL`) | Accepted (decision 5 in `plans/staging-deploy.md`) |
| Vercel request logs hold URL paths and queries: invite tokens, reset `?token=`, admin `?q=`. Tokens are single-use, stored hashed and expire; logs are kept 1 hour | Accepted (decision 15 in `plans/staging-deploy.md`) |
| Two-factor authentication for admins | Own PR before the production deployment |
| Manual IDOR pass and `/security-review` | Before the production deployment |
| Dependabot or a scheduled `npm audit` | Not planned yet |
| The trial start IP rate limit keys on the full IPv6 address (no `/64` grouping), so one user can rotate addresses inside their range (decision 7 in `plans/deploy-tradeoffs.md`) | A later rate-limit fix |
| Refused breached passwords count against the per-IP limits (sign-up 5 / hour, reset 10 / 15 min) | Accepted (decision 7 in `plans/security-baseline.md`); revisit if real users hit it |

## Decisions

- **Admin search keeps `?q=` in the URL** (`/admin/members`, `/admin/users`). The GET form works
  without script, and results can be bookmarked, reloaded and paginated, with a working back
  button. The value is typed by an admin, not built from stored data. Exposure: the query can
  reach the browser history, Vercel request logs and the `next` sign-in return path. Browsers
  already send only the origin cross-site by default, and an explicit
  `Referrer-Policy: strict-origin-when-cross-origin` is sent on every response.
- **The breached-password check fails open.** HIBP is a hardening layer on top of the length
  rules and rate limits, so an outage or a slow response (over 3 s) must not block sign-up or
  password reset. The password is accepted and one line without personal data is logged:
  `[auth] breached-password check unavailable (<timeout|unreachable>); password accepted`. Any
  other unexpected failure still refuses the request.
- **Invite tokens stay in URLs.** That is inherent to emailed links: single use, stored hashed,
  valid 7 days, and the invite pages send `no-referrer` (`plans/deploy-tradeoffs.md`).
- **Signed-out auth forms forget what was typed when their page is hidden.** With Cache
  Components a route the user leaves stays mounted in a hidden `<Activity>`, so on a shared
  browser the next person could see the previous sign-up address, a failed sign-in's email and
  password, or a success view. The auth forms render inside `ResetWhenHidden`, which remounts them
  as the route hides, also clearing unsubmitted input (`plans/auth-form-state.md`;
  `tests/ui/reset-when-hidden-forms.test.ts` keeps new ones covered). The invite accept forms are
  signed-in only and use the same wrapper just to clear a stale accepted view or error. Signed-in
  state is cleared by the full reload on sign-in and sign-out (`hardNavigate`).
