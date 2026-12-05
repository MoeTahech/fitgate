import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionUser } from "@/lib/auth/guards";
import { db } from "@/lib/db";
import { createTrainerInvite } from "@/lib/services/trainer-invites";
import { createUser } from "../../../../../tests/support/factories";
import { byAttr, byTag, find, findAll, renderServerMarkup, textOf } from "../../../../../tests/support/markup";
import TrainerInvitePage from "./page";

const session = vi.hoisted(() => ({ user: null as SessionUser | null }));

vi.mock("@/lib/auth/session", async () => {
  const guards = await import("@/lib/auth/guards");
  const getSessionUser = async () => session.user;
  return { ...guards, ...guards.createGuards(getSessionUser), getSessionUser };
});

afterEach(() => {
  session.user = null;
});

function renderPage(token: string) {
  return renderServerMarkup(<TrainerInvitePage params={Promise.resolve({ token })} searchParams={Promise.resolve({})} />);
}

function signInAs(user: { id: string; name: string; email: string }, role: SessionUser["role"]) {
  session.user = { id: user.id, name: user.name, email: user.email, role };
}

async function seedAcceptedInvite() {
  const admin = await createUser({ role: "ADMIN" });
  const accepter = await createUser({ name: "Casey Coach" });
  const invite = await createTrainerInvite({ actorId: admin.id, email: accepter.email, ipHash: null });
  await db.trainerInvite.update({
    where: { id: invite.inviteId },
    data: { status: "ACCEPTED", acceptedById: accepter.id, acceptedAt: new Date() },
  });
  await db.user.update({ where: { id: accepter.id }, data: { role: "TRAINER" } });
  return { token: invite.token, admin, accepter };
}

describe("trainer invite page, accepted invite", () => {
  it("confirms to the person who accepted it and links to their account", async () => {
    const { token, accepter } = await seedAcceptedInvite();
    signInAs(accepter, "TRAINER");
    const page = await renderPage(token);

    expect(textOf(find(page, byTag("h1"))!)).toBe("Invite accepted");
    expect(textOf(page)).toContain("You accepted the trainer invite.");
    const link = find(page, byAttr("href", "/account"));
    expect(link && textOf(link)).toBe("Go to your account");
    expect(findAll(page, byTag("form"))).toHaveLength(0);
  });

  it("shows anyone else that the invite has been used", async () => {
    const { token, admin } = await seedAcceptedInvite();
    signInAs(admin, "ADMIN");
    expect(textOf(find(await renderPage(token), byTag("h1"))!)).toBe("This invite has been used");

    session.user = null;
    const signedOut = await renderPage(token);
    expect(textOf(find(signedOut, byTag("h1"))!)).toBe("This invite has been used");
    expect(find(signedOut, byAttr("href", "/account"))).toBeUndefined();
  });
});
