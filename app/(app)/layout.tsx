import { AppShell } from "@/components/app-shell";
import { SessionProvider } from "@/components/session-provider";

/**
 * Tous les écrans connectés (tableau de bord, fichiers partagés, profil) partagent cette coque. La page reste statique ;
 * la session (qui est connecté, quelle organisation, combien d'espace) est lue par le navigateur après l'affichage.
 */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider>
      <AppShell>{children}</AppShell>
    </SessionProvider>
  );
}
