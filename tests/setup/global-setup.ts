import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

import { PrismaPg } from "@prisma/adapter-pg";

import { seedReferenceData } from "@/server/db/seed-reference";
import { PrismaClient } from "@/server/generated/prisma/client";

import { testDatabaseUrl } from "./test-database";

/**
 * Avant tous les tests : applique les migrations sur la base de test et y copie les données de
 * référence (rôles, permissions, plans). Si la base n'existe pas : `npm run db:create`.
 */
export async function setup(): Promise<void> {
  const url = testDatabaseUrl();

  // On lance le programme de Prisma avec Node, sans passer par un shell : pas d'arguments à échapper.
  const prismaCli = createRequire(import.meta.url).resolve("prisma/build/index.js");
  execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });

  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    await seedReferenceData(db);
  } finally {
    await db.$disconnect();
  }
}
