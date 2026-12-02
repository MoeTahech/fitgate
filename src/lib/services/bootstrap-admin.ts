import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { signUpSchema } from "@/lib/auth/schemas";
import { isBreachedPassword } from "@/lib/auth/breached-password";
import { auth, hashPasswordWithoutBreachCheck } from "@/lib/auth/server";
import { db } from "@/lib/db";

export type BootstrapErrorCode = "ADMIN_EXISTS" | "EMAIL_TAKEN" | "PASSWORD_BREACHED";

const BOOTSTRAP_ERROR_MESSAGES: Record<BootstrapErrorCode, string> = {
  ADMIN_EXISTS: "An admin already exists",
  EMAIL_TAKEN: "A user with this email already exists",
  PASSWORD_BREACHED: "This password appears in a known data breach",
};

export class BootstrapError extends Error {
  readonly code: BootstrapErrorCode;

  constructor(code: BootstrapErrorCode) {
    super(BOOTSTRAP_ERROR_MESSAGES[code]);
    this.name = "BootstrapError";
    this.code = code;
  }
}

async function assertNoBlocker(client: Pick<Prisma.TransactionClient, "user">, email: string): Promise<void> {
  if ((await client.user.count({ where: { role: "ADMIN", anonymizedAt: null } })) > 0) {
    throw new BootstrapError("ADMIN_EXISTS");
  }
  if (await client.user.findUnique({ where: { email }, select: { id: true } })) {
    throw new BootstrapError("EMAIL_TAKEN");
  }
}

/**
 * Creates the first admin: a verified user with a Better Auth credential account, in one
 * transaction with its audit row. Refuses once any active admin exists. The blockers are checked
 * before the breach lookup so a rerun reports them, and again under the lock as the real guard.
 */
export async function bootstrapAdmin(input: z.input<typeof signUpSchema>): Promise<{ userId: string; email: string }> {
  const { name, email, password } = signUpSchema.parse(input);
  await assertNoBlocker(db, email);
  if (await isBreachedPassword(password)) throw new BootstrapError("PASSWORD_BREACHED");
  const passwordHash = await hashPasswordWithoutBreachCheck(password);
  const context = await auth.$context;
  const userId = context.generateId({ model: "user" }) || randomUUID();
  const accountId = context.generateId({ model: "account" }) || randomUUID();

  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('fitgate:bootstrap-admin', 0))`;
    await assertNoBlocker(tx, email);

    await tx.user.create({ data: { id: userId, name, email, emailVerified: true, role: "ADMIN" } });
    await tx.account.create({
      data: { id: accountId, userId, providerId: "credential", accountId: userId, password: passwordHash },
    });
    await tx.auditLog.create({
      data: {
        actorId: null,
        action: "user.role_changed",
        targetType: "user",
        targetId: userId,
        details: { from: "MEMBER", to: "ADMIN", via: "bootstrap" },
      },
    });
    return { userId, email };
  });
}
