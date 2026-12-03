import type { Metadata } from "next";

import { ExternalShares } from "@/components/external-shares";

export const metadata: Metadata = { title: "Partages externes" };

/** La page reste statique ; les partages sont chargés par le navigateur, depuis l'API (voir le composant). */
export default function ExternalSharesPage() {
  return <ExternalShares />;
}
