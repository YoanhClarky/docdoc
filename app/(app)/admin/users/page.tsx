import type { Metadata } from "next";

import { AdminUsers } from "@/components/admin/users";

export const metadata: Metadata = { title: "Comptes" };

export default function AdminUsersPage() {
  return <AdminUsers />;
}
