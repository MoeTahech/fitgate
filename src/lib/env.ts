import "server-only";
import { z } from "zod";
import { isLoopbackHost } from "./loopback";

/**
 * Request headers the client IP may come from. On Vercel the edge sets `x-vercel-forwarded-for`
 * (a proxy in front of Vercel could overwrite `x-forwarded-for`). Off Vercel both are whatever the
 * client or the proxy in front sent: name one only if that proxy overwrites it with the client IP.
 */
export const CLIENT_IP_HEADERS = ["x-forwarded-for", "x-vercel-forwarded-for"] as const;
export type ClientIpHeader = (typeof CLIENT_IP_HEADERS)[number];

const secret = z.string().min(32, "must be at least 32 characters");
const httpUrl = z.url({ protocol: /^https?$/ });

const baseSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  BETTER_AUTH_SECRET: secret,
  BETTER_AUTH_URL: httpUrl.transform((value) => value.replace(/\/+$/, "")),
  HASH_SECRET: secret,
  UPSTASH_REDIS_REST_URL: httpUrl,
  UPSTASH_REDIS_REST_TOKEN: z.string().min(1),
  EMAIL_FROM_ADDRESS: z.email(),
  CLIENT_IP_HEADER: z.enum(CLIENT_IP_HEADERS).optional(),
  VERCEL: z.string().optional(),
});

const emailTransportSchema = z.discriminatedUnion("EMAIL_TRANSPORT", [
  z.object({
    EMAIL_TRANSPORT: z.literal("smtp"),
    SMTP_HOST: z.string().min(1),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535),
    SMTP_USER: z.string().min(1).optional(),
    SMTP_PASSWORD: z.string().min(1).optional(),
  }),
  z.object({ EMAIL_TRANSPORT: z.literal("console") }),
]);

type ClientIpEnv = { NODE_ENV: string; CLIENT_IP_HEADER?: ClientIpHeader; VERCEL?: string };

const onVercelInProduction = (env: ClientIpEnv) => env.NODE_ENV === "production" && env.VERCEL === "1";

/**
 * In production on Vercel the header defaults to `x-vercel-forwarded-for` and `x-forwarded-for` is
 * refused. A production server elsewhere must name its header, so it never trusts a client header by
 * default. Development and test default to `x-forwarded-for`, which `next dev`/`next start` set
 * themselves, even with `VERCEL=1` from `vercel env pull`.
 */
function resolveClientIpHeader(env: ClientIpEnv): ClientIpHeader {
  return env.CLIENT_IP_HEADER ?? (onVercelInProduction(env) ? "x-vercel-forwarded-for" : "x-forwarded-for");
}

const envSchema = z.intersection(baseSchema, emailTransportSchema).superRefine((env, ctx) => {
  if (env.EMAIL_TRANSPORT === "smtp" && (env.SMTP_USER === undefined) !== (env.SMTP_PASSWORD === undefined)) {
    ctx.addIssue({
      code: "custom",
      path: [env.SMTP_USER === undefined ? "SMTP_USER" : "SMTP_PASSWORD"],
      message: "set both SMTP_USER and SMTP_PASSWORD, or neither",
    });
  }
  if (env.NODE_ENV !== "production") return;
  if (
    env.EMAIL_TRANSPORT === "smtp" &&
    !isLoopbackHost(env.SMTP_HOST) &&
    (env.SMTP_USER === undefined || env.SMTP_PASSWORD === undefined)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["SMTP_USER"],
      message: "SMTP_USER and SMTP_PASSWORD are required in production unless SMTP_HOST is loopback",
    });
  }
  if (onVercelInProduction(env) && env.CLIENT_IP_HEADER === "x-forwarded-for") {
    ctx.addIssue({
      code: "custom",
      path: ["CLIENT_IP_HEADER"],
      message: "x-forwarded-for is not allowed on Vercel; leave it unset (x-vercel-forwarded-for)",
    });
  }
  if (!onVercelInProduction(env) && env.CLIENT_IP_HEADER === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["CLIENT_IP_HEADER"],
      message: `required in production outside Vercel: the header your proxy sets to the client IP (${CLIENT_IP_HEADERS.join(" | ")})`,
    });
  }
  if (env.EMAIL_TRANSPORT === "console") {
    ctx.addIssue({
      code: "custom",
      path: ["EMAIL_TRANSPORT"],
      message: "console transport is not allowed in production",
    });
  }
  const authUrl = new URL(env.BETTER_AUTH_URL);
  if (authUrl.protocol !== "https:" && !isLoopbackHost(authUrl.hostname)) {
    ctx.addIssue({
      code: "custom",
      path: ["BETTER_AUTH_URL"],
      message: "must use https in production (http is allowed only for localhost)",
    });
  }
}).transform((env) => ({ ...env, CLIENT_IP_HEADER: resolveClientIpHeader(env) }));

export type Env = z.infer<typeof envSchema>;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new Error(`Invalid environment variables:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export const env: Env = parseEnv(process.env);
