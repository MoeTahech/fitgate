import type { ReactNode } from "react";
import { AdminNav } from "@/components/layout/admin-nav";
import { ADMIN_HOME } from "@/components/layout/nav";
import { Skeleton } from "@/components/ui/skeleton";
import { requirePageUser } from "@/lib/auth/session";

/**
 * The admin area, rendered only for admins: the sidebar and the page (`children`) exist only once
 * the role check has passed, so no admin markup reaches anyone else. Signed-out visitors go to
 * sign-in (a layout has no path, hence `ADMIN_HOME`); any other role gets `notFound()`.
 */
export async function AdminArea({ children }: { children: ReactNode }) {
  await requirePageUser(ADMIN_HOME, "ADMIN");
  return (
    <div className="mx-auto grid w-full max-w-5xl flex-1 gap-8 px-4 py-8 sm:py-10 md:grid-cols-[10rem_minmax(0,1fr)]">
      <AdminNav />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Shown to every visitor while the role check runs, so it holds nothing admin-specific. */
export function AdminAreaFallback() {
  return (
    <div className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:py-10">
      <Skeleton className="h-64 rounded-xl" />
    </div>
  );
}
