# Plan: Staging deploy (going live step 5)

Branch: `feat/staging-deploy`, from `main` at `8ab638c` (PR #16 merged).

Researched against the code on `main`, the bundled Next.js 16.4.6 docs
(`01-getting-started/17-deploying.md`, `next-config-js/headers.md`,
`02-guides/content-security-policy.md`), and provider docs read on 2026-12-02: Vercel (deployment
protection, incl. the 2026-09-09 changelog "protect production deployments for free on every
plan"; encryption/HSTS; git configuration; function regions; limits), Neon (plans), Resend (SMTP,
quotas, the resend.dev 403 page), Upstash (pricing).

## Goal

`main` runs as a working staging app on the Vercel project's `*.vercel.app` production URL, backed
by Neon Postgres 17, Upstash Redis and Resend (SMTP, test mode), all in Frankfurt:

1. The deployment path is safe: only `main` deploys, a failed migration stops the deploy, nothing
   else can touch the staging database.
2. The app sends security headers and a CSP, and stays out of search engines.
3. Email works over authenticated SMTP with TLS.
4. A runbook (`docs/deploy.md`) lets the owner set it up, smoke test it, restore a backup and roll
   back.
5. Moving to `staging.<domain>` later is config only: Vercel domain, DNS, `BETTER_AUTH_URL`,
   Resend domain verification and `EMAIL_FROM_ADDRESS`.

No new dependencies. No migration.

## Findings that shape the decisions

- **Cache Components and nonces don't mix.** The Next CSP guide: nonces need every page
  dynamically rendered, and "Partial Prerendering (PPR) is incompatible with nonce-based CSP since
  static shell scripts won't have access to the nonce". Our admin gate, the auth pages and the nav
  are built on prerendered shells (`cacheComponents` + `partialPrefetching`). The RSC payload is
  streamed as inline `<script>self.__next_f.push(…)</script>` that differ on every request, so
  hashes can't cover them. Experimental SRI only covers external files. So `script-src` needs
  `'unsafe-inline'`.
- **Vercel already sends HSTS on `*.vercel.app`** (`max-age=63072000; includeSubDomains; preload`),
  and a project header overrides it. `vercel.app` is on the preload list as a whole anyway.
- **Hobby can protect production.** Since 2026-09-09, Vercel Authentication with "All Deployments"
  protects production domains on every plan. Password protection isn't available on Hobby. Vercel
  Authentication only admits signed-in Vercel team members, which on Hobby means the owner.
- **Hobby limits that matter:** functions run in one region (default `iad1`), runtime logs are kept
  1 hour, and use must be non-commercial.
- **Vercel env vars can't be scoped to build only.** Whatever the build gets (for example
  `DIRECT_URL`), `process.env` in functions gets too.
- **Neon Free:** 6-hour restore window (capped at 1 GB of change history), 1 GB storage and 100
  CU-hours per project per month, scales to zero after 5 minutes (cannot be turned off), 10
  branches.
- **Resend Free:** 100 emails/day, 3,000/month, 10 req/s. SMTP at `smtp.resend.com`: 465/2465 use
  implicit TLS, 25/587/2587 use STARTTLS. The user is `resend` and the password an API key. Until a
  domain is verified, the `resend.dev` sender "can only send emails to the email address associated
  with your Resend account". Whether that accepts plus-addresses (`me+x@…`) isn't documented.
- **Upstash Free:** 500K commands/month, 256 MB, and one free database per account. Production will
  need pay-as-you-go or a second account.
- **What the code does today:**
  - `smtpTransport` has no auth and no `requireTLS`.
  - `next.config.ts` has no `headers()`.
  - The reset and invite pages set `referrer: "no-referrer"` (a `<meta>`), and the invite pages also
    set `robots: { index: false }`.
  - `prisma.config.ts` migrates via `DIRECT_URL ?? DATABASE_URL`.
  - `seed.ts` and `create-admin` read `DATABASE_URL`, and `loadEnvFile`/`--env-file` never override
    a variable that is already set.
  - `bootstrapAdmin` creates the admin with `emailVerified: true`.
  - Nothing updates or deletes `audit_logs` rows.
  - `next/font/google` is self-hosted at build time, and no external origins are loaded.
  - The CI build has no SMTP auth. It runs with `NODE_ENV=production` and SMTP on `localhost:1025`
    (Mailpit, no auth). So an "SMTP auth required in production" rule must exempt loopback hosts,
    like the existing `BETTER_AUTH_URL` rule does.

## Decisions

1. **Environments: a separate Vercel project per environment.** This project (`racklane`) is
   staging, and its Vercel "Production" environment deploys `main`. The real production later is a
   second Vercel project on the same repo, with its own Neon project, its own Upstash database, its
   own Resend API key (verified domain) and freshly generated `BETTER_AUTH_SECRET`/`HASH_SECRET`.
   How releases reach it (a release branch, or a manual promote) is decided in the production plan.
   Weighed: promoting this project to production and using its Preview environment as staging.
   Rejected because preview semantics (per-branch URLs, previews off, see 3) don't fit a
   long-lived staging, Hobby has no custom environments, and two projects can't share an env var, a
   domain, a protection setting or a log stream by mistake. Staging and production never share a
   database, Redis, secrets or SMTP credentials.

2. **Least-privilege credentials.**
   - Neon: the app connects as `fitgate_app` (pooled `DATABASE_URL`). It is a login role with only
     `SELECT, INSERT, UPDATE, DELETE` on tables and `USAGE, SELECT` on sequences, granted through
     `ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner`. It has no DDL rights, no rights on
     `_prisma_migrations`, and no `UPDATE`/`DELETE` on `audit_logs`, so on deployed databases the
     audit table is append-only for the app. The owner role (`neondb_owner`, direct `DIRECT_URL`) is
     used only by migrations.
   - The role is created with SQL, not in the console: console roles join `neon_superuser`. Its
     password is set with psql `\password`, so it never reaches the SQL editor's history. The
     password is hex, so nothing needs URL-encoding, and 48 hex characters (192 bits) is well above
     Neon's minimum entropy for SQL-set passwords (60 bits; Neon rejects weaker ones). The runbook
     confirms the requirement against Neon's docs at the time.
   - Before the first deploy, the runbook tests the app role through the pooled host:
     `psql "host=<pooler host> dbname=fitgate user=fitgate_app sslmode=require" -c "SELECT current_user"`
     must print `fitgate_app`.
   - The `REVOKE`s on `audit_logs` and `_prisma_migrations` hold only for the tables as they exist.
     A migration that drops and recreates either table gets the default DML grants again, so after
     any such migration the `REVOKE`s are re-run (runbook step, plus a line in the `/migration`
     skill).
   - Resend: an API key with "Sending access" only (restricted to the domain once one exists).
   - Upstash: one database per environment, so the REST token is scoped by database (it has no
     finer ACL that suits us).
   - Vercel GitHub app: installed for `MoeTahech/racklane` only. All secret env vars are marked
     Sensitive in Vercel.

3. **PR previews: option (a), none.** `vercel.json` sets `ignoreCommand` to
   `[ "$VERCEL_ENV" != "production" ]`, so only Production builds (`main`) run. A push to any
   other branch still creates a Vercel deployment entry, which is listed as skipped or canceled
   with no build. Two layers back it up, so a PR that edits `vercel.json` still can't get a running
   preview: (1) the Preview environment has no env vars at all, so `env.ts` fails any preview
   build; (2) the build script refuses any `VERCEL_ENV` other than `production` (decision 5). CI's
   `next build` stays the build check. Weighed: (b) a Neon branch per PR through the Neon
   integration, with its own Upstash database and secrets and `BETTER_AUTH_URL` from
   `VERCEL_BRANCH_URL`. That means a second Redis (not free), branch cleanup, and preview URLs that
   must be origin-exact for Better Auth. (c) Builds that don't serve add nothing over CI's build.
   (b) can come later if previews are missed. `BETTER_AUTH_TRUSTED_ORIGINS` is never set, in any
   environment.

4. **Gate.** The Vercel Production Branch is `main`. The `main` ruleset (required `CI passed`,
   branches up to date, no direct pushes) means every commit on `main` passed CI as the exact tree
   that merged. Vercel deploys that push in parallel with CI's push run. This is safe because the
   merged tree was already tested as the PR's merge ref. Nothing else deploys: previews are off
   (3), there are no deploy hooks, the Vercel CLI is not installed or used, and fork PRs keep
   Vercel's Git Fork Protection (on by default).

5. **Migrations: option (a), in the Vercel build, production only, after `next build`.**
   `vercel.json` sets `buildCommand: "npm run build:vercel"`, which runs `scripts/vercel-build.ts`
   (tsx). The script:
   1. refuses to run unless `VERCEL=1` and `VERCEL_ENV=production`;
   2. refuses a missing `DIRECT_URL`, or one whose host contains `-pooler` (migrations need the
      direct connection for Prisma's advisory lock);
   3. runs `next build`;
   4. only if that succeeds, runs `prisma migrate deploy`.

   Any non-zero exit fails the deployment, and Vercel keeps the previous one live. Building first
   means a broken build never migrates. Prerendering needs no database (CI's check job proves it),
   so building against the old schema is fine. Hobby runs one build at a time, and Prisma's advisory
   lock covers the rest. `DIRECT_URL` is set only in the Production environment.

   Weighed: (b) a GitHub Actions job after CI. Vercel deploys on push regardless, so the new code
   could go live before the migration ran. Fixing that means disabling Git deploys and deploying
   with the Vercel CLI from Actions, which adds two secrets (a DB URL and `VERCEL_TOKEN`) to a CI
   that has none today. (c) By hand before merging is easy to forget or run out of order, and leaves
   the schema ahead of `main` if the PR doesn't merge.

   Accepted risk: functions can read `DIRECT_URL` at runtime (Vercel has no build-only scope). The
   app never reads it (`env.ts`/`db.ts` use `DATABASE_URL`), and it is recorded in
   `docs/security.md`.

6. **Migrations must be backward compatible (expand/contract).** They run while the previous
   deployment is live and before the new one takes traffic, and an instant rollback (14) runs old
   code against the new schema. So a migration must work with the code currently on `main`: add
   columns as nullable or with a default, add tables or indexes. A drop, rename or tightened
   constraint ships only in a later PR, once no deployed code uses the old shape. Recorded in
   `CLAUDE.md` and the `/migration` skill. CI can't check this, so it is a review rule.

7. **First data from the owner's machine, URL read with `Read-Host -AsSecureString`.** The seed and
   `npm run auth:create-admin` run once against staging as `fitgate_app` (DML is enough). Prompt
   input isn't saved in PSReadLine history. The value must contain `.neon.tech`, or the script
   stops: an empty value would unset the variable, so `.env` would win and seed the local database.
   A `try`/`finally` always removes the variable, even after a failure or Ctrl+C. The other
   variables come from the local `.env` (development values), which is harmless: `bootstrapAdmin`
   uses only the DB, the scrypt hasher and HIBP. Nothing is written to `.env`. PowerShell 5.1 (exact
   copy in the runbook):

   ```powershell
   $secure = Read-Host "Staging DATABASE_URL (fitgate_app, pooled)" -AsSecureString
   $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
   try {
     $env:DATABASE_URL = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
   } finally {
     [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
     Remove-Variable secure, bstr
   }
   try {
     if (-not ($env:DATABASE_URL -like "*.neon.tech*")) { throw "Not a Neon connection string; nothing was run." }
     npm run db:seed
     if ($LASTEXITCODE -ne 0) { throw "Seed failed (exit $LASTEXITCODE)" }
     npm run auth:create-admin
     if ($LASTEXITCODE -ne 0) { throw "create-admin failed (exit $LASTEXITCODE)" }
   } finally {
     Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
   }
   ```

8. **Email: Resend over SMTP, port 465 (implicit TLS).** Compared:
   - Resend: free tier 3,000/month and 100/day, SMTP, test mode delivers to the account's own
     address, continues into production with domain verification.
   - Postmark: free tier 100/month; until approval it only sends within the sender signature's
     domain, and free-mail senders don't fit.
   - Brevo: 300/day, EU company, a single verified sender works without a domain, but a `gmail.com`
     From through a third party hurts DMARC/deliverability, and accounts go through an activation
     review.
   - Mailtrap sandbox: catches every address, so multi-user testing is easy, but it delivers
     nothing real and would be a second switch later.

   Resend matches the spec ("test mode until the domain is bought") and needs only config to go
   live. EU region: Resend picks the sending region per verified domain. Choose `eu-west-1` when the
   domain is added later; the `resend.dev` test sender is not regional. Staging:
   `EMAIL_FROM_ADDRESS=onboarding@resend.dev`.

9. **SMTP auth and TLS in code.** `env.ts`, smtp branch: optional `SMTP_USER` and `SMTP_PASSWORD`
   (`min(1)`), refused unless both or neither are set. In production, both are required unless
   `SMTP_HOST` is loopback, so CI's and the local build keep working against Mailpit.
   `transports.ts` takes `{ host, port, auth? }` and sets `secure` on 465 and 2465 (Resend's
   implicit-TLS fallback),
   `requireTLS: !secure && !loopback`, so STARTTLS is mandatory on 587 to any real server and a
   downgrade fails. It passes `auth` only when it is set. Nodemailer's logger stays off, and
   `describeFailure` logs no credentials. `.env.example` documents the variables, which local
   Mailpit leaves unset. CI's workflow env doesn't change.

10. **Multi-user flows on staging while Resend only delivers to the owner.** Step 5 first sends one
    test to `owner+probe@…`. If Resend accepts plus-addresses, every test account is a plus-address
    of the owner's inbox. If not:
    1. the admin is created by script (already verified, needs no email) on an alias;
    2. the owner's real address is the account whose email flows are tested (sign-up
       verification, reset, receiving a Couples invite);
    3. other accounts (for example a Couples owner) sign up on an alias, the failed verification
       send is logged without the address, and they are marked verified in the Neon SQL editor
       (`UPDATE users SET email_verified = true WHERE email = …`). That edit is test data, recorded
       in the runbook as staging-only and never done on production.

    A Couples flow: the alias owner gets a membership via a manual payment, then invites the
    owner's real address, which receives the link and accepts. Emails to other people wait for the
    domain (spec step 3).

11. **Security headers in `next.config.ts` `headers()`, built by `src/lib/security-headers.ts`.**
    It is a pure module with no `server-only` and no `env.ts`, because `next.config.ts` loads in
    plain Node, and it is imported relatively. `/:path*` gets:
    - `Content-Security-Policy` (12);
    - `Strict-Transport-Security: max-age=63072000; includeSubDomains` (no `preload`: on
      `vercel.app` it changes nothing, and preloading our own domain is a production decision that
      is hard to undo);
    - `X-Frame-Options: DENY`;
    - `X-Content-Type-Options: nosniff`;
    - `Referrer-Policy: strict-origin-when-cross-origin`;
    - `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()`
      (check-in, milestone 3, will open `camera=(self)` on the scan route);
    - `X-Robots-Tag: noindex, nofollow` unless indexing is allowed (13).

    Later entries for `/invite/:path*` and `/reset-password` set `Referrer-Policy: no-referrer`;
    their `<meta>` tags stay.

12. **A static, enforced CSP, not nonces and not Report-Only.**
    `default-src 'self'; script-src 'self' 'unsafe-inline'` (plus `'unsafe-eval'` in `next dev`
    only)`; style-src 'self' 'unsafe-inline'` (React SSR style attributes, Base UI)`;
    img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none';
    base-uri 'self'; form-action 'self'; frame-ancestors 'none'`.
    Nonces would force every page dynamic and break the prerendered shells (Findings).
    `'unsafe-inline'` in `script-src` is recorded as a known gap. The rest still blocks injected
    external scripts, plugins, `<base>` hijacking, off-site form posts, exfiltration via
    `connect-src`, and framing. `upgrade-insecure-requests` is left out: HSTS already covers HTTPS,
    and it would break `next start` over plain http on a LAN IP (phone testing). Report-Only was
    weighed. Without a reporting endpoint it only logs in the browser console, and an endpoint
    would be a new unauthenticated POST surface. The policy allows nothing external, and a
    click-through on `next start` and `next dev` with zero console violations is the check, so
    enforcing from the start is safe. The Vercel Toolbar stays off on production (it would need
    `vercel.live`).

13. **Search engines and access.**
    - Indexing: `X-Robots-Tag: noindex, nofollow` everywhere unless the build sees
      `ALLOW_INDEXING=true`, which only the future production project sets. It is safe by default:
      local, CI and staging don't index. It is a build-time value, read in `next.config.ts` (the one
      documented exception to "env only via `env.ts`", since config loads outside `server-only`)
      and parsed strictly (anything but unset/`true`/`false` throws).
    - Access: staging is protected with Vercel Authentication, "All Deployments". It is a test
      system, the email is in test mode, and the app is unfinished. Protection also stops bots from
      waking Neon (CU-hours) and from probing sign-up. On the phone: sign in to Vercel once in the
      mobile browser, and email links then open normally. For curl: a "Protection Bypass for
      Automation" secret, entered with `Read-Host` and sent as `x-vercel-protection-bypass`.
      Turning it off later (portfolio) is one toggle; noindex stays.

14. **Rollback.** Vercel Instant Rollback to the previous production deployment, with no rebuild and
    so no migration. After a rollback, Vercel stops auto-assigning new production deployments until
    it is undone, which the runbook covers. Never "Redeploy" an old commit: it rebuilds and would run
    `migrate deploy` with an older migrations folder. Migrations are forward-only: a bad migration is
    fixed with a new one. A failed migration (P3009) blocks further deploys until it is fixed by hand
    and then `prisma migrate resolve --rolled-back <name>` (or `--applied`) is run from the owner's
    machine. `DIRECT_URL` (owner role, direct host) is read with the same pattern as in 7:
    `SecureStringToBSTR`/`PtrToStringBSTR`, then `ZeroFreeBSTR`, a `.neon.tech` check, and a
    `try`/`finally` that always removes the variables. The value is set as both `DIRECT_URL` and
    `DATABASE_URL` so `.env`'s local values can't win, and the `finally` runs
    `Remove-Item Env:DIRECT_URL, Env:DATABASE_URL`. The runbook has the exact script.

15. **Monitoring: Vercel runtime logs plus provider usage emails. No Sentry in this PR.** Hobby keeps
    runtime logs for 1 hour, so errors are only visible soon after they happen. Turn on Vercel's
    failed-deployment notifications and the Neon/Upstash/Resend usage emails. The log rule stays: no
    emails, tokens, links or raw IPs (today's four log lines comply). Error alerting moves to the
    production deployment's known gaps in `docs/security.md`, together with the Sentry proposal and
    its scrubbing notes:
    - `@sentry/nextjs` is a new dependency that needs approval. Its free Developer plan covers 1
      user and about 5K errors/month.
    - It adds instrumentation files, `SENTRY_DSN` and a source-map upload token in the build, and
      `connect-src` for its ingest host (or a tunnel route).
    - It must scrub data: `sendDefaultPii: false`, and a `beforeSend` that strips cookies, headers,
      query strings and the token segment of `/invite/*` paths, because tokens sit in URLs.

    Vercel's request logs contain URL paths (invite tokens, reset `?token=`, admin `?q=`). The
    tokens are single-use, hashed and expire, and the logs are kept 1 hour. Recorded in
    `docs/security.md`.

16. **Backups.** Neon Free's restore window is 6 hours. That's enough for staging and too little for
    production, which needs a paid Neon plan or a daily `pg_dump`, decided in the production plan.
    One test restore during step 5, with its date recorded in `docs/deploy.md`: create a branch from
    a point in time about 1 hour back, run `SELECT count(*) FROM plans` and check one known row in
    its SQL editor, then delete the branch. The runbook also covers a real restore (Neon instant
    restore of the main branch, which keeps a backup branch; restored schema history means the next
    deploy re-runs newer migrations).

17. **Regions: Frankfurt for everything.** Vercel functions in `fra1` (`vercel.json` `regions`;
    Hobby allows one), Neon in AWS `eu-central-1`, Upstash with its primary region in
    `eu-central-1` and no read regions. From Beirut, Frankfurt is the closest major region, and all
    three in one city keep DB and Redis round trips under a few ms. Builds run in Vercel's build
    region, so the migration crosses to Frankfurt once per deploy, which is fine. Node comes from
    `engines.node` (`24.x`): Vercel reads it and it overrides the dashboard setting, which the
    runbook checks. Neon must be created as Postgres 17.

18. **Costs and limits (2026-12-02).** Vercel Hobby is free and for non-commercial use only: a real
    gym using it means Pro (paid per seat). Free tiers that matter for staging: Neon (1 GB, 100
    CU-hours, 6 h restore, cold start after 5 min idle), Upstash (500K commands/month, 256 MB, one
    free database per account, so production costs a little), Resend (100/day, 3,000/month; a smoke
    test uses about 10). Protection (13) keeps bot traffic off all of them.

## Steps

Each step is one conversation. Steps with code end with `/verify`. Every step stops before
committing.

### Step 1: SMTP auth and TLS (`feat: authenticated SMTP with required TLS`) — suits Sonnet

- `src/lib/env.ts`: `SMTP_USER`, `SMTP_PASSWORD` in the smtp branch, with the rules in decision 9.
  Export the loopback check (`LOOPBACK_HOSTS`) for reuse.
- `src/lib/email/transports.ts`: `smtpTransport({ host, port, auth? })` with `secure`/`requireTLS`
  as in decision 9. `send.ts` passes `auth` when both are set.
- `.env.example`: commented `SMTP_USER=`/`SMTP_PASSWORD=` with "unset for Mailpit; Resend: user
  resend, password = an API key with sending access; port 465".

Tests:
- `src/lib/env.test.ts`: only one of user/password → refused; both → accepted; production with a
  non-loopback host and no auth → refused; production with localhost and no auth → accepted (the
  CI case); development with a non-loopback host and no auth → accepted.
- New `src/lib/email/transports.test.ts` (`vi.mock("nodemailer")`, assert the `createTransport`
  options): 465 → `secure: true`, no `requireTLS`; 587 on a remote host → `secure: false`,
  `requireTLS: true`; `localhost:1025` → neither, and no `auth` key; `auth` passed through only
  when set.
- `send.test.ts` (Mailpit) passes unchanged.

### Step 2: Security headers and CSP (`feat: security headers and content security policy`) — Opus

- New `src/lib/security-headers.ts`: `securityHeaderRules({ dev, allowIndexing })` returns the
  `headers()` array (decisions 11–13). `parseAllowIndexing(value)` throws on anything but
  unset/`true`/`false`. The CSP is built from a directive map so tests can read it.
- `next.config.ts`: `headers: async () => securityHeaderRules({ dev: process.env.NODE_ENV ===
  "development", allowIndexing: parseAllowIndexing(process.env.ALLOW_INDEXING) })`.
- `.env.example`: commented `ALLOW_INDEXING` ("production project only; build time; staging and
  local leave it unset").

Tests (new `src/lib/security-headers.test.ts`, plus one that imports the default export of
`next.config.ts` and awaits `headers()`):
- the global rule is first, with source `/:path*`, and carries every header in decision 11;
- the invite and reset rules come after it and set `Referrer-Policy: no-referrer`;
- CSP parsed into directives: `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`,
  `form-action 'self'`, `connect-src 'self'`, `script-src` has `'unsafe-inline'`, `'unsafe-eval'`
  only when dev, and no `upgrade-insecure-requests`;
- HSTS has no `preload`;
- `X-Robots-Tag` is present unless `allowIndexing`;
- `parseAllowIndexing` accepts unset/`true`/`false` and throws on `yes`.

By hand:
- `npm run build; npm run start`, then `curl.exe -sI http://localhost:3000/sign-in` and
  `/invite/membership/x`: check the headers.
- Playwright MCP on `next start` and on `next dev`: sign-in, sign-up, `/account/membership` (trial
  dialog), `/admin/members/<id>` (record payment, switch confirm dialog), `/admin/memberships` (a
  `ConfirmDialog`), and the mobile nav sheet. Zero CSP violations in the console, and HMR works in
  dev.

### Step 3: Vercel config and build script (`feat: vercel build with production-only migrations`) — suits Sonnet

- New `vercel.json`: `$schema`, `buildCommand: "npm run build:vercel"`, `regions: ["fra1"]`, and
  `ignoreCommand: "[ \"$VERCEL_ENV\" != \"production\" ]"` (exit 0 skips the build). It keys on the
  Vercel environment, so no branch-pattern syntax is involved; the build-script refusal is the
  backstop either way.
- New `scripts/vercel-build-plan.ts`: an exported pure `buildPlan(env)` returns the commands or
  throws (decision 5). New `scripts/vercel-build.ts`: a small runner over it (`spawnSync`,
  `stdio: "inherit"`, exit with the child's code).
- `package.json`: `"build:vercel": "tsx scripts/vercel-build.ts"`.
- `CLAUDE.md` and `.claude/skills/migration/SKILL.md`: the expand/contract rule (decision 6). The
  skill also gets: "a migration that recreates `audit_logs` or `_prisma_migrations` needs the
  `REVOKE`s re-run on each deployed database (`docs/deploy.md`)".

Tests (new `scripts/vercel-build.test.ts`; add `scripts/**/*.test.ts` to the Vitest include if it
isn't covered):
- production with a direct URL → `[next build]`, then `[prisma migrate deploy]`, in that order;
- `VERCEL_ENV=preview`/`development`/unset → throws;
- `VERCEL` unset → throws;
- production without `DIRECT_URL`, or with a `-pooler` host → throws.

### Step 4: Runbook and docs (`docs: staging deploy runbook`) — Opus

New `docs/deploy.md`. Exact dashboard steps; no secret values, only where each comes from.

- Accounts and least privilege: install the Vercel GitHub app for this repo only.
- Neon: project `racklane-staging`, Postgres 17, AWS `eu-central-1`, database `fitgate`; generate
  the `fitgate_app` password as hex; connect with `docker run --rm -it postgres:17 psql
  "host=<direct host> dbname=fitgate user=neondb_owner sslmode=require"`; `CREATE ROLE fitgate_app
  LOGIN;`, then `\password fitgate_app`, the grants and the default privileges (decision 2). Note
  Neon's password rules for SQL-set passwords. Connection test through the pooled host before any
  deploy.
- Upstash: a database with its primary region in `eu-central-1`, TLS on, no read regions.
- Resend: an account on the owner's address and an API key with sending access.
- Vercel: import the repo as `racklane`; Production Branch `main`; set the env vars before the
  first deploy; Node.js version shows 24.x; "Automatically expose System Environment Variables" is
  on; Deployment Protection: Vercel Authentication, All Deployments; the Protection Bypass for
  Automation secret goes into the password manager; Vercel Toolbar off for production;
  failed-deployment notifications on.
- Env vars table: one row per variable, set in Production only, with Preview and Development left
  empty. Columns: variable, where the value comes from, Sensitive yes/no. Explicitly not set:
  `CLIENT_IP_HEADER`, `ALLOW_INDEXING`, `BETTER_AUTH_TRUSTED_ORIGINS`, `VERCEL`,
  `TEST_DATABASE_URL`, `POSTGRES_*`, `SRH_TOKEN`.
- First-deploy order: Neon role and grants; env vars; first deploy (the build migrates);
  post-migration `REVOKE`s; seed + admin from the machine (decision 7); first sign-in.
- Smoke test checklist: the plus-address probe; sign up → verification email → sign in; admin
  sign-in and every admin page; a manual payment and its `audit_logs` row; a Day Pass refused after
  closing; a rate limit hit (and spoofed `x-forwarded-for` still limited by the real IP); headers
  via `curl.exe -sI` with the bypass header; runtime logs hold no emails, tokens or links; the
  Couples flow (decision 10).
- Backups: the test restore (decision 16), with a "done on" date; and a real restore.
- Rollback and failed migrations (decision 14), with the exact PowerShell 5.1 script for
  `DIRECT_URL`.
- Origins: only the production alias `https://<project>.vercel.app` (`BETTER_AUTH_URL`) works for
  sign-in. Per-deployment URLs fail Better Auth's origin check by design. Never "fix" that with
  `trustedOrigins` or `BETTER_AUTH_TRUSTED_ORIGINS`.
- Moving to `staging.<domain>`: the config-only list in Goal 5.

### Step 5: Provision, deploy, smoke test (owner-led; Claude assists and records) — suits Sonnet

Precondition: steps 1–4 merged (Vercel deploys only `main`). The owner follows `docs/deploy.md`
while Claude answers questions and runs the local commands the owner asks for (never with a secret
on the command line). On a follow-up branch (`fix/staging-followups`, or `docs/…` if only docs
change), Claude records:
- the results: probe outcome, smoke-test ticks, header output, restore date;
- what sign-up does when Resend refuses a non-owner recipient: whether the user row is created,
  what the sign-up page shows, and that the `[email] delivery failed` log line holds no address;
- any fixes found. A CSP violation or a missing grant is fixed there, with tests.

The Known gaps rows that this step closes are marked in `docs/security.md`.

## Docs to update (step 4, results in step 5)

- `docs/spec.md`: Going live step 5 links this plan and `docs/deploy.md` (marked done after step
  5). Security: headers/CSP, staging protected and noindex.
- `docs/security.md`: A02 headers closed; A05 CSP in place with `'unsafe-inline'` for scripts as a
  known gap; A08 `audit_logs` append-only for the app role on deployed databases; A09 Vercel runtime
  logs (1 h) and usage emails; trust boundaries: the app role vs the owner role. New rows:
  `DIRECT_URL` readable at runtime (accepted, decision 5); tokens in Vercel request logs (accepted,
  decision 15); error alerting with the Sentry proposal (owner: production deployment); production
  backups beyond 6 h (owner: production deployment). Update "Last reviewed".
- `CLAUDE.md`: stack (Vercel Hobby `fra1`, Neon PG 17 `eu-central-1`, Upstash `eu-central-1`,
  Resend SMTP); email bullet (`SMTP_USER`/`SMTP_PASSWORD`, TLS rule); commands (`build:vercel`);
  env (`ALLOW_INDEXING` exception); architecture (`security-headers.ts`); rules (expand/contract,
  previews off, never "Redeploy" an old commit, never set `BETTER_AUTH_TRUSTED_ORIGINS`); pointer to
  `docs/deploy.md`.
- `.env.example`: `SMTP_USER`/`SMTP_PASSWORD`, `ALLOW_INDEXING`, and the `DIRECT_URL` note.
- `.claude/skills/migration/SKILL.md`: the expand/contract checklist item (step 3).

## Verification

- Steps 1–3: `/verify`. Step 2 also: local `next build`/`next start` with `curl.exe -sI`, and a
  Playwright click-through with zero CSP violations. Step 3: `npm run build` still works locally;
  `npm run build:vercel` refuses to run locally (no `VERCEL`).
- Step 5, on staging: the smoke-test checklist passes; the first deploy's build log shows
  `next build`, then "All migrations have been successfully applied"; a PR branch push creates no
  running Vercel deployment (it is listed as skipped or canceled, with no build).

## Deviations from the plan

Recorded after steps 1–4 and their review:

- **`ignoreCommand` instead of `git.deploymentEnabled`** (decision 3, step 3). Same outcome (only
  `main` builds), keyed on `VERCEL_ENV` rather than branch patterns. Cost: every non-`main` push
  shows a skipped or canceled deployment and a Vercel status on the PR, and briefly takes Hobby's
  single build slot while the repository is cloned.
- **Zod `jitless` in `src/instrumentation-client.ts`** (decision 12). Zod probes `Function("")` on
  its first object parse; without `'unsafe-eval'` the browser reports that as a CSP violation
  before Zod falls back. `z.config({ jitless: true })` in the browser skips the probe; server-side
  Zod is unchanged.
- **`src/lib/loopback.ts` (`isLoopbackHost`)** instead of exporting `LOOPBACK_HOSTS` from `env.ts`
  (step 1). `transports.ts` would otherwise import `env.ts` and validate the environment on import,
  including in the transport tests. It also accepts the bare `::1` that config files use.
- **`buildPlan` in `scripts/vercel-build-plan.ts`** (step 3), imported by the runner
  `scripts/vercel-build.ts`, so tests import the pure plan without the runner's `process.exit`.
- **SMTP port 2465 is implicit TLS too** (decision 9), so the Resend fallback port works.
- **Runbook corrections** (step 4): the app role's password is set with `\prompt` and
  `ALTER ROLE fitgate_app PASSWORD :'pw'`, not `\password` (decision 2), because Neon refuses
  client-hashed passwords; the Vercel project is imported with no variables (the first build stops
  at `DIRECT_URL is not set`), the variables are added Production-only in Settings, and that `main`
  deployment is redeployed; psql connections add `channel_binding=require`.

## Out of scope

- Dependabot (own PR), admin 2FA, the custom domain, Stripe, notifications and Vercel Cron, the
  responsive pass.
- Sentry or any new dependency (decision 15: moved to the production deployment's known gaps).
- Runtime PR previews (decision 3; option (b) later if missed).
- `@vercel/functions` `attachDatabasePool` for pool cleanup on Fluid compute: a new dependency.
  Watch Neon connection counts during step 5 instead.
- Production's release flow, backups policy and HSTS preload (production plan).
