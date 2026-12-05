import { afterEach, describe, expect, it, vi } from "vitest";
import { generateToken } from "@/lib/crypto";
import { db } from "@/lib/db";
import {
  createCouplesPlan,
  createMembershipInvite,
  createOwnedMembership,
  createUser,
} from "../../../../../tests/support/factories";
import { byAttr, byTag, find, findAll, renderServerMarkup, textOf } from "../../../../../tests/support/markup";
import MembershipInvitePage from "./page";

const session = vi.hoisted(() => ({ user: null as { id: string; name: string; email: string; role: "MEMBER" } | null }));

vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => session.user }));

afterEach(() => {
  session.user = null;
});

async function seedInvite(email: string) {
  const owner = await createUser();
  const plan = await createCouplesPlan();
  const membership = await createOwnedMembership(owner, plan);
  const token = generateToken();
  await createMembershipInvite(membership.id, owner.id, { email, token });
  return token;
}

function renderPage(token: string) {
  return renderServerMarkup(<MembershipInvitePage params={Promise.resolve({ token })} searchParams={Promise.resolve({})} />);
}

describe("membership invite page, signed out", () => {
  it("links to sign-in and sign-up with only `next`, never the invited email", async () => {
    const email = "pat.partner@example.test";
    const token = await seedInvite(email);
    const page = await renderPage(token);

    const next = encodeURIComponent(`/invite/membership/${token}`);
    const hrefs = findAll(page, byTag("a")).map((anchor) => anchor.attrs.href);
    expect(hrefs).toContain(`/sign-in?next=${next}`);
    expect(hrefs).toContain(`/sign-up?next=${next}`);
    for (const href of hrefs) {
      expect(href).not.toContain("@");
      expect(href).not.toContain("email=");
    }
  });

  it("still shows the invited address in the page text", async () => {
    const email = "pat.partner@example.test";
    const page = await renderPage(await seedInvite(email));
    const text = textOf(page);
    expect(text).toContain(`Use ${email} so the invite can be matched to your account.`);
    expect(findAll(page, byTag("span")).map(textOf)).toContain(email);
  });
});

describe("membership invite page, accepted invite", () => {
  async function seedAcceptedInvite() {
    const owner = await createUser();
    const plan = await createCouplesPlan({ name: "Couples Premium" });
    const membership = await createOwnedMembership(owner, plan);
    const accepter = await createUser({ name: "Pat Partner" });
    const token = generateToken();
    const invite = await createMembershipInvite(membership.id, owner.id, { email: accepter.email, token });
    await db.membershipInvite.update({
      where: { id: invite.id },
      data: { status: "ACCEPTED", acceptedById: accepter.id, acceptedAt: new Date() },
    });
    return { token, owner, accepter };
  }

  function signInAs(user: { id: string; name: string; email: string }) {
    session.user = { id: user.id, name: user.name, email: user.email, role: "MEMBER" };
  }

  it("confirms to the person who accepted it and links to their membership", async () => {
    const { token, accepter } = await seedAcceptedInvite();
    signInAs(accepter);
    const page = await renderPage(token);

    expect(textOf(find(page, byTag("h1"))!)).toBe("Invite accepted");
    expect(textOf(page)).toContain("You accepted the invite to share the Couples Premium membership.");
    const link = find(page, byAttr("href", "/account/membership"));
    expect(link && textOf(link)).toBe("View your membership");
    expect(findAll(page, byTag("form"))).toHaveLength(0);
  });

  it("shows anyone else that the invite has been used", async () => {
    const { token, owner } = await seedAcceptedInvite();
    signInAs(owner);
    expect(textOf(find(await renderPage(token), byTag("h1"))!)).toBe("This invite has been used");

    session.user = null;
    const signedOut = await renderPage(token);
    expect(textOf(find(signedOut, byTag("h1"))!)).toBe("This invite has been used");
    expect(find(signedOut, byAttr("href", "/account/membership"))).toBeUndefined();
  });
});
