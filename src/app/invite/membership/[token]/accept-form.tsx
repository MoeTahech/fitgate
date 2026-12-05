"use client";

import { useActionState, useEffect } from "react";
import { FormAlert } from "@/components/form-alert";
import { SubmitButton } from "@/components/submit-button";
import { hardNavigate } from "@/lib/auth/navigation";
import { acceptInviteAction, type AcceptFormState } from "./actions";

export function AcceptInviteForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState<AcceptFormState, FormData>(acceptInviteAction, { status: "idle" });

  const accepted = state.status === "accepted";
  const busy = pending || accepted;

  // A full load of the invite page shows the confirmation from the database (see page.tsx).
  useEffect(() => {
    if (accepted) hardNavigate(`/invite/membership/${token}`);
  }, [accepted, token]);

  return (
    <div className="flex flex-col gap-4">
      <FormAlert tone="error">{state.status === "error" ? state.message : null}</FormAlert>
      <form action={action} className="flex flex-col gap-4">
        <input type="hidden" name="token" value={token} />
        <SubmitButton pending={busy} size="lg">{busy ? "Joining…" : "Join membership"}</SubmitButton>
      </form>
    </div>
  );
}
