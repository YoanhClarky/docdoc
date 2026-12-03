/**
 * Maintenance quotidienne (cron) :
 *  - supprime les données d'authentification périmées depuis plus de 30 jours (sessions, codes e-mail, défis 2FA) ;
 *  - abandonne les envois de documents jamais finalisés (la place réservée est rendue) ;
 *  - efface de S3 les documents supprimés dont le délai de conservation est passé ;
 *  - supprime les billets de téléchargement groupé (ZIP) périmés.
 *
 *   npm run maintenance:purge
 */
import { closeDb } from "../server/db/client";
import { purgeExpiredAuthData } from "../server/modules/auth/session.service";
import { runDocumentMaintenance } from "../server/modules/documents/maintenance.service";

try {
  process.loadEnvFile(".env");
} catch {
  // pas de .env : on garde l'environnement du processus
}

async function main(): Promise<void> {
  const auth = await purgeExpiredAuthData();
  console.log(`${auth} ligne(s) d'authentification périmée(s) supprimée(s).`);
  const documents = await runDocumentMaintenance();
  console.log(`${documents.expiredUploads} envoi(s) abandonné(s), ${documents.purged} fichier(s) effacé(s) de S3, ${documents.failed} échec(s) à retenter, ${documents.tickets} billet(s) de téléchargement périmé(s).`);
  if (documents.failed > 0) process.exitCode = 1;
}

main()
  .catch((error: unknown) => {
    console.error("Échec :", error instanceof Error ? error.message.replace(/postgres(ql)?:\/\/\S+/g, "<adresse masquée>") : error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
