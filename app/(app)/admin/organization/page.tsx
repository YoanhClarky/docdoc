import type { Metadata } from "next";

import { AdminOrganizationDetail } from "@/components/admin/organization-detail";

export const metadata: Metadata = { title: "Organisation" };

/** L'identifiant vient de l'adresse (`?id=`), lu par le navigateur : la page reste statique. */
export default function AdminOrganizationPage() {
  return <AdminOrganizationDetail />;
}
