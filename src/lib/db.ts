import { PrismaPg } from "@prisma/adapter-pg";
import { type Prisma, PrismaClient } from "@/generated/prisma/client";

export const TRANSACTION_MAX_WAIT_MS = 10_000;
export const CONNECTION_TIMEOUT_MS = 8_000;

export function databaseOptions(connectionString: string) {
  return {
    pool: { connectionString, connectionTimeoutMillis: CONNECTION_TIMEOUT_MS },
    transactionOptions: { maxWait: TRANSACTION_MAX_WAIT_MS },
  } satisfies {
    pool: ConstructorParameters<typeof PrismaPg>[0];
    transactionOptions: Prisma.PrismaClientOptions["transactionOptions"];
  };
}

function createPrismaClient(): PrismaClient {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set");
  }
  const { pool, transactionOptions } = databaseOptions(connectionString);
  return new PrismaClient({ adapter: new PrismaPg(pool), transactionOptions });
}

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const db = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = db;
}
