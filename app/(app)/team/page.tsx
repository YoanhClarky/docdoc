import type { Metadata } from "next";

import { Team } from "@/components/team";

export const metadata: Metadata = { title: "Équipe" };

/** La page reste statique ; l'équipe est chargée par le navigateur, depuis l'API (voir le composant). */
export default function TeamPage() {
  return <Team />;
}
