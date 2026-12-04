import { describe, expect, it, vi } from "vitest";
import { byAttr, byTag, find, findAll, renderMarkup } from "../../../tests/support/markup";
import { SignInForm } from "./sign-in/sign-in-form";
import SignUpPage from "./sign-up/page";
import { SignUpForm } from "./sign-up/sign-up-form";

const NEXT = "/invite/membership/abc";

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams({ next: NEXT, email: "pat@example.test" }),
}));

describe("sign-up page", () => {
  it("renders the form's fields through its wrappers", () => {
    const page = renderMarkup(<SignUpPage />);
    for (const name of ["name", "email", "password"]) {
      expect(find(page, byAttr("name", name))).toBeDefined();
    }
  });
});

describe.each([
  { name: "sign-in form", form: <SignInForm />, link: "/sign-up" },
  { name: "sign-up form", form: <SignUpForm />, link: "/sign-in" },
])("$name with an email in the URL", ({ form, link }) => {
  it("leaves the email field empty", () => {
    const input = find(renderMarkup(form), byAttr("name", "email"));
    expect(input).toBeDefined();
    expect(input?.attrs).not.toHaveProperty("value");
  });

  it("links across with only `next`", () => {
    const hrefs = findAll(renderMarkup(form), byTag("a")).map((anchor) => anchor.attrs.href);
    expect(hrefs).toContain(`${link}?next=${encodeURIComponent(NEXT)}`);
    for (const href of hrefs) {
      expect(href).not.toContain("@");
      expect(href).not.toContain("email=");
    }
  });
});
