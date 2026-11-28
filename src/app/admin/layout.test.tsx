import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionUser } from "@/lib/auth/guards";
import { byAttr, byTag, find, findAll, renderMarkup, renderServerMarkup, textOf } from "../../../tests/support/markup";
import AdminLayout from "./layout";
import AdminMemberPage from "./members/[userId]/page";
import AdminMembersPage from "./members/page";
import AdminMembershipPage from "./memberships/[id]/page";
import AdminMembershipsPage from "./memberships/page";
import AdminPaymentsPage from "./payments/page";
import AdminTrainersPage from "./trainers/page";
import AdminUsersPage from "./users/page";

const session = vi.hoisted(() => ({ user: null as SessionUser | null }));

vi.mock("@/lib/auth/session", async () => {
  const guards = await import("@/lib/auth/guards");
  return { ...guards, ...guards.createGuards(async () => session.user) };
});

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => "/admin/members",
}));

const NOT_FOUND_DIGEST = "NEXT_HTTP_ERROR_FALLBACK;404";
const ID = "00000000-0000-4000-8000-000000000001";
const noParams = Promise.resolve({});
const noSearch = Promise.resolve({});

const PAGES: { name: string; page: ReactElement }[] = [
  { name: "members", page: <AdminMembersPage params={noParams} searchParams={noSearch} /> },
  {
    name: "member detail",
    page: <AdminMemberPage params={Promise.resolve({ userId: ID })} searchParams={noSearch} />,
  },
  { name: "memberships", page: <AdminMembershipsPage params={noParams} searchParams={noSearch} /> },
  {
    name: "membership detail",
    page: <AdminMembershipPage params={Promise.resolve({ id: ID })} searchParams={noSearch} />,
  },
  { name: "payments", page: <AdminPaymentsPage params={noParams} searchParams={noSearch} /> },
  { name: "users", page: <AdminUsersPage params={noParams} searchParams={noSearch} /> },
  { name: "trainers", page: <AdminTrainersPage /> },
];

function sessionUser(role: SessionUser["role"]): SessionUser {
  return { id: "00000000-0000-4000-8000-000000000000", name: `Test ${role}`, email: `${role}@example.test`, role };
}

function inLayout(children: ReactElement): ReactElement {
  return <AdminLayout params={noParams}>{children}</AdminLayout>;
}

const marker = <p data-testid="admin-child">Admin child</p>;

async function digestOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    return (error as { digest?: string }).digest;
  }
  return undefined;
}

afterEach(() => {
  session.user = null;
});

describe.each(["MEMBER", "TRAINER"] as const)("admin layout for a %s", (role) => {
  it.each(PAGES)("keeps the $name page heading and the sidebar out of the pre-check shell", ({ page }) => {
    session.user = sessionUser(role);
    const shell = renderMarkup(inLayout(page));
    expect.soft(findAll(shell, (element) => /^h[1-6]$/.test(element.tag)).map(textOf), "headings").toEqual([]);
    expect.soft(find(shell, byAttr("aria-label", "Admin")), "admin sidebar").toBeUndefined();
    expect.soft(findAll(shell, byTag("a")).map(textOf), "links").toEqual([]);
    expect.soft(find(shell, byTag("main")), "page main").toBeUndefined();
    expect.soft(textOf(shell).trim(), "text").toBe("");
  });

  it("is a 404 and renders nothing of the admin area", async () => {
    session.user = sessionUser(role);
    expect(await digestOf(renderServerMarkup(inLayout(marker)))).toBe(NOT_FOUND_DIGEST);
  });
});

describe("admin layout", () => {
  it("redirects a signed-out visitor to sign-in", async () => {
    const digest = await digestOf(renderServerMarkup(inLayout(marker)));
    expect(digest).toMatch(/^NEXT_REDIRECT;/);
    expect(digest).toContain(`/sign-in?next=${encodeURIComponent("/admin/members")}`);
  });

  it("renders the sidebar and the page for an admin", async () => {
    session.user = sessionUser("ADMIN");
    const root = await renderServerMarkup(inLayout(marker));
    expect(find(root, byAttr("aria-label", "Admin"))).toBeDefined();
    expect(find(root, byAttr("data-testid", "admin-child"))).toBeDefined();
  });
});
