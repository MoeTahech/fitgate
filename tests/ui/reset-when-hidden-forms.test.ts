import { readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../..");
const SCANNED = ["src/app/(auth)", "src/app/invite"];

/** Each signed-out form, the file it is defined in, and the file that renders it inside `ResetWhenHidden`. */
const FORMS = [
  { form: "SignInForm", source: "src/app/(auth)/sign-in/sign-in-form.tsx", renderedIn: "src/app/(auth)/sign-in/page.tsx" },
  { form: "SignUpForm", source: "src/app/(auth)/sign-up/sign-up-form.tsx", renderedIn: "src/app/(auth)/sign-up/page.tsx" },
  {
    form: "ForgotPasswordForm",
    source: "src/app/(auth)/forgot-password/forgot-password-form.tsx",
    renderedIn: "src/app/(auth)/forgot-password/page.tsx",
  },
  {
    form: "ResetPasswordForm",
    source: "src/app/(auth)/reset-password/reset-password-form.tsx",
    renderedIn: "src/app/(auth)/reset-password/page.tsx",
  },
  {
    form: "VerifyEmailView",
    source: "src/app/(auth)/verify-email/verify-email-view.tsx",
    renderedIn: "src/app/(auth)/verify-email/page.tsx",
  },
  {
    form: "AcceptInviteForm",
    source: "src/app/invite/membership/[token]/accept-form.tsx",
    renderedIn: "src/app/invite/membership/[token]/page.tsx",
  },
  {
    form: "AcceptInviteForm",
    source: "src/app/invite/trainer/[token]/accept-form.tsx",
    renderedIn: "src/app/invite/trainer/[token]/page.tsx",
  },
];

/** Stateful components rendered only inside the forms above, so they are reset with them. */
const NESTED = ["src/app/(auth)/resend-verification.tsx"];

function read(file: string): string {
  return readFileSync(join(ROOT, file), "utf8");
}

function scannedFiles(): string[] {
  return SCANNED.flatMap((dir) =>
    readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"))
      .map((file) => `${dir}/${file.split(sep).join("/")}`),
  );
}

function isStatefulClientComponent(source: string): boolean {
  return /^["']use client["'];/m.test(source) && /\b(?:useState|useActionState|useReducer)\s*[<(]/.test(source);
}

function wrapsForm(source: string, form: string): boolean {
  return new RegExp(`<ResetWhenHidden>\\s*<${form}\\b[^>]*/>\\s*</ResetWhenHidden>`).test(source);
}

describe("signed-out forms reset when their route is hidden", () => {
  it.each(FORMS)("$renderedIn wraps $form in ResetWhenHidden", ({ form, renderedIn }) => {
    const source = read(renderedIn);
    expect(source).toMatch(/from "@\/components\/reset-when-hidden"/);
    expect(wrapsForm(source, form)).toBe(true);
  });

  it.each(FORMS)("$source defines $form", ({ form, source }) => {
    expect(read(source)).toMatch(new RegExp(`export function ${form}\\b`));
  });

  it("covers every stateful client component in the auth and invite pages", () => {
    const covered = new Set([...FORMS.map((entry) => entry.source), ...NESTED]);
    const stateful = scannedFiles().filter((file) => isStatefulClientComponent(read(file)));
    expect(stateful.length).toBeGreaterThanOrEqual(FORMS.length);
    expect(stateful.filter((file) => !covered.has(file))).toEqual([]);
  });

  it.each(NESTED)("%s is rendered only by the listed forms", (nested) => {
    const name = nested.split("/").pop()!.replace(/\.tsx$/, "");
    const sources = new Set(FORMS.map((entry) => entry.source));
    const importers = scannedFiles().filter((file) => file !== nested && new RegExp(`/${name}["']`).test(read(file)));
    expect(importers.length).toBeGreaterThan(0);
    expect(importers.filter((file) => !sources.has(file))).toEqual([]);
  });
});

describe("wrapsForm", () => {
  it.each([
    "<ResetWhenHidden><SignUpForm /></ResetWhenHidden>",
    "<ResetWhenHidden>\n  <AcceptInviteForm token={token} planName={invite.planName} />\n</ResetWhenHidden>",
  ])("accepts %s", (source) => {
    expect(wrapsForm(source, source.includes("SignUp") ? "SignUpForm" : "AcceptInviteForm")).toBe(true);
  });

  it.each([
    "<SignUpForm />",
    "<ResetWhenHidden><div><SignUpForm /></div></ResetWhenHidden>",
    "<ResetWhenHidden><SignUpFormLegacy /></ResetWhenHidden>",
  ])("rejects %s", (source) => {
    expect(wrapsForm(source, "SignUpForm")).toBe(false);
  });
});
