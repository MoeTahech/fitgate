"use client";

import { useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { CenteredCard } from "@/components/centered-card";
import { FormAlert } from "@/components/form-alert";
import { InputField } from "@/components/form-field";
import { SubmitButton } from "@/components/submit-button";
import { TextLink } from "@/components/text-link";
import { authClient } from "@/lib/auth/client";
import { BREACHED_PASSWORD_MESSAGE, describeAuthError, isBreachedPasswordError } from "@/lib/auth/client-errors";
import { authPageHref, safeRedirectPath, verificationCallbackURL } from "@/lib/auth/redirect";
import { fieldErrors, PASSWORD_MIN_LENGTH, signUpSchema } from "@/lib/auth/schemas";
import { APP_NAME } from "@/lib/brand";
import { showFieldErrors } from "@/lib/forms/field-errors";
import { ResendVerification } from "../resend-verification";

export function SignUpForm() {
  const params = useSearchParams();
  const next = safeRedirectPath(params.get("next"), "/account");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [submittedEmail, setSubmittedEmail] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setFormError(null);
    const parsed = signUpSchema.safeParse(Object.fromEntries(new FormData(form)));
    if (!parsed.success) {
      showFieldErrors(form, fieldErrors(parsed.error), setErrors);
      return;
    }
    setErrors({});
    setPending(true);
    const { error } = await authClient.signUp.email({ ...parsed.data, callbackURL: verificationCallbackURL(next) });
    setPending(false);
    if (error) {
      if (isBreachedPasswordError(error)) {
        showFieldErrors(form, { password: BREACHED_PASSWORD_MESSAGE }, setErrors);
        return;
      }
      setFormError(describeAuthError(error, "We couldn't create your account. Check your details and try again."));
      return;
    }
    setSubmittedEmail(parsed.data.email);
  }

  if (submittedEmail) {
    return (
      <CenteredCard
        title="Check your email"
        focusTitle
        description={
          <>
            We sent a message to <span className="font-medium text-foreground">{submittedEmail}</span>.
            Follow the link in it to continue. The link expires in 1 hour.
          </>
        }
        footer={<TextLink href={authPageHref("/sign-in", next)}>Back to sign in</TextLink>}
      >
        <ResendVerification email={submittedEmail} callbackURL={verificationCallbackURL(next)} />
      </CenteredCard>
    );
  }

  return (
    <CenteredCard
      title="Create your account"
      description={`Join ${APP_NAME} to manage your membership and book classes.`}
      footer={
        <>
          Already have an account?{" "}
          <TextLink href={authPageHref("/sign-in", next)}>Sign in</TextLink>
        </>
      }
    >
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <FormAlert tone="error">{formError}</FormAlert>
        <InputField id="name" name="name" label="Name" autoComplete="name" required error={errors.name} />
        <InputField
          id="email"
          name="email"
          type="email"
          label="Email"
          autoComplete="email"
          required
          error={errors.email}
        />
        <InputField
          id="password"
          name="password"
          type="password"
          label="Password"
          autoComplete="new-password"
          required
          minLength={PASSWORD_MIN_LENGTH}
          hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}
          error={errors.password}
        />
        <SubmitButton pending={pending} size="lg">{pending ? "Creating account…" : "Create account"}</SubmitButton>
      </form>
    </CenteredCard>
  );
}
