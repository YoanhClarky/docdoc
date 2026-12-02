import { getDb, type Db, type Tx } from "@/server/db/client";
import { AppError } from "@/server/lib/errors";
import { getEntitlements, subscriptionInactive } from "@/server/modules/plans/entitlements.service";

/**
 * La comptabilité du stockage d'une organisation : la SEULE partie du code qui modifie `StorageUsage`.
 *
 * Trois compteurs, trois espaces :
 *  - usedBytes        documents disponibles et non archivés  -> contre le stockage de l'OFFRE ;
 *  - reservedBytes    envois en cours (place retenue d'avance) -> contre le stockage de l'offre aussi ;
 *  - archiveUsedBytes documents archivés                       -> contre l'abonnement d'ARCHIVE, jamais l'offre.
 *
 * Chaque modification est UNE instruction SQL qui vérifie la limite et change le compteur en même temps (UPDATE ... WHERE
 * compteur + demande <= limite). Deux envois simultanés se placent donc l'un derrière l'autre sur la ligne de
 * l'organisation : le second voit le compteur déjà augmenté par le premier. Il n'y a pas de « je lis, je compare, j'écris »
 * qu'une autre requête pourrait croiser. Une contrainte CHECK en base empêche en plus tout compteur négatif.
 *
 * Les limites lues ici sont celles de l'abonnement (jointure dans la même instruction), jamais une valeur passée par
 * l'appelant ni par le client.
 */

const toNumber = (value: bigint) => Number(value);

/** Retient `bytes` pour un envoi en cours. Faux si l'abonnement n'est pas actif ou si la limite serait dépassée. */
export async function tryReserve(tx: Tx, organizationId: string, bytes: bigint, now: Date): Promise<boolean> {
  const updated = await tx.$executeRaw`
    UPDATE "StorageUsage" AS u
       SET "reservedBytes" = u."reservedBytes" + ${bytes}, "updatedAt" = ${now}
      FROM "Subscription" AS s
     WHERE u."organizationId" = ${organizationId}::uuid
       AND s."organizationId" = u."organizationId"
       AND s."status" = 'ACTIVE'
       AND (s."endsAt" IS NULL OR s."endsAt" > ${now})
       AND u."usedBytes" + u."reservedBytes" + ${bytes} <= s."storageLimitBytes"`;
  return updated === 1;
}

/** Rend la place retenue par un envoi qui n'aboutit pas (échec, abandon, suppression). */
export async function releaseReservation(tx: Tx, organizationId: string, bytes: bigint, now: Date): Promise<void> {
  await tx.$executeRaw`UPDATE "StorageUsage" SET "reservedBytes" = "reservedBytes" - ${bytes}, "updatedAt" = ${now} WHERE "organizationId" = ${organizationId}::uuid`;
}

/** Un envoi terminé : la place retenue devient de la place utilisée, à la taille RÉELLE de l'objet. */
export async function commitReservation(tx: Tx, organizationId: string, reservedBytes: bigint, actualBytes: bigint, now: Date): Promise<void> {
  await tx.$executeRaw`
    UPDATE "StorageUsage"
       SET "reservedBytes" = "reservedBytes" - ${reservedBytes}, "usedBytes" = "usedBytes" + ${actualBytes}, "updatedAt" = ${now}
     WHERE "organizationId" = ${organizationId}::uuid`;
}

/** Un document disponible disparaît : on rend sa place à l'espace où il était (stockage de l'offre ou archive). */
export async function releaseDocument(tx: Tx, organizationId: string, bytes: bigint, archived: boolean, now: Date): Promise<void> {
  if (archived) {
    await tx.$executeRaw`UPDATE "StorageUsage" SET "archiveUsedBytes" = "archiveUsedBytes" - ${bytes}, "updatedAt" = ${now} WHERE "organizationId" = ${organizationId}::uuid`;
  } else {
    await tx.$executeRaw`UPDATE "StorageUsage" SET "usedBytes" = "usedBytes" - ${bytes}, "updatedAt" = ${now} WHERE "organizationId" = ${organizationId}::uuid`;
  }
}

/** Déplace `bytes` du stockage de l'offre vers l'archive. Faux si l'archive n'est pas active ou n'a pas la place. */
export async function tryMoveToArchive(tx: Tx, organizationId: string, bytes: bigint, now: Date): Promise<boolean> {
  const updated = await tx.$executeRaw`
    UPDATE "StorageUsage" AS u
       SET "usedBytes" = u."usedBytes" - ${bytes}, "archiveUsedBytes" = u."archiveUsedBytes" + ${bytes}, "updatedAt" = ${now}
      FROM "ArchiveSubscription" AS a
     WHERE u."organizationId" = ${organizationId}::uuid
       AND a."organizationId" = u."organizationId"
       AND a."status" = 'ACTIVE'
       AND (a."endsAt" IS NULL OR a."endsAt" > ${now})
       AND u."archiveUsedBytes" + ${bytes} <= a."storageLimitBytes"`;
  return updated === 1;
}

/** Ramène `bytes` de l'archive vers le stockage de l'offre. Faux si l'abonnement n'est pas actif ou si l'offre n'a pas la place. */
export async function tryRestoreFromArchive(tx: Tx, organizationId: string, bytes: bigint, now: Date): Promise<boolean> {
  const updated = await tx.$executeRaw`
    UPDATE "StorageUsage" AS u
       SET "usedBytes" = u."usedBytes" + ${bytes}, "archiveUsedBytes" = u."archiveUsedBytes" - ${bytes}, "updatedAt" = ${now}
      FROM "Subscription" AS s
     WHERE u."organizationId" = ${organizationId}::uuid
       AND s."organizationId" = u."organizationId"
       AND s."status" = 'ACTIVE'
       AND (s."endsAt" IS NULL OR s."endsAt" > ${now})
       AND u."usedBytes" + u."reservedBytes" + ${bytes} <= s."storageLimitBytes"`;
  return updated === 1;
}

// ------------------------------------------------------------------ erreurs expliquées

/** Pourquoi une réservation a été refusée : abonnement inactif, ou quota atteint (avec les chiffres, pour que le frontend les affiche). */
export async function explainReservationRefusal(db: Db | Tx, organizationId: string, requestedBytes: bigint, now: Date): Promise<AppError> {
  // En séquence : `db` est ici une transaction, qui n'a qu'une connexion.
  const entitlements = await getEntitlements(organizationId, db, now);
  const usage = await db.storageUsage.findUnique({ where: { organizationId } });
  if (!entitlements.isActive) return subscriptionInactive();
  const used = usage?.usedBytes ?? BigInt(0);
  const reserved = usage?.reservedBytes ?? BigInt(0);
  return new AppError("STORAGE_QUOTA_EXCEEDED", "Il n'y a pas assez d'espace de stockage dans l'offre de votre organisation.", 403, {
    details: {
      limitBytes: toNumber(entitlements.storageLimitBytes),
      usedBytes: toNumber(used),
      reservedBytes: toNumber(reserved),
      availableBytes: Math.max(0, toNumber(entitlements.storageLimitBytes - used - reserved)),
      requestedBytes: toNumber(requestedBytes),
    },
  });
}

export async function explainArchiveRefusal(db: Db | Tx, organizationId: string, requestedBytes: bigint, now: Date): Promise<AppError> {
  const entitlements = await getEntitlements(organizationId, db, now);
  const usage = await db.storageUsage.findUnique({ where: { organizationId } });
  if (!entitlements.archive.isActive) {
    return new AppError("ARCHIVE_NOT_AVAILABLE", "Cette organisation n'a pas d'abonnement d'archive actif.", 403, { details: { archiveStatus: entitlements.archive.status } });
  }
  const used = usage?.archiveUsedBytes ?? BigInt(0);
  return new AppError("ARCHIVE_QUOTA_EXCEEDED", "Il n'y a pas assez d'espace dans l'archive de votre organisation.", 403, {
    details: {
      limitBytes: toNumber(entitlements.archive.storageLimitBytes),
      usedBytes: toNumber(used),
      availableBytes: Math.max(0, toNumber(entitlements.archive.storageLimitBytes - used)),
      requestedBytes: toNumber(requestedBytes),
    },
  });
}

// ------------------------------------------------------------------ lecture

export interface UsageView {
  storage: { limitBytes: number; usedBytes: number; reservedBytes: number; availableBytes: number };
  /** null : l'organisation n'a jamais eu d'archive. */
  archive: { status: string; limitBytes: number; usedBytes: number; availableBytes: number } | null;
  documents: { available: number; archived: number };
}

export async function getUsageView(organizationId: string, db: Db = getDb(), now = new Date()): Promise<UsageView> {
  const [entitlements, usage, available, archived] = await Promise.all([
    getEntitlements(organizationId, db, now),
    db.storageUsage.findUnique({ where: { organizationId } }),
    db.document.count({ where: { organizationId, status: "AVAILABLE", archivedAt: null } }),
    db.document.count({ where: { organizationId, status: "AVAILABLE", archivedAt: { not: null } } }),
  ]);
  const used = usage?.usedBytes ?? BigInt(0);
  const reserved = usage?.reservedBytes ?? BigInt(0);
  const archiveUsed = usage?.archiveUsedBytes ?? BigInt(0);
  const free = (limit: bigint, taken: bigint) => Math.max(0, toNumber(limit - taken));
  return {
    storage: { limitBytes: toNumber(entitlements.storageLimitBytes), usedBytes: toNumber(used), reservedBytes: toNumber(reserved), availableBytes: free(entitlements.storageLimitBytes, used + reserved) },
    archive:
      entitlements.archive.status === "NONE"
        ? null
        : { status: entitlements.archive.status, limitBytes: toNumber(entitlements.archive.storageLimitBytes), usedBytes: toNumber(archiveUsed), availableBytes: free(entitlements.archive.storageLimitBytes, archiveUsed) },
    documents: { available, archived },
  };
}

/**
 * Recalcule les compteurs d'après les documents eux-mêmes et renvoie l'écart avec ce qui est enregistré. Sert aux tests
 * (invariant) et à la maintenance : si l'écart n'est pas nul, un bogue de comptabilité existe quelque part.
 */
export async function checkUsageConsistency(organizationId: string, db: Db | Tx = getDb()): Promise<{ consistent: boolean; stored: { used: bigint; reserved: bigint; archive: bigint }; actual: { used: bigint; reserved: bigint; archive: bigint } }> {
  const usage = await db.storageUsage.findUniqueOrThrow({ where: { organizationId } });
  const used = await db.document.aggregate({ where: { organizationId, status: "AVAILABLE", archivedAt: null }, _sum: { sizeBytes: true } });
  const archive = await db.document.aggregate({ where: { organizationId, status: "AVAILABLE", archivedAt: { not: null } }, _sum: { sizeBytes: true } });
  const reserved = await db.documentUpload.aggregate({ where: { organizationId, status: "PENDING" }, _sum: { reservedBytes: true } });
  const actual = { used: used._sum.sizeBytes ?? BigInt(0), reserved: reserved._sum.reservedBytes ?? BigInt(0), archive: archive._sum.sizeBytes ?? BigInt(0) };
  const stored = { used: usage.usedBytes, reserved: usage.reservedBytes, archive: usage.archiveUsedBytes };
  return { consistent: stored.used === actual.used && stored.reserved === actual.reserved && stored.archive === actual.archive, stored, actual };
}
