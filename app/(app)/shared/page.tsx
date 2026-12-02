import type { Metadata } from "next";

import { SharedWithMe } from "@/components/shared-with-me";

export const metadata: Metadata = { title: "Partagés avec moi" };

/** La page reste statique ; la liste des fichiers partagés est chargée par le navigateur, depuis l'API (voir le composant). */
export default function SharedPage() {
  return <SharedWithMe />;
}
