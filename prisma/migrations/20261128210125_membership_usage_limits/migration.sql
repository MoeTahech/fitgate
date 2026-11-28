-- CreateEnum
CREATE TYPE "freeze_category" AS ENUM ('TRAVEL', 'INJURY_OR_ILLNESS', 'WORK', 'OTHER');

-- AlterTable ("category" is added nullable, backfilled, then set NOT NULL below)
ALTER TABLE "membership_freezes" ADD COLUMN     "category" "freeze_category";

-- AlterTable
ALTER TABLE "plans" ADD COLUMN     "max_freeze_days_per_year" INTEGER NOT NULL DEFAULT 0;

-- ─── Constraints not expressible in Prisma schema ───────────────────────────
-- Keep in sync with prisma/schema.prisma. Prisma does not diff CHECK
-- constraints, partial indexes, or triggers; changes go in a new migration.

-- Membership freezes: existing requests predate the reason category.
UPDATE "membership_freezes" SET "category" = 'OTHER' WHERE "category" IS NULL;

ALTER TABLE "membership_freezes" ALTER COLUMN "category" SET NOT NULL;

-- Plans: freeze cap per 12 months, backfilled before the CHECK. 3-month plans
-- get 30 days and yearly plans 60; every other plan (6-month included) stays
-- at 0 until an admin sets a value.
UPDATE "plans"
SET "max_freeze_days_per_year" = CASE "interval_months" WHEN 3 THEN 30 WHEN 12 THEN 60 ELSE 0 END
WHERE "type" = 'BASE' AND "billing" = 'RECURRING';

-- 0 means the plan can't be frozen. Only recurring base plans can be frozen,
-- so no other plan may claim freeze days.
ALTER TABLE "plans"
  ADD CONSTRAINT "plans_max_freeze_days_check" CHECK (
    "max_freeze_days_per_year" BETWEEN 0 AND 60
    AND ("max_freeze_days_per_year" = 0 OR ("type" = 'BASE' AND "billing" = 'RECURRING'))
  );
