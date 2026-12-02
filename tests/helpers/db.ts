import { closeDb, getDb } from "@/server/db/client";

export const testDb = getDb;

/**
 * Vide les données des tests (utilisateurs, organisations, sessions...) en gardant les données de
 * référence (rôles, permissions, plans). Le journal d'audit de la plateforme est protégé contre toute
 * suppression par un déclencheur : on le désactive pour la durée de ce nettoyage seulement
 * (`session_replication_role` demande un compte superutilisateur, ce qu'est celui de la base de test).
 */
const TABLES = [
  "User",
  "Session",
  "OneTimeCode",
  "TwoFactorChallenge",
  "TwoFactorBackupCode",
  "Organization",
  "OrganizationMember",
  "OrganizationInvitation",
  "Subscription",
  "SubscriptionHistory",
  "SeatPackGrant",
  "ArchiveSubscription",
  "Folder",
  "Document",
  "DocumentUpload",
  "StorageUsage",
  "ActivityLog",
  "AdminAuditLog",
];

export async function resetDatabase(): Promise<void> {
  const db = getDb();
  await db.$transaction([
    db.$executeRawUnsafe("SET LOCAL session_replication_role = replica"),
    db.$executeRawUnsafe(`TRUNCATE ${TABLES.map((table) => `"${table}"`).join(", ")} CASCADE`),
  ]);
}

/** Les compteurs en mémoire (limiteur de débit, échecs de connexion) : remis à zéro entre deux tests. */
export function resetMemoryState(): void {
  const scope = globalThis as unknown as Record<string, unknown>;
  scope["__docdocLimiter"] = undefined;
  scope["__docdocFailures"] = undefined;
}

export async function closeTestDb(): Promise<void> {
  await closeDb();
}
