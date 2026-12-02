import type { Metadata } from "next";

import { Profile } from "@/components/profile";

export const metadata: Metadata = { title: "Profil" };

/** La page reste statique ; le profil est chargé par le navigateur, depuis l'API (voir le composant). */
export default function ProfilePage() {
  return <Profile />;
}
