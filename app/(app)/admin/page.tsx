import type { Metadata } from "next";

import { AdminOrganizations } from "@/components/admin/organizations";

export const metadata: Metadata = { title: "Administration" };

/** La page reste statique ; les chiffres et la liste sont chargés par le navigateur, depuis l'API d'administration. */
export default function AdminPage() {
  return <AdminOrganizations />;
}
