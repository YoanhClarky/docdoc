import type { Metadata } from "next";

import { ExternalView } from "@/components/external-view";

export const metadata: Metadata = { title: "Partage d'une autre organisation" };

/** La page reste statique ; le partage et le dossier ouvert sont lus dans l'adresse par le navigateur (voir le composant). */
export default function ExternalViewPage() {
  return <ExternalView />;
}
