import { describe, expect, it } from "vitest";
import { authPageHref, safeRedirectPath } from "./redirect";

describe("safeRedirectPath", () => {
  it.each([
    ["/account", "/account"],
    ["/admin/users?q=sam#top", "/admin/users?q=sam#top"],
    ["/invite/trainer/abc", "/invite/trainer/abc"],
    ["/a/../b", "/b"],
  ])("keeps relative path %s", (input, expected) => {
    expect(safeRedirectPath(input)).toBe(expected);
  });

  it.each([
    [null],
    [undefined],
    [""],
    ["account"],
    ["https://evil.example"],
    ["//evil.example"],
    ["/\\evil.example"],
    ["\\\\evil.example"],
    ["/%0d%0aSet-Cookie:x".replace("%0d%0a", "\r\n")],
    ["javascript:alert(1)"],
    [`/${"a".repeat(3000)}`],
  ])("rejects %j", (input) => {
    expect(safeRedirectPath(input)).toBe("/");
  });

  it("uses the given fallback", () => {
    expect(safeRedirectPath("https://evil.example", "/account")).toBe("/account");
  });
});

describe("authPageHref", () => {
  it("returns to `next` and carries nothing else", () => {
    const href = authPageHref("/sign-up", "/invite/membership/abc");
    expect(href).toBe("/sign-up?next=%2Finvite%2Fmembership%2Fabc");
    const url = new URL(href, "http://fitgate.invalid");
    expect(url.pathname).toBe("/sign-up");
    expect([...url.searchParams.keys()]).toEqual(["next"]);
  });

  it("encodes characters that would end the value", () => {
    const url = new URL(authPageHref("/sign-in", "/x?a=1&b=2#top"), "http://fitgate.invalid");
    expect([...url.searchParams.keys()]).toEqual(["next"]);
    expect(url.searchParams.get("next")).toBe("/x?a=1&b=2#top");
  });
});
