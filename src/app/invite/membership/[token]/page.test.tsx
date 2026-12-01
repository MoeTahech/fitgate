import { afterEach, describe, expect, it, vi } from "vitest";
import { generateToken } from "@/lib/crypto";
import {
  createCouplesPlan,
  createMembershipInvite,
  createOwnedMembership,
  createUser,
} from "../../../../../tests/support/factories";
import { byTag, findAll, renderServerMarkup, textOf } from "../../../../../tests/support/markup";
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
