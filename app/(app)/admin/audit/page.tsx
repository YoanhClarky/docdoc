import type { Metadata } from "next";

import { AdminAuditLog } from "@/components/admin/audit-log";

export const metadata: Metadata = { title: "Journal d'audit" };

export default function AdminAuditPage() {
  return <AdminAuditLog />;
}
