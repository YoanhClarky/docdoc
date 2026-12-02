/**
 * Données de référence : permissions, rôles, plans. Voir server/db/seed-reference.ts.
 *   npm run db:seed
 */
import { closeDb, getDb } from "../server/db/client";
import { seedReferenceData } from "../server/db/seed-reference";

try {
  process.loadEnvFile(".env");
} catch {
  // pas de .env : on garde l'environnement du processus
}

async function main() {
  const db = getDb();
  await seedReferenceData(db);
  const [permissions, roles, plans] = await Promise.all([db.permission.count(), db.role.count(), db.plan.count()]);
  console.log(`Données de référence à jour : ${permissions} permissions, ${roles} rôles, ${plans} plans.`);
}

main()
  .catch((error: unknown) => {
    console.error("Échec du seed :", error instanceof Error ? error.message.replace(/postgres(ql)?:\/\/\S+/g, "<adresse masquée>") : error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
