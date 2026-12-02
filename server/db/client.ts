import { PrismaPg } from "@prisma/adapter-pg";

import { getEnv } from "@/server/config/env";
import { PrismaClient } from "@/server/generated/prisma/client";

export type { Prisma } from "@/server/generated/prisma/client";
/** Le client, ou une transaction : les services acceptent l'un ou l'autre pour pouvoir s'enchaîner dans une même transaction. */
export type Db = PrismaClient;
export type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

// Un seul client par processus, y compris quand le mode développement recharge les modules.
const globalForDb = globalThis as unknown as { __docdocDb?: PrismaClient };

function createClient(): PrismaClient {
  // Toujours en UTC, quel que soit le fuseau du serveur PostgreSQL : sans cela le pilote décale d'un fuseau les heures qu'il écrit (voir tests/db-time.test.ts).
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: getEnv().DATABASE_URL, options: "-c TimeZone=UTC" }) });
}

/** Le client Prisma. Créé à la première utilisation, pas à l'import : importer ce fichier ne se connecte à rien. */
export function getDb(): PrismaClient {
  globalForDb.__docdocDb ??= createClient();
  return globalForDb.__docdocDb;
}

/** Ferme la connexion (scripts, tests). */
export async function closeDb(): Promise<void> {
  if (globalForDb.__docdocDb) {
    await globalForDb.__docdocDb.$disconnect();
    globalForDb.__docdocDb = undefined;
  }
}
