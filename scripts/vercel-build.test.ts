import { describe, expect, it } from "vitest";
import { buildPlan } from "./vercel-build-plan";

const DIRECT = "postgresql://neondb_owner:pw@ep-calm-cell-a1b2c3.eu-central-1.aws.neon.tech/fitgate?sslmode=require";
const POOLED = "postgresql://fitgate_app:pw@ep-calm-cell-a1b2c3-pooler.eu-central-1.aws.neon.tech/fitgate?sslmode=require";
const production = { VERCEL: "1", VERCEL_ENV: "production", DIRECT_URL: DIRECT };

describe("buildPlan", () => {
  it("builds first, then migrates", () => {
    expect(buildPlan(production)).toEqual([
      { command: "npm", args: ["run", "build"] },
      { command: "npm", args: ["run", "db:deploy"] },
    ]);
  });

  it("refuses every environment other than production", () => {
    for (const VERCEL_ENV of ["preview", "development", undefined]) {
      expect(() => buildPlan({ ...production, VERCEL_ENV })).toThrow(/Production environment/);
    }
  });

  it("refuses to run outside Vercel", () => {
    expect(() => buildPlan({ ...production, VERCEL: undefined })).toThrow(/only on Vercel/);
  });

  it("refuses a missing, invalid or pooled DIRECT_URL", () => {
    expect(() => buildPlan({ ...production, DIRECT_URL: undefined })).toThrow(/DIRECT_URL is not set/);
    expect(() => buildPlan({ ...production, DIRECT_URL: "" })).toThrow(/DIRECT_URL is not set/);
    expect(() => buildPlan({ ...production, DIRECT_URL: "not a url" })).toThrow(/not a valid/);
    expect(() => buildPlan({ ...production, DIRECT_URL: POOLED })).toThrow(/pooler/);
  });

  it("never echoes the connection string", () => {
    for (const DIRECT_URL of ["postgresql://u:secret-pw@ep-x-pooler.neon.tech/db", "secret-pw"]) {
      try {
        buildPlan({ ...production, DIRECT_URL });
      } catch (error) {
        expect((error as Error).message).not.toContain("secret-pw");
      }
    }
  });
});
