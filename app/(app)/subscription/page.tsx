import type { Metadata } from "next";

import { Subscription } from "@/components/subscription";

export const metadata: Metadata = { title: "Abonnement" };

/** La page reste statique ; l'abonnement est chargé par le navigateur, depuis l'API (voir le composant). */
export default function SubscriptionPage() {
  return <Subscription />;
}
