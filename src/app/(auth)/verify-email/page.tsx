import type { Metadata } from "next";
import { Suspense } from "react";
import { ResetWhenHidden } from "@/components/reset-when-hidden";
import { VerifyEmailView } from "./verify-email-view";

export const metadata: Metadata = { title: "Verify email" };

export default function VerifyEmailPage() {
  return (
    <Suspense>
      <ResetWhenHidden>
        <VerifyEmailView />
      </ResetWhenHidden>
    </Suspense>
  );
}
