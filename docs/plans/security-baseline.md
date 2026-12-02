# Plan: Security baseline

Branch: `feat/security-baseline`, from `main` at `12aabe2` (PR #15 merged).

Checked against the Better Auth 1.7.27 source: `better-auth/dist/plugins/haveibeenpwned/index.mjs`
(and `.d.mts`), `api/routes/sign-up.mjs`, `api/routes/password.mjs`, `api/routes/sign-in.mjs`,
`context/helpers.mjs` (`runPluginInit`), `@better-auth/core/dist/context/endpoint-context.mjs`,
`@better-auth/core/dist/env/logger.mjs`, and `@better-fetch/fetch` (how it picks `fetch`). No
dependency changes.

## Goal

1. Sign-up, password reset (and change password, see decision 2) refuse passwords that appear in
   the Have I Been Pwned corpus. They fail open when HIBP can't be reached.
2. A `SECURITY.md` that says how to report a vulnerability.
3. `docs/security.md`: a short threat model and the OWASP Top 10 mapped to the code, with the
   known gaps and which PR owns each one.
4. `docs/spec.md` and `CLAUDE.md` describe the result.

## Findings that shape the decisions

- **The plugin exists:** `better-auth/plugins/haveibeenpwned` is a public export entry. It exports
  `haveIBeenPwned(options)` and `isPasswordCompromised(password)`. Options are only
  `paths`, `customPasswordCompromisedMessage` and `enabled`. Default paths: `/sign-up/email`,
  `/change-password`, `/reset-password`, plus email-OTP, phone and admin-plugin paths we don't mount.
- **How it works:** in `init` it wraps `ctx.password.hash`. When the current endpoint's path is in
  `paths`, it SHA-1s the password and sends the first 5 hex characters to
  `https://api.pwnedpasswords.com/range/<prefix>` (`Add-Padding: true`). Then it either throws
  `APIError BAD_REQUEST { code: "PASSWORD_COMPROMISED" }` or calls the original hash.
- **It fails closed:** any fetch error, non-2xx status or malformed body becomes
  `APIError("INTERNAL_SERVER_ERROR", "Failed to check password…")`. There is no option to change
  that. The fetch also has **no timeout**, so a hanging HIBP hangs the sign-up.
- **Plugins compose in order:** `runPluginInit` runs each plugin's `init` and `Object.assign`s its
  `context`. So a wrapper can capture `ctx.password.hash` before it calls the plugin's `init`.
- **The plugin needs an endpoint context:** its hash calls `getCurrentAuthEndpointContext()`, which
  *throws* outside a request. `bootstrapAdmin` (`src/lib/services/bootstrap-admin.ts`) calls
  `auth.$context.password.hash` from the CLI, so the plugin alone would break
  `npm run auth:create-admin`. `getCurrentAuthEndpointContext` lives in `@better-auth/core`, which is
  not our dependency, so we can't import it.
- **No enumeration through the check:** with `requireEmailVerification`, sign-up hashes the password
  on the existing-email path too, before `onExistingUserSignUp`. So a breached password gets the same
  400 for a new or an existing address, and no "already registered" email goes out. Sign-in also
  calls `hash` for unknown emails (timing), but `/sign-in/email` is not in `paths`, so it never
  checks. Reset hashes after it validates the token and before it consumes it, so a refused
  password leaves the link usable.
- **`betterFetch` reads `globalThis.fetch` at call time**, so tests can replace `fetch`.
- **`/change-password` is mounted** (it's a core endpoint in `better-auth/api`) and any signed-in
  user can call it. There's no UI for it yet.
- **The Better Auth logger defaults to `warn`.** Its info line "Sign-up attempt for existing email:
  …" contains the email, so the level must stay at `warn` or above (goes in `docs/security.md`).

## Every place Better Auth 1.7.27 sets a password

Found by searching `better-auth/dist` for `password.hash`, `updatePassword`, `linkAccount` and
credential account writes, and by checking which endpoints we mount (core routes plus `nextCookies`;
no admin, email-OTP, phone-number or anonymous plugin). Our code (`src`, `scripts`, `prisma`) calls
none of the server APIs below except `bootstrapAdmin`.

| Surface | Sets a password? | Checked? |
|---|---|---|
| `POST /sign-up/email` (`signUpEmail`; `routes/sign-up.mjs`) | Yes, new users; also hashes on the existing-email path (timing) | **Yes** (plugin path) |
| `POST /reset-password` (`resetPassword`; `routes/password.mjs`) | Yes | **Yes** (plugin path) |
| `POST /change-password` (`changePassword`; `routes/update-user.mjs`) | Yes. Needs a session; hashes the new password *before* it verifies `currentPassword` | **Yes** (plugin path, decision 2). Only a signed-in user sees the breached error, so it reveals nothing new |
| `setPassword` (`routes/update-user.mjs`, `createAuthEndpoint.serverOnly`) | Yes, but only for a user with no credential password (social sign-in) | **No:** server-only, not reachable over HTTP, our code never calls it, and we have no social sign-in. If it's ever used, add `/set-password` to `BREACHED_PASSWORD_PATHS` |
| `POST /sign-in/email` (`routes/sign-in.mjs`) | No: hashes only to equalize timing for unknown emails | **No:** not a password change; checking would leak which emails exist |
| `POST /verify-password` | No (verifies only) | n/a |
| `internalAdapter.updatePassword`, `internalAdapter.linkAccount` / `createAccount` with a password (server APIs on `auth.$context`) | Yes, take an already hashed password | **No:** server-only, our code never calls them. The caller hashes; nothing to hook |
| `auth.$context.password.hash` called directly (`bootstrapAdmin`) | Yes (the first admin) | **Yes**, explicitly through `isBreachedPassword` (decision 5); no endpoint context, so the plugin can't |
| Admin plugin `/admin/create-user`, `/admin/set-user-password`; `/email-otp/reset-password`; `/phone-number/reset-password` | Would | **Not mounted.** If one of those plugins is added, its path goes into `BREACHED_PASSWORD_PATHS` in the same PR |

`src/lib/auth/breached-password.test.ts` pins `BREACHED_PASSWORD_PATHS` to exactly the three
checked paths, so adding or removing one is a deliberate change.

## Decisions

| # | Decision |
|---|---|
| 1 | **Fail open by wrapping the plugin; no own HIBP client.** New `src/lib/auth/breached-password.ts` (server-only) exports `breachedPasswordCheck()`. It returns `haveIBeenPwned({ paths })` with its `init` wrapped: capture `plainHash = ctx.password.hash`, run the plugin's `init(ctx)`, and return its `password` with `hash = withFailOpen(checkedHash, plainHash)`. Keeping the plugin's `id` and `$ERROR_CODES` keeps the error code typed.<br><br>**Revised after code review (2026-12-02):** `breachedPasswordCheck()` now returns `{ plugin, hashWithoutCheck }`. The plugin's `init` runs over a copy of `ctx` whose hash is a no-op, so the plugin's own hash is only its path filter and the HIBP lookup. The captured `ctx.password.hash` (the configured hasher, since the plugin is first in `plugins`) runs once afterwards and is exposed as `hashWithoutCheck`. |
| 2 | **Paths: `/sign-up/email`, `/reset-password`, `/change-password`.** The brief names sign-up and reset. `/change-password` is in because it's reachable today without UI and would otherwise bypass the check: sign up with a good password, then change it to a breached one through the API. It's one string; drop it if you'd rather keep the scope exact. |
| 3 | **`withFailOpen(checkedHash, plainHash, { timeoutMs, onUnavailable })`** is a pure, exported function. It runs `checkedHash(pw)` and races it against `BREACH_CHECK_TIMEOUT_MS` (3000). **It sorts errors by the plugin's error code, never by message text.** The plugin throws exactly two `APIError`s (`better-call`'s `APIError` keeps the body as given): breached is `APIError.from("BAD_REQUEST", { code, message })` with `body.code === "PASSWORD_COMPROMISED"`, and "could not check" is `new APIError("INTERNAL_SERVER_ERROR", { message })`, whose body has **no** `code`. Rules: (a) `isAPIError(e)` and `body.code` equals the plugin's own `$ERROR_CODES.PASSWORD_COMPROMISED.code` (read from the plugin object, not a literal) → rethrow, the password is refused. (b) `isAPIError(e)`, `status === "INTERNAL_SERVER_ERROR"` and `body.code === undefined`, or the timeout → `onUnavailable(reason)`, then `plainHash(pw)`. (c) Anything else is rethrown (an unknown failure fails closed). After a timeout the late promise gets a no-op `.catch`. If it finishes, it computes one more scrypt hash that is thrown away; that's an accepted cost in a rare case. The timer is cleared when the check settles.<br><br>**Revised after code review (2026-12-02):** the signature is now `withFailOpen(check, hash, options)`. Only `check` (the lookup) races the timeout; `hash` runs once afterwards, both after a clean answer and after a fail-open. A slow hash no longer counts toward the timeout, and a late answer is ignored without a second hash. `isPasswordCompromised` takes no abort signal, so a timed-out lookup request still runs to completion, but nothing is done with its result. |
| 4 | **One log line, no personal data:** `console.warn("[auth] breached-password check unavailable (<timeout\|unreachable>); password accepted")`. It never logs the error object, the URL (hash prefix), the password or the email. The prefix matches `[email]` in `src/lib/email/send.ts`. |
| 5 | **First admin: checked too (your call).** `bootstrapAdmin` hashes with `hashPassword` from `better-auth/crypto`. That's Better Auth's default hasher, and `server.ts` sets no custom one, so the existing "admin can sign in" test proves they match. Before hashing, it calls `isBreachedPassword(password)` from the same module: the plugin's `isPasswordCompromised` under the same timeout and log line, returning `false` when HIBP can't be reached. A breached password → new `BootstrapError("PASSWORD_BREACHED")`. The CLI prints "This password appears in a known data breach. Choose a different one."<br><br>**Revised after code review (2026-12-02):** `bootstrapAdmin` now hashes with `hashPasswordWithoutBreachCheck` from `server.ts`, which is Better Auth's configured hasher (captured by the plugin), not `hashPassword`, so a custom `password.hash` would apply to the first admin too. It checks ADMIN_EXISTS and EMAIL_TAKEN before the HIBP lookup and again under the advisory lock. The CLI shows `BREACHED_PASSWORD_MESSAGE`. |
| 6 | **Copy is client-side, by code.** `client-errors.ts` gets `BREACHED_PASSWORD_MESSAGE` ("This password has appeared in a data breach, so it's easy to guess. Choose a different one.") and `isBreachedPasswordError(error)` (`error?.code === "PASSWORD_COMPROMISED"`; named differently from the server's `isBreachedPassword(password)`). Sign-up and reset forms show it as the **password field's** error through `showFieldErrors(form, { password: … }, setErrors)`, so focus moves to the field and the error is read out. Capture `event.currentTarget` before the `await`. On reset this check comes before the `LINK_INVALID` fallback. The typed password stays in the field. |
| 7 | **Accepted trade-off:** refused attempts count against the per-IP limits (sign-up 5 / hour, reset 10 / 15 min). Recorded in `docs/security.md`, not changed. |
| 8 | **Tests never reach the network.** `tests/setup.ts` installs a `fetch` guard from new `tests/support/outbound-fetch.ts`. Requests to `api.pwnedpasswords.com` are answered by a controllable fake. The guard allows by **hostname only, never by port** (CI publishes services on other ports than compose): `localhost`, `127.0.0.1` and `[::1]` (SRH, Mailpit) pass through to the real `fetch` on any port. Any other host throws `Outbound request to <host> blocked in tests`. The fake defaults to "clean": a padded body with only unrelated suffixes. Helpers: `pwned.breached(password, count)` (answers with the password's real SHA-1 suffix, computed with `node:crypto`), `pwned.malformed(password)` (the password's suffix with an invalid count, which the plugin itself rejects; it takes the password because the plugin validates only the matching line), `pwned.unavailable("network" \| 500 \| 503 \| "hang")` (`hang` returns a promise that settles only on abort), `pwned.requests()` (calls since the last reset, prefixes only), `pwned.reset()` (in `afterEach` in `setup.ts`). The guard is built by `createGuardedFetch(passThrough)`, so the hostname rules are unit-tested with a stub, without opening sockets. The timeout is covered by a unit test on `withFailOpen` (small `timeoutMs`) and by one integration test that waits the real 3 s (per-test timeout 10 s). |
| 9 | **SECURITY.md:** report through GitHub private vulnerability reporting (`https://github.com/MoeTahech/racklane/security/advisories/new`), never a public issue. Supported version: `main` (and whatever is deployed from it); no releases. No bug bounty. Say what to include and that the owner aims to acknowledge within 7 days, best effort (a solo project, no SLA). **Your action in GitHub:** turn on Settings → Security → Private vulnerability reporting. |
| 10 | **OWASP Top 10:2025** is the checklist edition (A01 Broken Access Control, A02 Security Misconfiguration, A03 Software Supply Chain Failures, A04 Cryptographic Failures, A05 Injection, A06 Insecure Design, A07 Authentication Failures, A08 Software or Data Integrity Failures, A09 Security Logging and Alerting Failures, A10 Mishandling of Exceptional Conditions). Step 4 checks the list against owasp.org before writing. |
| 11 | **Admin search keeps `?q=` in the URL** (`/admin/members`, `/admin/users`). Reasons: the GET form works without script, search results can be bookmarked, reloaded and paginated, and the back button works. The value is typed by an admin, not built from stored data. Exposure: the URL can reach the browser history, Vercel request logs and the `next` sign-in return path. Browsers already send only the origin cross-site by default. An explicit `Referrer-Policy: strict-origin-when-cross-origin` comes with the staging security headers. Recorded in `docs/security.md`; it replaces the "flagged for a decision later" line in `deploy-tradeoffs.md` Out of scope, with a one-line pointer. |

## Steps

Each step is one conversation and one commit, ends with `/verify`, and stops before committing.

### Step 1: Test network guard (`test: block outbound network in tests`). Suits Sonnet.

- New `tests/support/outbound-fetch.ts` (decision 8): guard plus the `pwned` fake.
- `tests/setup.ts`: install the guard once per worker; `afterEach(() => pwned.reset())`.
- New `tests/support/outbound-fetch.test.ts`: the installed global lets a real loopback request
  through (Mailpit API). With `createGuardedFetch(stub)`: allowed by hostname on any port
  (`localhost:5433`, `127.0.0.1:65000`, `[::1]:8025`, no port) for string, `URL` and `Request`
  inputs. Blocked without calling the stub: `example.com`, `localhost.example.com`, `127.0.0.2`. The
  HIBP fake answers clean by default and with the right suffix for `breached`; `malformed` returns
  a bad count for that suffix; `unavailable(500)` / `(503)` give that status, `network` rejects,
  `hang` settles only on abort; `requests()` records prefixes; `reset` restores the default.
- The whole suite stays green, which shows no test reaches the internet today.

### Step 2: Breached-password check (`feat: refuse breached passwords on sign-up and reset`). Opus.

- New `src/lib/auth/breached-password.ts`: `BREACHED_PASSWORD_PATHS`, `BREACH_CHECK_TIMEOUT_MS`,
  `withFailOpen`, `breachedPasswordCheck()`, `isBreachedPassword()` (decisions 1-5).
- `src/lib/auth/server.ts`: `plugins: [breachedPasswordCheck(), nextCookies()]` (`nextCookies` stays
  last).
- Tests:
  - New `src/lib/auth/breached-password.test.ts` (`withFailOpen` with fake hashes): clean → the
    checked hash; compromised (code `PASSWORD_COMPROMISED`) → rethrown, plain hash not called;
    500 without a code → plain hash plus one `onUnavailable("unreachable")`; a 500 **with** a
    code, a 400 without the breached code, and a plain `Error` whose message reads like the
    plugin's "Failed to check password" → all rethrown (proves the sort is by code and status, not
    text); hang with `timeoutMs: 20` → plain hash plus `onUnavailable("timeout")`.
    `BREACHED_PASSWORD_PATHS` equals the three paths. `isBreachedPassword`: true, false,
    unreachable → false plus one log line.
  - `src/lib/auth/auth.test.ts`, new `describe("breached passwords")`, through the route handler:
    - **breached:** sign-up → 400 `PASSWORD_COMPROMISED`, no user row, no Mailpit message. The same
      with an already registered email (no enumeration, no "already registered" email). Reset with a
      breached password → 400 `PASSWORD_COMPROMISED`, then the **same token** works with a clean one.
      Change password with a breached new password (signed-in session) → 400, old password still
      signs in.
    - **clean:** sign-up → 200, the fake saw exactly one request.
    - **could not check**, side by side, each: sign-up → 200, the user exists, and a
      `console.warn` spy shows exactly one call, containing neither the email nor the password:
      HIBP answers **500**; HIBP answers 503; network error (unreachable); malformed body;
      **timeout** (`hang`; waits the real 3 s, per-test timeout 10 s).
    - Sign-in with an unknown email → no HIBP request.
  - Existing tests pass unchanged on the clean default.

### Step 3: Admin bootstrap and form copy (`feat: breached-password copy and admin check`). Suits Sonnet.

- `src/lib/services/bootstrap-admin.ts`: the `isBreachedPassword` check and the `PASSWORD_BREACHED`
  code (decision 5). The hasher is already switched to `hashPassword` in step 2, because the plugin
  broke `bootstrapAdmin` as soon as it was mounted. `scripts/create-admin.ts`: its message.
- `src/lib/auth/client-errors.ts`: decision 6. `sign-up-form.tsx`, `reset-password-form.tsx`: the
  field error.
- Tests: `bootstrap-admin.test.ts`:
  - **bootstrap then sign in through the route handler:** the existing "creates a verified admin
    who can sign in" case already calls `bootstrapAdmin`, then `POST` from
    `@/app/api/auth/[...all]/route` on `/api/auth/sign-in/email` → 200. It stays, and gains a
    wrong-password sign-in → 401, so it proves `hashPassword` matches the hasher Better Auth
    verifies with (the hasher change from step 2).
  - breached → `PASSWORD_BREACHED`, no user, no audit row.
  - HIBP unreachable → admin created, one log line, and the same route-handler sign-in → 200.

  New
  `src/lib/auth/client-errors.test.ts` (code mapping; rate limit still wins). The forms' submit
  behaviour is checked by hand (it needs a browser).

### Step 4: SECURITY.md and docs/security.md (`docs: security policy and threat model`). Opus.

- `SECURITY.md` (decision 9).
- `docs/security.md`, short:
  - **Assets:** member personal data (names, emails, membership and payment history), credentials
    and sessions, admin privileges, audit log integrity, invite and reset tokens, money records.
  - **Attackers:** anonymous internet users (credential stuffing, sign-up abuse, token guessing);
    a signed-in member reaching other members' data or admin actions (IDOR, privilege
    escalation); a compromised member or admin account; supply chain (npm packages).
  - **Trust boundaries:** browser ↔ app (all input Zod-validated, server-side authorization);
    proxy headers (one validated client-IP header, `client-ip.ts`); app ↔ Postgres, Redis/SRH, SMTP
    (env-configured secrets); app → HIBP (5-char SHA-1 prefix only; no personal data); Proxy
    (`src/proxy.ts`) is a redirect, never an authorization decision.
  - **OWASP checklist:** one row per item with where the code handles it (e.g. A01: `guards.ts`
    `requireUser`/`requireRole`/`requirePageUser`, `authorizeOwnerOrAdmin`, admin layout gate,
    action role tests; A05: Prisma plus tagged `$queryRaw` only; A07: Better Auth, rate limits,
    breached-password check, last-admin guard; A09: `audit()` in the change's transaction, no
    personal data in logs, Better Auth logger at `warn`; A10: fail-open HIBP vs fail-closed
    authorization, Redis fallback limiter, `toMembershipError`) and its gaps.
  - **Known gaps and owners:** security headers and CSP (incl. `Referrer-Policy`), monitoring, and
    backups → staging plan (going live step 5); admin 2FA → own PR before production; manual IDOR
    pass + `/security-review` → before production; Dependabot → not planned yet; `/64` masking for
    the trial IP limit → follow-up from `deploy-tradeoffs.md`; refused breached passwords count
    against rate limits (decision 7).
  - **Decisions:** admin search `?q=` (decision 11); breached-password check fails open (why: HIBP
    is a hardening layer, and an outage must not block sign-up or reset).
- `docs/plans/deploy-tradeoffs.md`: a one-line pointer on the admin search bullet.

### Step 5: Spec and CLAUDE.md (`docs: record the security baseline`). Suits Sonnet.

- `docs/spec.md` Security: "Passwords on sign-up, reset and change are checked against Have I Been
  Pwned (k-anonymity, 5-char SHA-1 prefix); if the service can't be reached the password is
  accepted and the outage logged" and "Admin accounts get two-factor authentication before the
  production deployment (planned, own PR)". Pointers to `SECURITY.md` and `docs/security.md`.
  Going live: add admin 2FA as a step before the production deployment, and the manual IDOR pass +
  `/security-review` before it.
- `CLAUDE.md`: Auth bullet (`breached-password.ts`, plugin first in `plugins`, fail-open rule,
  `bootstrapAdmin` uses `hashPassword` because the plugin needs a request context); Testing bullet
  (the outbound-fetch guard in `tests/setup.ts`, `pwned` helpers, loopback hostnames `localhost`,
  `127.0.0.1`, `[::1]` allowed on any port, other hosts blocked; it covers `fetch` only, not
  `node:http`/`https` or raw sockets, so new code that reaches the network another way needs its
  own stub);
  Architecture pointer to `docs/security.md`; Conventions: keep the Better Auth logger at `warn` or
  above.

## Verification

- Steps 1-3: `/verify`. CI runs the same suite; the guard makes a stray real request fail loudly.
- By hand (step 3, `npm run dev`): sign up with `password1234` (breached) → field error on Password,
  focus there; with a random password → "Check your email". Reset with a breached password → field
  error, then the same link with a strong one works. With network off (or DNS to HIBP blocked),
  sign-up succeeds and the dev console shows the one warn line. `npm run auth:create-admin` on an
  empty dev DB with a breached password is refused.
- Step 4/5: read-through; links resolve.

## Out of scope

Security headers, CSP, Dependabot, 2FA, any dependency change, a change-password UI.
