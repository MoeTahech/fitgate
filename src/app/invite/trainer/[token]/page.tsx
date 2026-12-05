import type { Metadata } from "next";
import { io } from "next/cache";
import Link from "next/link";
import { Suspense } from "react";
import { CenteredCard, CenteredPage } from "@/components/centered-card";
import { ResetWhenHidden } from "@/components/reset-when-hidden";
import { SignOutButton } from "@/components/sign-out-button";
import { TextLink } from "@/components/text-link";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { authPageHref } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";
import { APP_NAME } from "@/lib/brand";
import { findInviteByToken } from "@/lib/services/trainer-invites";
import { AcceptInviteForm } from "./accept-form";

export const metadata: Metadata = { title: "Trainer invite", referrer: "no-referrer", robots: { index: false } };

const UNUSABLE = {
  expired: { title: "This invite has expired", body: `Ask a ${APP_NAME} admin to send you a new invite.` },
  revoked: { title: "This invite was withdrawn", body: `Ask a ${APP_NAME} admin if you think this is a mistake.` },
  accepted: { title: "This invite has been used", body: "If you accepted it, your account already has trainer access." },
  not_found: { title: "Invite not found", body: "Check that you opened the full link from your email." },
} as const;

async function InviteView({ params }: { params: PageProps<"/invite/trainer/[token]">["params"] }) {
  const { token } = await params;
  await io();
  const invite = await findInviteByToken(token);

  if (invite.state === "accepted" && invite.acceptedById && (await getSessionUser())?.id === invite.acceptedById) {
    return (
      <CenteredCard title="Invite accepted" description="You accepted the trainer invite.">
        <Link href="/account" className={buttonVariants({ size: "lg", className: "w-full" })}>
          Go to your account
        </Link>
      </CenteredCard>
    );
  }

  if (invite.state !== "valid") {
    const copy = UNUSABLE[invite.state];
    return (
      <CenteredCard title={copy.title} description={copy.body}>
        <TextLink href="/" className="text-sm">
          Back to {APP_NAME}
        </TextLink>
      </CenteredCard>
    );
  }

  const returnTo = `/invite/trainer/${token}`;
  const user = await getSessionUser();
  const description = (
    <>
      This invite is for <span className="font-medium text-foreground">{invite.email}</span>.
    </>
  );

  if (!user) {
    return (
      <CenteredCard title="You're invited to join as a trainer" description={description}>
        <div className="flex flex-col gap-3">
          <Link
            href={authPageHref("/sign-in", returnTo)}
            className={buttonVariants({ size: "lg" })}
          >
            Sign in to accept
          </Link>
          <Link
            href={authPageHref("/sign-up", returnTo)}
            className={buttonVariants({ variant: "outline", size: "lg" })}
          >
            Create an account
          </Link>
          <p className="text-sm text-muted-foreground">Use {invite.email} so the invite can be matched to your account.</p>
        </div>
      </CenteredCard>
    );
  }

  if (user.email !== invite.email) {
    return (
      <CenteredCard
        title="Wrong account"
        description={
          <>
            You&apos;re signed in as {user.email}, but this invite is for {invite.email}. Sign out and continue with the invited
            address.
          </>
        }
      >
        <SignOutButton
          redirectTo={authPageHref("/sign-in", returnTo)}
          size="lg"
          fullWidth
        />
      </CenteredCard>
    );
  }

  return (
    <CenteredCard title="Accept your trainer invite" description={description}>
      <ResetWhenHidden>
        <AcceptInviteForm token={token} />
      </ResetWhenHidden>
    </CenteredCard>
  );
}

export default function TrainerInvitePage({ params }: PageProps<"/invite/trainer/[token]">) {
  return (
    <CenteredPage>
      <Suspense fallback={<Skeleton className="h-64 w-full max-w-sm rounded-xl" />}>
        <InviteView params={params} />
      </Suspense>
    </CenteredPage>
  );
}
