import type { Metadata } from "next";

import { Archive } from "@/components/archive";

export const metadata: Metadata = { title: "Archives" };

/** La page reste statique ; les fichiers archivés sont chargés par le navigateur, depuis l'API (voir le composant). */
export default function ArchivePage() {
  return <Archive />;
}
