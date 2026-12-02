import { afterAll, afterEach, beforeAll } from "vitest";
import { db } from "@/lib/db";
import { resetDatabase } from "./support/database";
import { installOutboundFetchGuard, pwned } from "./support/outbound-fetch";
import { assertTestDatabaseUrl } from "./support/test-database-url";

assertTestDatabaseUrl(process.env.DATABASE_URL);
installOutboundFetchGuard();

afterEach(() => {
  pwned.reset();
});

beforeAll(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await db.$disconnect();
});
