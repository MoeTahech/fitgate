import { describe, expect, it } from "vitest";
import { parseEnv } from "./env";

const SECRET = "s".repeat(32);

const valid = {
  NODE_ENV: "development",
  DATABASE_URL: "postgresql://user:pass@localhost:5433/fitgate",
  BETTER_AUTH_SECRET: SECRET,
  BETTER_AUTH_URL: "http://localhost:3000",
  HASH_SECRET: SECRET,
  UPSTASH_REDIS_REST_URL: "http://localhost:8079",
  UPSTASH_REDIS_REST_TOKEN: "token",
  EMAIL_TRANSPORT: "smtp",
  SMTP_HOST: "localhost",
  SMTP_PORT: "1025",
  EMAIL_FROM_ADDRESS: "no-reply@example.test",
};

function omit(source: Record<string, string>, ...keys: string[]) {
  return Object.fromEntries(Object.entries(source).filter(([key]) => !keys.includes(key)));
}

describe("parseEnv", () => {
  it("parses a valid environment and coerces types", () => {
    const env = parseEnv({ ...valid, BETTER_AUTH_URL: "http://localhost:3000/" });
    expect(env.BETTER_AUTH_URL).toBe("http://localhost:3000");
    expect(env.EMAIL_TRANSPORT === "smtp" && env.SMTP_PORT).toBe(1025);
  });

  it("does not require SMTP settings for the console transport", () => {
    expect(parseEnv({ ...omit(valid, "SMTP_HOST", "SMTP_PORT"), EMAIL_TRANSPORT: "console" }).EMAIL_TRANSPORT).toBe("console");
  });

  it("names missing and invalid variables without echoing secret values", () => {
    const leaked = "short-secret-value";
    let message = "";
    try {
      parseEnv({ ...omit(valid, "HASH_SECRET"), BETTER_AUTH_SECRET: leaked });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("HASH_SECRET");
    expect(message).toContain("BETTER_AUTH_SECRET");
    expect(message).not.toContain(leaked);
  });

  it("requires EMAIL_FROM_ADDRESS and does not accept the old EMAIL_FROM", () => {
    expect(() =>
      parseEnv({ ...omit(valid, "EMAIL_FROM_ADDRESS"), EMAIL_FROM: "Example Gym <no-reply@example.test>" }),
    ).toThrow(/EMAIL_FROM_ADDRESS/);
  });

  it("accepts only a bare email address as the sender address", () => {
    for (const address of ["Example Gym <no-reply@example.test>", "no-reply", ""]) {
      expect(() => parseEnv({ ...valid, EMAIL_FROM_ADDRESS: address })).toThrow(/EMAIL_FROM_ADDRESS/);
    }
  });

  it("requires SMTP settings for the smtp transport", () => {
    expect(() => parseEnv(omit(valid, "SMTP_HOST"))).toThrow(/SMTP_HOST/);
  });

  describe("SMTP credentials", () => {
    const production = { ...valid, NODE_ENV: "production", BETTER_AUTH_URL: "https://fitgate.app", CLIENT_IP_HEADER: "x-forwarded-for" };
    const remote = { SMTP_HOST: "smtp.example.test", SMTP_PORT: "465" };
    const credentials = { SMTP_USER: "resend", SMTP_PASSWORD: "re_test_key" };

    it("refuses only one of SMTP_USER and SMTP_PASSWORD", () => {
      expect(() => parseEnv({ ...valid, SMTP_USER: "resend" })).toThrow(/SMTP_PASSWORD/);
      expect(() => parseEnv({ ...valid, SMTP_PASSWORD: "re_test_key" })).toThrow(/SMTP_USER/);
    });

    it("accepts both", () => {
      const env = parseEnv({ ...valid, ...remote, ...credentials });
      expect(env.EMAIL_TRANSPORT === "smtp" && [env.SMTP_USER, env.SMTP_PASSWORD]).toEqual(["resend", "re_test_key"]);
    });

    it("refuses empty values", () => {
      expect(() => parseEnv({ ...valid, SMTP_USER: "", SMTP_PASSWORD: "" })).toThrow(/SMTP_USER/);
    });

    it("requires credentials in production for a non-loopback host", () => {
      expect(() => parseEnv({ ...production, ...remote })).toThrow(/SMTP_USER/);
      expect(parseEnv({ ...production, ...remote, ...credentials }).NODE_ENV).toBe("production");
    });

    it("allows a loopback host without credentials in production (the CI build)", () => {
      for (const host of ["localhost", "127.0.0.1", "::1"]) {
        expect(parseEnv({ ...production, SMTP_HOST: host }).NODE_ENV).toBe("production");
      }
    });

    it("allows a non-loopback host without credentials outside production", () => {
      expect(parseEnv({ ...valid, ...remote }).NODE_ENV).toBe("development");
    });

    it("does not echo the password in errors", () => {
      let message = "";
      try {
        parseEnv({ ...production, ...remote, SMTP_PASSWORD: "re_secret_value" });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain("SMTP_USER");
      expect(message).not.toContain("re_secret_value");
    });
  });

  it("rejects the console transport and plain http in production", () => {
    expect(() => parseEnv({ ...valid, NODE_ENV: "production", BETTER_AUTH_URL: "https://fitgate.app", EMAIL_TRANSPORT: "console" })).toThrow(
      /EMAIL_TRANSPORT/,
    );
    expect(() => parseEnv({ ...valid, NODE_ENV: "production", BETTER_AUTH_URL: "http://fitgate.app" })).toThrow(
      /BETTER_AUTH_URL/,
    );
    expect(parseEnv({ ...valid, NODE_ENV: "production", CLIENT_IP_HEADER: "x-forwarded-for" }).BETTER_AUTH_URL).toBe(
      "http://localhost:3000",
    );
    expect(
      parseEnv({ ...valid, NODE_ENV: "production", BETTER_AUTH_URL: "https://fitgate.app", CLIENT_IP_HEADER: "x-forwarded-for" })
        .NODE_ENV,
    ).toBe("production");
  });
});

describe("CLIENT_IP_HEADER", () => {
  const production = { ...valid, NODE_ENV: "production", BETTER_AUTH_URL: "https://fitgate.app" };

  it.each(["development", "test"])("defaults to x-forwarded-for in %s", (nodeEnv) => {
    expect(parseEnv({ ...valid, NODE_ENV: nodeEnv }).CLIENT_IP_HEADER).toBe("x-forwarded-for");
  });

  it("defaults to x-vercel-forwarded-for on Vercel in production", () => {
    expect(parseEnv({ ...production, VERCEL: "1" }).CLIENT_IP_HEADER).toBe("x-vercel-forwarded-for");
    expect(parseEnv({ ...production, VERCEL: "1", CLIENT_IP_HEADER: "x-vercel-forwarded-for" }).CLIENT_IP_HEADER).toBe(
      "x-vercel-forwarded-for",
    );
  });

  it("refuses x-forwarded-for on Vercel in production", () => {
    expect(() => parseEnv({ ...production, VERCEL: "1", CLIENT_IP_HEADER: "x-forwarded-for" })).toThrow(/CLIENT_IP_HEADER/);
  });

  it.each(["development", "test"])("keeps the x-forwarded-for default with VERCEL=1 in %s", (nodeEnv) => {
    expect(parseEnv({ ...valid, NODE_ENV: nodeEnv, VERCEL: "1" }).CLIENT_IP_HEADER).toBe("x-forwarded-for");
    expect(parseEnv({ ...valid, NODE_ENV: nodeEnv, VERCEL: "1", CLIENT_IP_HEADER: "x-forwarded-for" }).CLIENT_IP_HEADER).toBe(
      "x-forwarded-for",
    );
    expect(
      parseEnv({ ...valid, NODE_ENV: nodeEnv, VERCEL: "1", CLIENT_IP_HEADER: "x-vercel-forwarded-for" }).CLIENT_IP_HEADER,
    ).toBe("x-vercel-forwarded-for");
  });

  it("is required in production outside Vercel", () => {
    expect(() => parseEnv(production)).toThrow(/CLIENT_IP_HEADER/);
    expect(() => parseEnv({ ...production, VERCEL: "0" })).toThrow(/CLIENT_IP_HEADER/);
    expect(parseEnv({ ...production, CLIENT_IP_HEADER: "x-forwarded-for" }).CLIENT_IP_HEADER).toBe("x-forwarded-for");
    expect(parseEnv({ ...production, CLIENT_IP_HEADER: "x-vercel-forwarded-for" }).CLIENT_IP_HEADER).toBe(
      "x-vercel-forwarded-for",
    );
  });

  it.each(["x-real-ip", "X-Forwarded-For", ""])("refuses the header name %j", (header) => {
    expect(() => parseEnv({ ...valid, CLIENT_IP_HEADER: header })).toThrow(/CLIENT_IP_HEADER/);
  });
});
