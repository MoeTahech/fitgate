# Deploy runbook: staging on Vercel

Plan and reasons: [`plans/staging-deploy.md`](plans/staging-deploy.md) (decision numbers below
refer to it). This page has the exact steps. It never holds a secret value: each row says where a
value comes from. Secrets go only into the Vercel dashboard or a password manager, never into a
chat, a commit, `.env` or a shell history.

Staging is one Vercel project (`racklane`) whose Vercel "Production" environment deploys `main`.
The real production deployment will be a second project with its own database, Redis, email key
and secrets (decision 1).

| Service | Plan | Region | Name |
|---|---|---|---|
| Vercel | Hobby (non-commercial use only) | functions in `fra1` (`vercel.json`) | `racklane` |
| Neon | Free | AWS `eu-central-1` (Frankfurt), Postgres 17 | `racklane-staging`, database `fitgate` |
| Upstash Redis | Free | primary `eu-central-1`, no read regions | `racklane-staging` |
| Resend | Free, test mode (no domain yet) | not regional until a domain is verified | API key `racklane-staging` |

Last done: _not yet_ (fill in the date after the first deploy).

## 1. Accounts

- Turn on two-factor authentication on GitHub, Vercel, Neon, Upstash and Resend.
- Turn on the usage and billing emails in Neon, Upstash and Resend (they are the only alerting
  for now, decision 15).

## 2. Neon (database)

1. Create a project `racklane-staging`: Postgres **17**, AWS **eu-central-1**, database name
   `fitgate`. Note the owner role in the connection details (default `neondb_owner`; if it is
   different, use that name below).
2. From the connection details, note two hosts: the **direct** host (`ep-<id>.eu-central-1.aws.neon.tech`)
   and the **pooled** host (`ep-<id>-pooler.eu-central-1.aws.neon.tech`). The app waits up to
   10 s to start a transaction and 8 s for a connection (`src/lib/db.ts`), so the first request
   after Neon autosuspends wakes the compute instead of failing with P2028.
3. Generate the app role's password (48 hex characters, 192 bits; Neon refuses SQL-set passwords
   under 60 bits of entropy, check its "Manage roles" docs if that changes). Put it straight into
   your password manager:

   ```powershell
   node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
   ```
4. Connect as the owner with psql from Docker (psql prompts for the owner password from the Neon
   console; nothing lands in the SQL editor's history):

   ```powershell
   docker run --rm -it postgres:17 psql "host=<direct host> dbname=fitgate user=neondb_owner sslmode=require channel_binding=require"
   ```
5. Create the app role. It is created in SQL, not in the console, because console roles join
   `neon_superuser` (decision 2). Don't use psql's `\password`: it hashes the password on the
   client, and Neon refuses hashed passwords because it checks each password's entropy, so the
   password must arrive in plain text. `\prompt` reads it into a psql variable instead (not into
   the psql history; the `--rm` container is removed on exit anyway). Paste the three blocks one
   at a time: a pasted block would feed its next line to `\prompt` as the password.

   First block; at the prompt, paste the hex password (it is shown on screen) and press Enter:

   ```sql
   \set ON_ERROR_STOP on
   CREATE ROLE fitgate_app LOGIN;
   \prompt 'fitgate_app password: ' pw
   ```

   Second block. It must print `ALTER ROLE` and nothing else; on an error, fix it and run this
   block again before going on:

   ```sql
   ALTER ROLE fitgate_app PASSWORD :'pw';
   \unset pw
   ```

   Third block, the grants:

   ```sql
   GRANT CONNECT ON DATABASE fitgate TO fitgate_app;
   GRANT USAGE ON SCHEMA public TO fitgate_app;
   ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
     GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO fitgate_app;
   ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
     GRANT USAGE, SELECT ON SEQUENCES TO fitgate_app;
   \q
   ```

   The default privileges apply to the tables the first deploy's migrations create, so this step
   must come before the first deploy.
6. Test the app role through the **pooled** host. It must print `fitgate_app`:

   ```powershell
   docker run --rm -it postgres:17 psql "host=<pooled host> dbname=fitgate user=fitgate_app sslmode=require channel_binding=require" -c "SELECT current_user"
   ```

   A password authentication error here means the `ALTER ROLE` in step 5 didn't apply: connect as
   the owner again and rerun the first block's `\prompt` line and the second block.

## 3. Upstash (Redis)

Create a Redis database `racklane-staging`: primary region `eu-central-1`, no read regions, TLS
on. Copy the REST URL and REST token into your password manager. One database per environment:
the token is scoped to its database.

## 4. Resend (email)

Sign up with your own address (test mode delivers only to it). Create an API key
`racklane-staging` with **Sending access** only. When a domain is verified later, restrict the key
to it and pick region `eu-west-1`.

## 5. Vercel (app)

1. Install the Vercel GitHub app for `MoeTahech/racklane` only (not all repositories).
2. Import the repository as project `racklane`. Framework Next.js. Leave Build Command and
   Ignored Build Step on their defaults: `vercel.json` sets both (`npm run build:vercel`, and
   an `ignoreCommand` that logs `VERCEL_ENV`, `VERCEL_TARGET_ENV` and the branch, then exits 1
   (build) when `VERCEL_ENV` is `production` or the branch is `main`, and 0 (skip) otherwise).
   If the step misbehaves, a manual Redeploy must untick "Use project's Ignore Build Step".
   Production Branch: `main`. Add **no** environment
   variables on the import screen: variables entered there are not limited to Production, so
   the owner `DIRECT_URL` and every secret would also land in Preview and Development. Deploy
   starts the first production build right away; it fails at
   `[vercel-build] DIRECT_URL is not set` before `next build`, so nothing migrates.
3. Settings → Environment Variables: add the variables below, each with only **Production**
   ticked (untick Preview and Development). Mark every secret **Sensitive**.
4. Settings to check before the next deploy:
   - Build and Deployment → Node.js Version shows 24.x (from `engines.node`).
   - Environment Variables → "Automatically expose System Environment Variables" is on
     (`VERCEL`, `VERCEL_ENV` are needed by the build script and `env.ts`).
   - Deployment Protection → Vercel Authentication: **All Deployments** (decision 13). Create a
     "Protection Bypass for Automation" secret and keep it in your password manager (for `curl`).
   - Vercel Toolbar: off for Production.
   - Notifications: failed deployments on.
   - Git → Fork Protection stays on.
5. Deployments → the failed `main` deployment from step 2 → Redeploy. It is the current `main`
   commit, so its migrations folder is current (unlike an old commit, section 9). This build
   reads the variables and migrates (section 6, step 4).

### Environment variables (Production only)

| Variable | Value comes from | Sensitive |
|---|---|---|
| `DATABASE_URL` | Neon pooled host, user `fitgate_app` and its password: `postgresql://fitgate_app:<password>@<pooled host>/fitgate?sslmode=require` | yes |
| `DIRECT_URL` | Neon direct host, owner role: `postgresql://neondb_owner:<password>@<direct host>/fitgate?sslmode=require` (migrations only, decision 5) | yes |
| `BETTER_AUTH_SECRET` | new: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` | yes |
| `HASH_SECRET` | new, same command (a different value) | yes |
| `BETTER_AUTH_URL` | `https://<project>.vercel.app` (the production alias, no trailing slash) | no |
| `UPSTASH_REDIS_REST_URL` | Upstash REST URL | no |
| `UPSTASH_REDIS_REST_TOKEN` | Upstash REST token | yes |
| `EMAIL_TRANSPORT` | `smtp` | no |
| `SMTP_HOST` | `smtp.resend.com` | no |
| `SMTP_PORT` | `465` (implicit TLS) | no |
| `SMTP_USER` | `resend` | no |
| `SMTP_PASSWORD` | the Resend API key | yes |
| `EMAIL_FROM_ADDRESS` | `onboarding@resend.dev` (until a domain is verified) | no |

Never set: `CLIENT_IP_HEADER` (on Vercel, production forces `x-vercel-forwarded-for` and refuses
`x-forwarded-for`), `ALLOW_INDEXING` (only the future production project), `BETTER_AUTH_TRUSTED_ORIGINS`
(it would widen the trusted origins), `VERCEL` (Vercel sets it), `TEST_DATABASE_URL`, `POSTGRES_*`,
`SRH_TOKEN`.

## 6. First deploy, in this order

1. Neon role, grants and the pooled connection test (section 2).
2. Import without variables (section 5, step 2). The first build fails at
   `DIRECT_URL is not set`; nothing migrates.
3. Environment variables, Production only, and the settings check (section 5, steps 3 and 4).
4. Redeploy that `main` deployment (section 5, step 5). The build log shows
   `[vercel-build] npm run build`, then `[vercel-build] npm run db:deploy` and
   "All migrations have been successfully applied."
5. As the owner (psql as in section 2, step 4), lock down the audit log and the migrations table
   for the app role:

   ```sql
   REVOKE ALL ON "_prisma_migrations" FROM fitgate_app;
   REVOKE UPDATE, DELETE ON "audit_logs" FROM fitgate_app;
   ```

   Run these again after any later migration that drops and recreates either table.
6. Seed and first admin from your machine (decision 7). This reads the app role's pooled URL
   without echoing it or saving it in the history, refuses anything that isn't a Neon URL (an
   empty value would fall back to `.env` and seed your local database), and always removes it:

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

   Use an alias for the admin's email if the probe in section 7 shows plus-addresses don't
   arrive; the admin is created verified and needs no email.
7. Sign in at `https://<project>.vercel.app` (Vercel asks you to sign in to Vercel first).

### Origins

Only the production alias `https://<project>.vercel.app` (`BETTER_AUTH_URL`) works for sign-in.
The per-deployment URLs (`<project>-<hash>-….vercel.app`) fail Better Auth's origin check by
design. Never "fix" that with `trustedOrigins` or `BETTER_AUTH_TRUSTED_ORIGINS`: open the alias.

## 7. Smoke test

Record results and the date in the follow-up PR (plan step 5).

- [ ] **Plus-address probe:** sign up as `<you>+probe@<your domain>`. Note whether the
      verification email arrives. If it does, every test account is a plus-address of your inbox.
      If not (decision 10): your real address is the account whose emails are tested; other
      accounts sign up on an alias and are marked verified in the Neon SQL editor
      (`UPDATE users SET email_verified = true WHERE email = '<alias>';`). That is staging test
      data only, never done on production.
- [ ] **Refused recipient:** for a sign-up Resend refuses, note whether the user row exists, what
      the sign-up page shows, and that the runtime log line `[email] delivery failed` holds no
      address (only `name`, `code`, `responseCode`, `command`).
- [ ] Sign up with your real address → verification email arrives → verify → sign in.
- [ ] Admin sign-in, then every admin page (members, memberships, payments, users, trainers).
- [ ] A manual payment for a member, then its audit row in the Neon SQL editor:
      `SELECT action, created_at FROM audit_logs ORDER BY created_at DESC LIMIT 5;`
- [ ] A Day Pass is refused after closing (after 23:00 Mon–Sat or 20:00 Sun, Beirut time).
- [ ] Rate limit: 6 wrong passwords for one email → 429 with `Retry-After`. The Upstash data
      browser shows only hashed keys.
- [ ] The sign-in limiter is keyed on the real client IP. Vercel's edge overwrites a
      client-sent `x-forwarded-for`, so the fake values below never reach the app and this can't
      show whether a spoofed header would be trusted. The protection against that is `env.ts`:
      on Vercel, production forces `x-vercel-forwarded-for` and refuses
      `CLIENT_IP_HEADER=x-forwarded-for`. Bypass secret read without echoing it:

      ```powershell
      $secure = Read-Host "Protection bypass secret" -AsSecureString
      $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
      try { $bypass = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr); Remove-Variable secure, bstr }
      try {
        1..6 | ForEach-Object {
          curl.exe -s -o NUL -w "%{http_code}`n" -X POST "https://<project>.vercel.app/api/auth/sign-in/email" `
            -H "x-vercel-protection-bypass: $bypass" -H "content-type: application/json" `
            -H "origin: https://<project>.vercel.app" -H "x-forwarded-for: 1.2.3.$_" `
            --data '{\"email\":\"nobody@example.com\",\"password\":\"wrong-password-123\"}'
        }
      } finally { Remove-Variable bypass }
      ```

      The sign-in limit is 5 per IP and email in 15 minutes, so the 6th response is `429`. If
      all six are `401`, the limiter isn't working (for example no client IP was resolved): stop
      and investigate.
- [ ] Headers (same `$bypass` pattern): `curl.exe -sI -H "x-vercel-protection-bypass: $bypass"
      https://<project>.vercel.app/sign-in` shows `Content-Security-Policy`,
      `Strict-Transport-Security: max-age=63072000; includeSubDomains`, `X-Frame-Options: DENY`,
      `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`,
      `Permissions-Policy` and `X-Robots-Tag: noindex, nofollow`; `/invite/membership/x` shows
      `Referrer-Policy: no-referrer`.
- [ ] Browser console on a few pages (sign-in, account, an admin dialog): no CSP violations.
- [ ] Runtime logs (Vercel → Logs, kept 1 hour on Hobby) from the test hold no emails, tokens or
      links.
- [ ] Couples flow: an alias owner gets a membership by manual payment, invites your real
      address, which receives the link and accepts.
- [ ] A push to a non-`main` branch creates no running deployment: Vercel lists it as skipped or
      canceled (`ignoreCommand`), with no build.
- [ ] Neon → Monitoring: connection count stays low (no pool leak).

## 8. Backups

Neon Free restores to any point in the last 6 hours. Enough for staging; production needs more
(decision 16).

**Test restore** (once, during the first smoke test; record the date here: _not yet_):

1. Neon → Branches → Create branch from `main` at a point in time about 1 hour back.
2. In that branch's SQL editor: `SELECT count(*) FROM plans;` and check one known row
   (`SELECT name FROM plans ORDER BY name LIMIT 3;`).
3. Delete the branch.

**Real restore:** Neon → Restore → restore the `main` branch to a point in time. Neon keeps the
pre-restore state as a backup branch. The restored `_prisma_migrations` is older too, and the live
deployment now runs current code against the older schema. Right away, redeploy the current
`main` commit (Vercel → Deployments → the current production deployment → Redeploy): its
migrations folder is current, so it re-applies the newer migrations. Once that deployment is
live, run the `REVOKE`s from section 6 again.

## 9. Rollback and failed migrations

- **Bad deployment:** Vercel → Deployments → the previous production deployment → Instant
  Rollback. No rebuild, so no migration runs. While rolled back, new pushes to `main` are not
  promoted automatically; undo the rollback (or promote a new deployment) once fixed.
- **Never "Redeploy" an old commit:** it rebuilds, and the build runs `migrate deploy` with an
  older migrations folder.
- Migrations are forward-only and backward compatible (expand/contract, decision 6): a bad
  migration is fixed by a new one.
- **Failed migration (P3009):** deploys fail until it is resolved. Fix the database by hand (psql
  as the owner), then mark the migration from your machine. Replace `<name>` and choose
  `--rolled-back` (the migration did not apply and will run again) or `--applied` (you completed
  it by hand):

  ```powershell
  $secure = Read-Host "Staging DIRECT_URL (owner role, direct host)" -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try {
    $env:DIRECT_URL = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    $env:DATABASE_URL = $env:DIRECT_URL
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    Remove-Variable secure, bstr
  }
  try {
    if (-not ($env:DIRECT_URL -like "*.neon.tech*") -or ($env:DIRECT_URL -like "*-pooler*")) { throw "Not a direct Neon connection string; nothing was run." }
    npx prisma migrate resolve --rolled-back <name>
    if ($LASTEXITCODE -ne 0) { throw "migrate resolve failed (exit $LASTEXITCODE)" }
  } finally {
    Remove-Item Env:DIRECT_URL, Env:DATABASE_URL -ErrorAction SilentlyContinue
  }
  ```

  Then redeploy the current `main` commit (that one may be redeployed: its migrations folder is
  current).

## 10. Moving to `staging.<domain>` later

Configuration only: add the domain in Vercel and its DNS records; set `BETTER_AUTH_URL` to
`https://staging.<domain>`; verify the sending subdomain in Resend (region `eu-west-1`), restrict
the API key to it and set `EMAIL_FROM_ADDRESS` to an address on it; redeploy.
