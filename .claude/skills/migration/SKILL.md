---
name: migration
description: Change the RackLane database schema. Covers editing prisma/schema.prisma, creating the migration with --create-only, appending raw SQL (CHECK constraints, partial unique indexes, triggers), applying it, the drift check, prisma generate, the test database, and constraint tests in tests/db/. Use for any change to tables, columns, enums, indexes, or constraints.
---

# Migration

Prisma can't express CHECK constraints, partial unique indexes, or triggers, and
it doesn't diff them. They live as raw SQL at the end of each migration (see
`prisma/migrations/20261120194318_init` and `20261122000055_auth`). Every schema
change goes through a new migration created with `--create-only`.

Rules:
- Never edit a migration that has been applied (to any database) or committed. If
  it needs fixing, create a new migration. Editing the just-created, unapplied
  `--create-only` migration is fine.
- Ask the user before any destructive command: `npx prisma migrate reset`,
  `docker compose down -v`, or anything else that drops data. If Prisma says a
  reset is needed (drift, a modified or missing migration), stop and explain why
  before doing anything.
- Edit `migration.sql` with editor tools, not PowerShell `Get-Content`/`Set-Content`
  (the section headers contain non-ASCII characters that PowerShell 5.1 corrupts).
- Backward compatible only (expand/contract). Deployed databases migrate in the Vercel build,
  while the previous deployment is still live, and an instant rollback runs old code on the new
  schema. A migration must work with the code currently on `main`: add tables, indexes, and
  columns that are nullable or have a default. A drop, rename, or tightened constraint ships in a
  later PR, once no deployed code uses the old shape. CI can't check this; say it in the PR.
- A migration that drops and recreates `audit_logs` or `_prisma_migrations` restores the app
  role's default grants: re-run the `REVOKE`s on every deployed database (`docs/deploy.md`) and
  say so in the PR.
- Prisma is pinned at 7.10.1. Don't upgrade it.
- Local services must be running: `docker compose up -d`.

## 1. Edit `prisma/schema.prisma`

Follow the existing conventions: snake_case tables and columns via `@@map`/`@map`,
plural table names, enums mapped to snake_case (`@@map("plan_type")`), app IDs
`@id @default(uuid(7)) @db.Uuid`, timestamps `@db.Timestamptz(3)`, money as integer cents.

## 2. Create the migration without applying it

```powershell
npx prisma migrate dev --create-only --name <name>
```

`<name>` is short snake_case, usually the feature (`init`, `auth`, `memberships`).
This writes `prisma/migrations/<timestamp>_<name>/migration.sql` and leaves the
database unchanged.

If it refuses with "the environment is non-interactive" after data-loss warnings
(dropping a column, adding a unique constraint), generate the same SQL against the
dev database instead. It must have no drift (all migrations applied), so the diff
equals what `--create-only` would write:

```powershell
$dir = "prisma/migrations/$((Get-Date).ToUniversalTime().ToString('yyyyMMddHHmmss'))_<name>"
New-Item -ItemType Directory $dir | Out-Null
npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script -o "$dir/migration.sql"
```

Use `-o`, not `>`: PowerShell redirection writes a BOM. Then continue with step 3.

Review the order of Prisma's statements: it may put `DROP COLUMN` (or a type
change) before a backfill that still reads that column. Move the drop below the
backfill. Dropping a column also silently drops the CHECKs and indexes that use
it, so drop those explicitly first and recreate their replacements.

## 3. Append the raw SQL

Review Prisma's generated SQL, then add the raw part at the end of the file,
after a header that matches the existing migrations:

```sql
-- ─── Constraints not expressible in Prisma schema ───────────────────────────
-- Keep in sync with prisma/schema.prisma. Prisma does not diff CHECK
-- constraints, partial indexes, or triggers; changes go in a new migration.

-- <Section, e.g. Plans>
ALTER TABLE "plans"
  ADD CONSTRAINT "plans_price_check" CHECK ("price_cents" >= 0),
  ADD CONSTRAINT "plans_currency_check" CHECK ("currency" ~ '^[a-z]{3}$');

CREATE UNIQUE INDEX "plans_one_active_trial_per_kind_key" ON "plans" ("trial_kind") WHERE "trial_kind" IS NOT NULL AND "active";
```

Conventions:
- Quote every identifier. Use the mapped (snake_case) table and column names.
- Names: `<table>_<rule>_check` for CHECKs, `<table>_<rule>_key` for partial unique
  indexes, `<table>_<rule>_idx` for plain partial indexes. Tests match on these names.
- Group statements under a `-- <Section>` comment, one `ALTER TABLE` per table.
- For state columns, tie fields to the status in both directions, e.g.
  `CHECK (("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL))`.
- Constraints compare columns only (e.g. `"expires_at" > "created_at"`). Don't use
  `now()`/`CURRENT_TIMESTAMP`: tests fake only the JS clock.
- Triggers: a function plus triggers, with a comment explaining why the trigger
  exists and when it fires (see `users_last_admin_guard` in the auth migration).
- To change an earlier raw constraint, `DROP CONSTRAINT` / `DROP INDEX` it in the
  new migration and create the replacement.
- If existing rows must change to satisfy a new constraint, put the backfill
  `UPDATE`s before the `ADD CONSTRAINT` statements.

## 4. Apply it to the dev database

```powershell
npm run db:migrate
```

(`prisma migrate dev`, which applies the pending migration.) If `prisma/seed.ts`
changed, run `npm run db:seed` too (it only creates rows, so re-running is safe).

## 5. Drift check

```powershell
npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script
```

It must print exactly:

```
-- This is an empty migration.
```

Any SQL here means `schema.prisma` and the migrations disagree. Fix
`schema.prisma`, or add a new migration if the applied one is wrong, then run the
check again. Don't reset the database to make it pass.

## 6. Regenerate the client

```powershell
npx prisma generate
```

Prisma 7 `migrate dev` doesn't do this. The client is generated into
`src/generated/prisma` (git-ignored).

## 7. Test database

There's no separate command. Vitest's global setup (`tests/global-setup.ts`)
runs `prisma migrate deploy` against `TEST_DATABASE_URL` (the database name must
end in `_test`, and the database is created if missing) before every run. Any
`npm test` or `npx vitest run <file>` applies the new migration there.

## 8. Constraint tests in `tests/db/`

Add or extend `tests/db/<feature>-constraints.test.ts` (model:
`tests/db/auth-constraints.test.ts`). For each new CHECK, partial index, or trigger:

- Reset per test: `beforeEach(async () => { await resetDatabase(); })` from
  `../support/database`.
- Build rows with factories from `../support/factories` (`createUser`,
  `createClassTemplate`, `createClassSession`, ...) or `db` from `@/lib/db`. Add a
  factory there when a model needs one more than once.
- CHECKs: assert the violating write fails with the constraint name, then that
  the valid boundary case passes:
  ```ts
  await expect(createUser({ email: "Alice@Example.test" })).rejects.toThrow(/users_email_lower_check/);
  await expect(createUser({ email: "alice@example.test" })).resolves.toBeDefined();
  ```
- Partial unique indexes: assert that a second row inside the predicate fails with
  `/Unique constraint failed/`, and that rows outside the predicate (other status,
  ended, other key) still insert.
- Triggers: write with raw SQL (`db.$executeRaw`) so the test exercises the
  database guard itself, not service code, and cover both blocked and allowed cases.

Run the file, then the full suite:

```powershell
npx vitest run tests/db/<feature>-constraints.test.ts
npm test
```

## 9. Finish

1. Run `/verify` (tsc, lint, tests).
2. Commit `schema.prisma`, the new migration folder, any seed changes, and the
   tests together on the feature branch (conventional message, e.g.
   `feat: add memberships migration`).

CI repeats steps 5 and 7 on every PR: `prisma migrate deploy` on an empty scratch
database (so the whole chain, raw SQL included, must apply from nothing), then the drift
check with `--exit-code` (a non-empty diff fails the job), then the seed. To check that
before pushing, point both URLs at a scratch database (an env var already set wins over
`.env`) and clear them afterwards. `<port>` is `POSTGRES_PORT` from `.env` (default 5433);
take it, the user and the password from `.env` without printing them. Each step runs only if
the previous one exited 0 (PowerShell 5.1 has no `&&`):

```powershell
$env:DATABASE_URL = "postgresql://<user>:<password>@localhost:<port>/fitgate_scratch"
$env:DIRECT_URL = $env:DATABASE_URL
npx prisma migrate deploy
if ($LASTEXITCODE -eq 0) { npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script --exit-code }
if ($LASTEXITCODE -eq 0) { npm run db:seed }
Remove-Item Env:DATABASE_URL, Env:DIRECT_URL
if ($LASTEXITCODE -ne 0) { Write-Error "Stopped: exit code $LASTEXITCODE" }
```

This matches CI's empty database only on a fresh `fitgate_scratch` (`migrate deploy` creates
it). On one kept from an earlier run it applies only new migrations and the seed changes
nothing, so an edited unapplied migration or one that needs existing data passes locally and
fails in CI. Drop it first for a real check. Dropping is destructive; ask first:

```powershell
docker compose exec postgres psql -U <user> -d <POSTGRES_DB> -c "DROP DATABASE IF EXISTS fitgate_scratch"
```

Production (Neon, PG 17) applies migrations with `npm run db:deploy`, which uses
`DIRECT_URL`.
