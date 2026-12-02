/**
 * Crée les bases PostgreSQL de DocDoc si elles n'existent pas : celle du développement (nom pris
 * dans DATABASE_URL) et celle des tests (même serveur, même nom suivi de « _test »).
 *
 *   npm run db:create
 *
 * Le compte de DATABASE_URL doit avoir le droit CREATEDB. En production, créez la base à la main
 * avec un compte dédié (voir docs/DEPLOYMENT.md) : ce script n'est pas fait pour ça.
 */
import { Client } from "pg";

try {
  process.loadEnvFile(".env");
} catch {
  // pas de .env : on garde l'environnement du processus
}

const url = process.env["DATABASE_URL"];
if (!url) {
  console.error("DATABASE_URL n'est pas défini.");
  process.exit(1);
}

const target = new URL(url);
const database = decodeURIComponent(target.pathname.replace(/^\//, ""));
if (!/^[a-z0-9_]+$/.test(database)) {
  console.error("Le nom de la base doit être fait de minuscules, chiffres et tirets bas.");
  process.exit(1);
}

const admin = new URL(url);
admin.pathname = "/postgres"; // on se connecte à la base d'administration pour créer les autres

async function main() {
  const client = new Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    for (const name of [database, `${database}_test`]) {
      const exists = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
      if (exists.rowCount === 0) {
        // Un nom de base ne peut pas être un paramètre : il a été validé plus haut, on le met entre guillemets.
        await client.query(`CREATE DATABASE "${name}"`);
        console.log(`Base créée : ${name}`);
      } else {
        console.log(`Base déjà présente : ${name}`);
      }
    }
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  // Le message d'erreur de pg peut citer l'adresse de connexion : on n'affiche que sa nature.
  console.error("Impossible de créer les bases :", error instanceof Error ? error.message.replace(/postgres(ql)?:\/\/\S+/g, "<adresse masquée>") : error);
  process.exit(1);
});
