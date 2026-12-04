import { readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../..");
const SCANNED = ["src/app/(auth)", "src/app/invite"];

/** Each auth and invite form, the file it is defined in, and the file that renders it inside `ResetWhenHidden`. */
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

/** Client components rendered only inside the forms above, so they are reset with them. */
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

/** A client component that holds state or renders inputs whose DOM values Activity would keep. */
function needsReset(source: string): boolean {
  const isClient = /^\s*["']use client["']/m.test(source);
  const holdsState = /\b(?:useState|useActionState|useReducer)\s*[<(]/.test(source);
  const rendersInputs = /<(?:form|input|InputField)\b/.test(source);
  return isClient && (holdsState || rendersInputs);
}

/** The form is the first child of a `<ResetWhenHidden>` (props and later siblings may contain anything). */
function wrapsForm(source: string, form: string): boolean {
  return new RegExp(`<ResetWhenHidden>\\s*<${form}\\b[\\s\\S]*?</ResetWhenHidden>`).test(source);
}

describe("auth and invite forms reset when their route is hidden", () => {
  it.each(FORMS)("$renderedIn wraps $form in ResetWhenHidden", ({ form, renderedIn }) => {
    const source = read(renderedIn);
    expect(source).toMatch(/from "@\/components\/reset-when-hidden"/);
    expect(wrapsForm(source, form)).toBe(true);
  });

  it.each(FORMS)("$source defines $form", ({ form, source }) => {
    expect(read(source)).toMatch(new RegExp(`export function ${form}\\b`));
  });

  it("covers every stateful or input-rendering client component in the auth and invite pages", () => {
    const covered = new Set([...FORMS.map((entry) => entry.source), ...NESTED]);
    const flagged = scannedFiles().filter((file) => needsReset(read(file)));
    expect(flagged.length).toBeGreaterThanOrEqual(FORMS.length);
    expect(flagged.filter((file) => !covered.has(file))).toEqual([]);
  });

  it.each(NESTED)("%s is rendered only by the listed forms", (nested) => {
    const name = nested.split("/").pop()!.replace(/\.tsx$/, "");
    const sources = new Set(FORMS.map((entry) => entry.source));
    const importers = scannedFiles().filter((file) => file !== nested && new RegExp(`/${name}["']`).test(read(file)));
    expect(importers.length).toBeGreaterThan(0);
    expect(importers.filter((file) => !sources.has(file))).toEqual([]);
  });
});

describe("needsReset", () => {
  it.each([
    ['"use client";\nconst [a, setA] = useState(0);', "state"],
    ["'use client'\nconst [state, action] = useActionState(fn, initial);", "action state, no semicolon"],
    ['"use client";\nreturn <form onSubmit={submit}><button /></form>;', "a form element"],
    ['"use client";\nreturn <input name="email" />;', "an input element"],
    ['"use client";\nconst [pending, start] = useTransition();\nreturn <InputField name="email" />;', "InputField"],
  ])("flags %s (%s)", (source) => {
    expect(needsReset(source)).toBe(true);
  });

  it.each([
    ['const [a, setA] = useState(0);\nreturn <form />;', "a server file"],
    ['"use client";\nreturn <Button onClick={go}>Go</Button>;', "a stateless client component"],
    ['"use client";\nreturn <InputFieldset />;', "a similar name"],
  ])("ignores %s (%s)", (source) => {
    expect(needsReset(source)).toBe(false);
  });
});

describe("wrapsForm", () => {
  it.each([
    ["<ResetWhenHidden><SignUpForm /></ResetWhenHidden>", "SignUpForm"],
    ["<ResetWhenHidden>\n  <AcceptInviteForm token={token} planName={invite.planName} />\n</ResetWhenHidden>", "AcceptInviteForm"],
    ["<ResetWhenHidden>\n  <SignUpForm onDone={() => track()} />\n</ResetWhenHidden>", "SignUpForm"],
    ["<ResetWhenHidden>\n  <SignUpForm />\n  <p>Help</p>\n</ResetWhenHidden>", "SignUpForm"],
  ])("accepts %s", (source, form) => {
    expect(wrapsForm(source, form)).toBe(true);
  });

  it.each([
    "<SignUpForm />",
    "<ResetWhenHidden><div><SignUpForm /></div></ResetWhenHidden>",
    "<ResetWhenHidden><p>Help</p><SignUpForm /></ResetWhenHidden>",
    "<ResetWhenHidden><SignUpFormLegacy /></ResetWhenHidden>",
  ])("rejects %s", (source) => {
    expect(wrapsForm(source, "SignUpForm")).toBe(false);
  });
});
