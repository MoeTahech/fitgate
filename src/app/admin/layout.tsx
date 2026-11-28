import { Suspense } from "react";
import { AdminArea, AdminAreaFallback } from "./admin-area";

export default function AdminLayout({ children }: LayoutProps<"/admin">) {
  return (
    <Suspense fallback={<AdminAreaFallback />}>
      <AdminArea>{children}</AdminArea>
    </Suspense>
  );
}
