export type BuildCommand = { command: string; args: string[] };

/**
 * The Vercel build: `next build`, then `prisma migrate deploy`, in that order, so a broken build
 * never migrates. Only the Production environment of a Vercel project may run it: previews never
 * reach the staging database. Migrations need the direct (unpooled) Neon host for Prisma's
 * advisory lock.
 */
export function buildPlan(env: Record<string, string | undefined>): BuildCommand[] {
  if (env.VERCEL !== "1") {
    throw new Error("build:vercel runs only on Vercel (VERCEL=1). Use `npm run build` locally.");
  }
  if (env.VERCEL_ENV !== "production") {
    throw new Error(`build:vercel runs only for the Production environment (VERCEL_ENV is ${env.VERCEL_ENV ?? "unset"}).`);
  }
  const directUrl = env.DIRECT_URL;
  if (!directUrl) {
    throw new Error("DIRECT_URL is not set: migrations need the direct database connection.");
  }
  let host: string;
  try {
    host = new URL(directUrl).hostname;
  } catch {
    throw new Error("DIRECT_URL is not a valid connection URL.");
  }
  if (host.includes("-pooler")) {
    throw new Error("DIRECT_URL points at the connection pooler; use the direct host for migrations.");
  }
  return [
    { command: "npm", args: ["run", "build"] },
    { command: "npm", args: ["run", "db:deploy"] },
  ];
}
