import type { Metadata } from "next";

import { DocumentsDashboard } from "@/components/documents-dashboard";

export const metadata: Metadata = { title: "Tableau de bord" };

/** La page reste statique ; les fichiers de l'utilisateur sont chargés par le navigateur, depuis l'API (voir le composant). */
export default function DashboardPage() {
  return <DocumentsDashboard />;
}
