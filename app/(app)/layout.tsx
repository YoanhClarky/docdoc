import { AppShell } from "@/components/app-shell";
import { currentUser, storage } from "@/lib/data";

/** Tous les écrans connectés (tableau de bord, fichiers partagés, profil) partagent cette coque. */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <AppShell user={currentUser} storage={storage}>
      {children}
    </AppShell>
  );
}
