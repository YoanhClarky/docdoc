import { redirect } from "next/navigation";

/** L'adresse racine mène à la connexion. (Aucune session pour l'instant : c'est un gabarit statique.) */
export default function Home() {
  redirect("/login");
}
