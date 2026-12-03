import type { Metadata } from "next";

import { History } from "@/components/history";

export const metadata: Metadata = { title: "Historique" };

/** La page reste statique ; l'historique est chargé par le navigateur, depuis l'API (voir le composant). */
export default function HistoryPage() {
  return <History />;
}
