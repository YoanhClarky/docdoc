import { AdminFrame } from "@/components/admin/admin-frame";

/** Toute l'administration passe par ce cadre : rôle SUPER_ADMIN et double authentification (le serveur les revérifie à chaque appel). */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <AdminFrame>{children}</AdminFrame>;
}
