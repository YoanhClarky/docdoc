/**
 * Attribue le rôle SUPER_ADMIN de DocDoc à un compte existant. À lancer SUR LE SERVEUR, par quelqu'un qui y a
 * accès : ce n'est pas, et ne doit jamais devenir, une route HTTP.
 *
 *   npm run admin:grant-super-admin -- --email personne@exemple.fr          (simulation : ne change rien)
 *   npm run admin:grant-super-admin -- --email personne@exemple.fr --yes    (attribue)
 *
 * Le compte doit exister, être actif, avoir une adresse vérifiée ET la double authentification activée.
 * Voir server/modules/admin/grant-super-admin.ts.
 */
import { parseArgs } from "node:util";

import { closeDb, getDb } from "../server/db/client";
import { GrantSuperAdminError, grantSuperAdmin } from "../server/modules/admin/grant-super-admin";

try {
  process.loadEnvFile(".env");
} catch {
  // pas de .env : on garde l'environnement du processus
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { email: { type: "string" }, yes: { type: "boolean", default: false } }, strict: true });
  if (!values.email) {
    console.error("Usage : npm run admin:grant-super-admin -- --email personne@exemple.fr [--yes]");
    return 2;
  }
  if (!values.yes) {
    console.log(`Simulation : ${values.email} deviendrait SUPER_ADMIN et toutes ses sessions seraient révoquées.\nRelancez avec --yes pour l'attribuer.`);
    return 0;
  }

  const result = await grantSuperAdmin(getDb(), { email: values.email });
  console.log(`${result.email} est maintenant SUPER_ADMIN (${result.revokedSessions} session(s) révoquée(s)). L'opération est écrite dans le journal d'audit.`);
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    if (error instanceof GrantSuperAdminError) console.error(`Refusé : ${error.message}`);
    else console.error("Échec :", error instanceof Error ? error.message.replace(/postgres(ql)?:\/\/\S+/g, "<adresse masquée>") : error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
