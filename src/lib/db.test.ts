import { describe, expect, it } from "vitest";
import { CONNECTION_TIMEOUT_MS, TRANSACTION_MAX_WAIT_MS, databaseOptions } from "./db";

describe("databaseOptions", () => {
  const options = databaseOptions("postgresql://user:pw@db.example:5432/app");

  it("passes the connection string to the pool with a connection timeout", () => {
    expect(options.pool).toEqual({
      connectionString: "postgresql://user:pw@db.example:5432/app",
      connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
    });
  });

  it("raises the transaction start wait and keeps the default execution timeout", () => {
    expect(options.transactionOptions).toEqual({ maxWait: TRANSACTION_MAX_WAIT_MS });
  });

  it("gives up on a connection before the transaction start wait runs out", () => {
    expect(CONNECTION_TIMEOUT_MS).toBeGreaterThan(0);
    expect(CONNECTION_TIMEOUT_MS).toBeLessThan(TRANSACTION_MAX_WAIT_MS);
  });
});
