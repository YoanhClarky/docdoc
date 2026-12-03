import type { Metadata } from "next";

import { GettingStarted } from "@/components/getting-started";

export const metadata: Metadata = { title: "Premiers pas" };

/** La page reste statique ; l'état des étapes est lu par le navigateur, depuis l'API (voir le composant). */
export default function OnboardingPage() {
  return <GettingStarted />;
}
