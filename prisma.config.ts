import { defineConfig } from "prisma/config";

// Prisma ne lit pas .env tout seul. Node 24 sait le faire sans dépendance ; en production les
// variables viennent de l'environnement du processus et ce fichier peut ne pas exister.
try {
  process.loadEnvFile(".env");
} catch {
  // pas de fichier .env : on garde l'environnement du processus
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    // Pas de valeur de repli : sans DATABASE_URL, une commande Prisma doit échouer, pas viser une autre base.
    url: process.env["DATABASE_URL"],
  },
});
