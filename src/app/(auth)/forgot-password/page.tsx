import type { Metadata } from "next";
import { ResetWhenHidden } from "@/components/reset-when-hidden";
import { ForgotPasswordForm } from "./forgot-password-form";

export const metadata: Metadata = { title: "Reset password" };

export default function ForgotPasswordPage() {
  return (
    <ResetWhenHidden>
      <ForgotPasswordForm />
    </ResetWhenHidden>
  );
}
