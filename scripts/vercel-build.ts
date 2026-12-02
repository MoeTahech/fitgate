/**
 * Vercel's build command (`vercel.json` -> `npm run build:vercel`). See `buildPlan` and
 * docs/deploy.md. Any failure exits non-zero, so Vercel fails the deployment and keeps the
 * previous one live.
 */
import { spawnSync } from "node:child_process";
import { buildPlan } from "./vercel-build-plan";

function main(): number {
  let plan;
  try {
    plan = buildPlan(process.env);
  } catch (error) {
    console.error(`[vercel-build] ${(error as Error).message}`);
    return 1;
  }
  for (const { command, args } of plan) {
    console.log(`[vercel-build] ${command} ${args.join(" ")}`);
    const result = spawnSync(command, args, { stdio: "inherit" });
    if (result.error) {
      console.error(`[vercel-build] could not start ${command}: ${result.error.message}`);
      return 1;
    }
    if (result.status !== 0) {
      console.error(`[vercel-build] ${command} ${args.join(" ")} failed (exit ${result.status ?? result.signal})`);
      return result.status ?? 1;
    }
  }
  return 0;
}

process.exit(main());
