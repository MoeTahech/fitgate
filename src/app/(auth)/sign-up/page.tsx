import type { Metadata } from "next";
import { Suspense } from "react";
import { ResetWhenHidden } from "@/components/reset-when-hidden";
import { SignUpForm } from "./sign-up-form";

export const metadata: Metadata = { title: "Create account" };

export default function SignUpPage() {
  return (
    <Suspense>
      <ResetWhenHidden>
        <SignUpForm />
      </ResetWhenHidden>
    </Suspense>
  );
}
