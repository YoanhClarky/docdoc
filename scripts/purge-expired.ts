/**
 * Supprime les données d'authentification périmées depuis plus de 30 jours : sessions expirées ou révoquées,
 * codes e-mail, défis de double authentification. À lancer chaque jour (cron) :
 *
 *   npm run maintenance:purge
 */
import { closeDb } from "../server/db/client";
import { purgeExpiredAuthData } from "../server/modules/auth/session.service";

try {
  process.loadEnvFile(".env");
} catch {
  // pas de .env : on garde l'environnement du processus
}

purgeExpiredAuthData()
  .then((count) => console.log(`${count} ligne(s) périmée(s) supprimée(s).`))
  .catch((error: unknown) => {
    console.error("Échec :", error instanceof Error ? error.message.replace(/postgres(ql)?:\/\/\S+/g, "<adresse masquée>") : error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
