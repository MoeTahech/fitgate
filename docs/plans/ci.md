# Plan: CI on GitHub Actions (Going live, step 1)

Branch: `ci/github-actions`, from `main` at `73383ea`. This plan is saved as `docs/plans/ci.md`
before step 1.

## Context

Nothing checks a PR before it reaches `main`: `/verify` runs only on the developer's Windows
machine. Going live step 1 (`docs/spec.md`) asks for CI that runs the type check, lint, tests
with Postgres and Redis, the build, and the migration drift check. The workflow must gate every
PR to `main`, use no repository secrets, pin everything it pulls, and leave the test suite
unchanged except for what CI needs. The result is one required status check in branch
protection.

It adds no npm dependencies. It needs no migration.

## Decisions

These were approved on 2026-11-29.

1. **Triggers.** `pull_request` (branches: `main`) and `push` (branches: `main`).
   `concurrency: { group: ci-${{ github.ref }}, cancel-in-progress: ${{ github.event_name == 'pull_request' }} }`,
   so pushes to `main` always finish and superseded PR runs are cancelled. Top-level
   `permissions: contents: read`; no job widens it. Every job runs on `ubuntu-24.04`, pinned
   rather than `ubuntu-latest`, so an image switch can't change CI silently. `timeout-minutes`:
   10 for `check`, 20 for `test`, 5 for the gate job. Because the workflow runs only on PRs to
   `main` and pushes to `main`, a branch's CI runs only once a PR is open: the owner pushes
   `ci/github-actions` and opens a draft PR after step 1.

2. **Node.** The one source of truth is `"engines": { "node": "24.x" }` in `package.json`. Local
   is 24.14.0. `actions/setup-node` reads it via `node-version-file: package.json` (it checks
   `engines.node`), and Vercel reads the same field for staging (Going live step 4). A `.nvmrc`
   would be a second copy that Vercel ignores. `cache: npm` keys on `package-lock.json`. Then
   `npm ci`. Its `postinstall` runs `prisma generate`, which is all the generated client needs
   (no DB). Step 1 confirms that it works with no `.env`: `prisma.config.ts` then reads
   `DATABASE_URL` from the job env, which the workflow always sets.

3. **Supply chain.** Actions pinned by full commit SHA with the tag in a comment, e.g.
   `actions/checkout@<sha> # v7.0.1`. Latest on 2026-11-29: `actions/checkout` v7.0.1,
   `actions/setup-node` v7.1.0 (`actions/cache` is not used: decision 7). Resolve each SHA at implementation time
   with `git ls-remote https://github.com/<repo> "refs/tags/<tag>^{}"`; the `^{}` dereferences
   annotated tags to the commit. Service images exactly as in `compose.yaml`: `postgres:17`,
   `redis:7.4-alpine`, `hiett/serverless-redis-http@sha256:5b0bb9239fce53abf87b2018a7a0deb9ec7bd900c5360738fe5fbeeb426f9150`,
   `axllent/mailpit:v1.34.0`. No third-party actions beyond `actions/*`. Dependabot for
   actions: see Follow-ups.

4. **Jobs** (workflow `CI`, file `.github/workflows/ci.yml`):
   - `check`: "Type check, lint, build". `npm ci` → `npx next typegen` (it also writes the
     git-ignored `next-env.d.ts`) → `npx tsc --noEmit` → `npm run lint` → `npm run build`.
     No services.
   - `test`: "Migrations and tests". Service containers, readiness wait, scratch-DB migration
     checks, then `npm test`.
   - `ci-passed` (`name: "CI passed"`): `needs: [check, test]`, `if: always()`. It fails unless
     both results are `success`. This is the single required status check, so renaming or
     adding jobs never touches branch protection.

   **The build goes in `check`, not `test`.** The build does not need the services. With Cache
   Components, prerendering builds only static shells; every session read sits behind
   `<Suspense>` + `io()`; the only `'use cache'` is the private `getCurrentUser`; `db.ts` creates
   the Prisma client without connecting. It does need real-looking env vars: prerendering
   evaluates modules that import `@/lib/env`, whose `parseEnv` throws at import, and
   `next build` runs with `NODE_ENV=production`, so the production refinements apply
   (`EMAIL_TRANSPORT=smtp`, and `BETTER_AUTH_URL` must be https or localhost). Building with no
   services proves this on every run, and it runs in parallel with the slow test job. If the
   build ever needs a service, it moves into `test`.

5. **Secrets.** None. A workflow-level `env:` block holds fixed dummy values, clearly labelled
   and reproducible:
   `POSTGRES_PASSWORD=ci-not-a-secret`, `BETTER_AUTH_SECRET=ci-only-not-a-secret-better-auth-000000`,
   `HASH_SECRET=ci-only-not-a-secret-hash-secret-0000000` (each ≥ 32 chars),
   `BETTER_AUTH_URL=http://localhost:3000`, `UPSTASH_REDIS_REST_URL=http://localhost:8079`,
   `UPSTASH_REDIS_REST_TOKEN=ci-not-a-secret-srh-token`, `EMAIL_TRANSPORT=smtp`,
   `SMTP_HOST=localhost`, `SMTP_PORT=1025`, `EMAIL_FROM=FitGate CI <no-reply@fitgate.local>`,
   `DATABASE_URL`/`TEST_DATABASE_URL` to `localhost:5432`, `NEXT_TELEMETRY_DISABLED=1`.
   Fixed dummies are simpler than generated ones: nothing is masked or random, and a failure
   reproduces locally. Service `env:` values are written literally, because the `env` context
   may not be available in `services` (checked in step 2).

   **How SRH reaches Redis:** the job runs on the runner VM, so tests reach every service
   through its published port on `localhost`. Actions also puts all service containers on one
   user-defined Docker network, where each container resolves by its service id. SRH therefore
   uses `SRH_CONNECTION_STRING: redis://redis:6379`, as in compose. Redis publishes no port.
   Actions has no `depends_on`, so before the DB steps a readiness step polls SRH (`curl` POST
   `["PING"]` with the bearer token, about 30 s budget). Postgres and Redis use `--health-cmd`
   options, which Actions waits for. If SRH starts before Redis is ready and does not recover,
   the fallback is to start SRH as a step with
   `docker run --network ${{ job.services.redis.network }} …` after Redis is healthy.

6. **Migration checks** (in `test`, before the suite, against a scratch database `fitgate_ci` on
   the same server, separate from `fitgate_test`):
   1. `npx prisma migrate deploy` with `DIRECT_URL` and `DATABASE_URL` pointing at
      `…/fitgate_ci`. Prisma creates the empty database and applies the full chain, raw SQL
      included. This is the "empty scratch DB" check.
   2. `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script --exit-code`
      on the same database. `--exit-code` exits 2 on a non-empty diff, failing the step with
      the SQL in the log. Step 2 first checks locally that it exits 0 against the dev DB, i.e.
      the current "empty migration" output.
   3. `npm run db:seed` on `fitgate_ci`, which proves the seed still fits the schema (useful
      before staging).

7. **Tests.** `npm test` unchanged. CI provides `TEST_DATABASE_URL=…/fitgate_test`, and global
   setup creates and migrates it. Portability is already fine: Mailpit helpers use
   `http://localhost:${MAILPIT_UI_PORT ?? 8025}` (`tests/support/mailpit.ts`,
   `src/lib/email/send.test.ts`), and CI publishes `8025:8025` and `1025:1025`. The
   file-scanning tests use `node:path` `join`/`sep`. Postgres is published on 5432 in CI
   (compose uses 5433 on the host only to avoid a native Postgres). Speed-ups were planned,
   then dropped after measuring the baseline run (see "Baseline and decision on speed-ups").
   What stays: separate parallel jobs (decision 4) and cancelling superseded PR runs
   (decision 1).

   **Baseline and decision on speed-ups (measured 2026-11-29, run on `a1b78af`).**

   | Job | Total | Of which |
   | --- | --- | --- |
   | `check` | 55 s | build 17 s |
   | `test` | 2 min 9 s | Vitest 71 s, migrations + drift check + seed 5 s |

   The jobs run in parallel, so a PR waits for `test`: about 2 min 10 s. That is fast enough, so
   both planned speed-ups are skipped:
   - Postgres data on tmpfs (`options: --tmpfs /var/lib/postgresql/data`). It could only trim
     part of the 71 s of Vitest, and it adds a service option to maintain.
   - `.next/cache` via `actions/cache`. The build is 17 s of the 55 s `check` job, which is not
     the slow job, so a cache could not shorten the wait. It would also add a cache key to keep
     right and one more action to pin.

   Revisit if `test` grows past about 5 minutes.

   Out of scope (changes tests or config): `pool`/isolation changes, sharding (one shared DB),
   test-file merging. See Follow-ups.

8. **Playwright MCP.** A project-scoped `.mcp.json`:
   `{ "mcpServers": { "playwright": { "command": "npx", "args": ["-y", "@playwright/mcp@<version>"] } } }`,
   pinned to an exact version (0.0.86 was `latest` on 2026-11-29). Step 4 confirms the current
   version with `npm view @playwright/mcp version` and pins that. No `cmd /c`. It's not an npm
   dependency, so `package.json` doesn't change. **Risk:** Claude Code's docs say native
   Windows needs `cmd /c` for `npx` servers, because `npx` is a `.cmd` shim. Step 4 tests it on
   Windows. If plain `npx` fails, the cross-platform fix is `"command": "node"` pointing at
   `node_modules/@playwright/mcp/cli.js`. That needs `@playwright/mcp` as an exact-pinned
   devDependency, which needs the owner's approval first. It uses the installed Chrome by
   default; if none is found, the step notes the browser install command. No Playwright Test,
   no E2E (milestone 5).

9. **Docs.** CLAUDE.md, the migration skill and the spec (step 5).

## Steps (one conversation each)

Each step ends with `/verify` where code changed, a small conventional commit, and a summary.
Claude never pushes. Steps 1-3 end with "ready to push", and the owner pushes.

1. **Node pin + `check` job.** Add `engines.node: "24.x"` to `package.json`; `npm ci` must
   still pass locally. Create `.github/workflows/ci.yml` with triggers, concurrency,
   permissions, workflow `env`, and the `check` job (SHA-pinned actions). Verify locally first:
   `npx next typegen; npx tsc --noEmit; npm run lint` and `npm run build` with Docker stopped
   (`docker compose stop`, then `docker compose start`), so a build that needs services shows
   up before CI. Commit: `ci: add type check, lint and build workflow`.
   **Owner action:** push `ci/github-actions` and open a **draft PR** to `main`; this is the
   first CI run. Step 2 starts by reading that run's result.
2. **`test` job.** Services (Postgres with health cmd, Redis with health cmd, SRH, Mailpit) plus
   readiness wait, scratch-DB `migrate deploy`, drift check with `--exit-code`, seed,
   `npm test`. Check locally that `--exit-code` exits 0 on the dev DB. Commit:
   `ci: run migrations, drift check and tests against service containers`.
   **Owner action:** push; the draft PR reruns CI. Then record the duration of each phase from
   that run (`npm ci`, migrations, Vitest's duration breakdown) as the baseline.
3. **Gate job** (changed after measuring: the speed-ups are skipped, see decision 7). Add the
   `ci-passed` job (`name: "CI passed"`, `needs: [check, test]`, `if: always()`, 5 min timeout,
   fails unless both results are `success`). Record the baseline timings and the decision to skip
   tmpfs Postgres and the `.next/cache` cache in this plan. Commit:
   `ci: add required status check job`.
   **Owner action:** push; the draft PR reruns CI and shows `CI passed`.
4. **Playwright MCP.** Check the current version with `npm view @playwright/mcp version`, then
   add `.mcp.json` as in decision 8, pinned to it. Check that `claude mcp list` (or `/mcp`)
   shows it connected on Windows. If it fails, stop and ask about the devDependency fallback.
   Commit: `chore: add project-scoped Playwright MCP server`.
5. **Docs.**
   - `CLAUDE.md` Commands: what CI runs (jobs, order) and how to reproduce it in PowerShell.
     Node version source (`engines`). `.mcp.json`/Playwright MCP under Stack or Commands.
     Testing: CI's service ports and env and the throwaway values. Git: allow the `ci/...`
     branch prefix.
   - The PowerShell reproduction:
     ```powershell
     docker compose up -d
     npx next typegen; npx tsc --noEmit; npm run lint; npm run build
     $env:DIRECT_URL = "postgresql://fitgate:<password>@localhost:5433/fitgate_scratch"
     npx prisma migrate deploy
     npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script --exit-code
     Remove-Item Env:DIRECT_URL
     npm test
     ```
     Before documenting this, check that `process.loadEnvFile` doesn't override variables that
     are already set. Dropping `fitgate_scratch` afterwards is listed as a separate, explicitly
     destructive command.
   - `.claude/skills/migration/SKILL.md` §9: CI repeats the empty-DB `migrate deploy` and the
     drift check on every PR, with the scratch-DB commands above for checking before pushing.
   - `docs/spec.md` Going live: mark step 1 done, with a link to this plan.
   - **Owner action:** in GitHub, Settings → Branches (or Rulesets) → `main`: require status
     check **`CI passed`** (the `ci-passed` job), require branches to be up to date, and block
     direct pushes.

   Commit: `docs: document CI and how to reproduce it locally`.

## Verification

- Locally per step: `/verify`, plus the build with Docker stopped (step 1) and the
  `--exit-code` drift check against the dev DB (step 2).
- In GitHub after pushing: both jobs green on the PR, `CI passed` green, and the logs show the
  scratch DB created and all 5 migrations applied, "empty migration" for the drift check, and
  all tests passing.
- Negative checks, after step 3, on a separate branch `ci/negative-checks` cut from
  `ci/github-actions`, with its own draft PR, which the owner closes afterwards (no dropped
  commits, no force-push). One commit per check: (a) a field added to `schema.prisma` without a
  migration, so the drift step fails with exit 2; (b) a type error, so `check` fails and
  `CI passed` fails. Claude commits them; the owner pushes and opens the draft PR.
- Step 4: the Playwright MCP server shows connected in Claude Code on Windows.

### Verification results

Negative checks ran in PR #11 (closed, branch deleted):
- Type error: `tsc` failed with TS2322 in `src/lib/money.ts`, so `check` failed.
- Schema change without a migration: the drift check failed with exit 2 and printed
  `ALTER TABLE gym_settings ADD COLUMN tagline`.
- `CI passed` went red in both cases.

## Follow-ups (not in this PR)

- Dependabot for GitHub Actions (`.github/dependabot.yml`, `package-ecosystem: github-actions`)
  to keep the SHA pins current.
- Test-speed changes, only if `test` grows past about 5 minutes: tmpfs Postgres and a
  `.next/cache` cache (both skipped, decision 7), then changes that touch config or tests
  (Vitest pool/isolation, sharding with one database per shard).
