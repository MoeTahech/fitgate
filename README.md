# RackLane

Gym management web app: memberships and payments, couples plans, freezes and free trials,
with QR check-in and class booking on the roadmap. Built as a production-quality portfolio
project for a single gym (time zone `Asia/Beirut`, prices in USD).

[![CI](https://github.com/MoeTahech/racklane/actions/workflows/ci.yml/badge.svg)](https://github.com/MoeTahech/racklane/actions/workflows/ci.yml)

**Status:** in active development. A staging deployment runs on Vercel (private, behind
Vercel Authentication). Online payments (Stripe), check-in and classes come next.

## Features

Working today:

- **Accounts and roles:** email and password sign-up with email verification, password reset,
  breached-password check (Have I Been Pwned, k-anonymity), and three roles: member, trainer,
  admin. Rate limiting on every sensitive endpoint.
- **Memberships:** base plans and add-ons, monthly and multi-month plans, Day Pass, free gym
  and class trials, all period math in the gym's time zone and DST-safe.
- **Couples plans:** the owner invites a partner by email (single-use, hashed tokens),
  with a partner change cooldown.
- **Freezes:** members request a freeze with a reason category, admins approve or reject it,
  with a per-plan yearly cap.
- **Payments at the front desk:** admins record manual payments and correct them (void or
  refund), each change written to an audit log in the same transaction.
- **Admin area:** members, memberships, pending freezes and payments, with search and
  pagination.

Planned (see the [roadmap](docs/spec.md#milestones)): email notifications, Stripe
subscriptions, QR check-in with live occupancy, class booking with waitlists and credits,
trainer view and admin dashboard.

## Tech stack

- **Next.js 16** (App Router, Cache Components) with **React 19** and **TypeScript** (strict)
- **PostgreSQL 17** with **Prisma 7** (driver adapter, raw SQL for CHECK constraints,
  partial unique indexes and triggers)
- **Better Auth** for authentication, **Zod 4** for validation
- **Redis** (Upstash) for rate limiting, with a custom Lua script and an in-memory fallback
- **Tailwind CSS v4** and **shadcn/ui** on Base UI, with design tokens checked for WCAG AA
  contrast
- **Vitest** with about 1,700 tests against real Postgres, Redis and a local mail server
- **GitHub Actions** CI, **Vercel** hosting (Frankfurt), **Neon** Postgres, **Resend** email

## Engineering highlights

- **Business logic in services** (`src/lib/services/`), thin routes and server actions,
  authorization checked on the server for every action and read model.
- **Explicit time:** each service call takes one `now` and passes it down, so time-dependent
  rules are tested with a faked clock.
- **Database guarantees:** row locks in a fixed order, CHECK constraints and partial unique
  indexes as a backstop for the domain rules, and backward-compatible migrations that run in
  the production build.
- **Security:** CSP and security headers, hashed tokens, IPs stored only as keyed hashes, no
  personal data in audit logs. Threat model and OWASP Top 10 mapping in
  [docs/security.md](docs/security.md).
- **CI gate:** type check, lint, build, migrations on an empty database, a schema drift
  check, and the full test suite must pass before anything merges to `main`.

## Running locally

Requirements: Node.js 24, Docker, npm.

```bash
npm ci
cp .env.example .env        # PowerShell: Copy-Item .env.example .env
docker compose up -d        # Postgres 17, Redis + REST proxy, Mailpit
npx prisma migrate deploy
npm run db:seed             # plans, gym settings, opening hours
npm run auth:create-admin   # first admin account
npm run dev
```

Open http://localhost:3000. Emails go to Mailpit at http://localhost:8025.

| Command | What it does |
|---|---|
| `npm run dev` | Development server |
| `npm test` | Test suite (needs Docker and `TEST_DATABASE_URL`) |
| `npm run lint` / `npx tsc --noEmit` | Lint and type check |
| `npm run build` | Production build |

## Documentation

- [Product spec](docs/spec.md): plans, business rules, roadmap
- [Security](docs/security.md) and [how to report a vulnerability](SECURITY.md)
- [Deployment runbook](docs/deploy.md): staging setup, smoke test, backups, rollback
- [Implementation plans](docs/plans/): one per feature, written before the code
