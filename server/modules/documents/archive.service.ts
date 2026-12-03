import { getDb } from "@/server/db/client";
import { AppError, errors } from "@/server/lib/errors";
import { recordActivities } from "@/server/modules/audit/activity.service";
import { assertOrganizationActive, requirePermission, type Membership } from "@/server/modules/permissions/authorization.service";
import { explainArchiveRefusal, explainReservationRefusal, tryMoveToArchive, tryRestoreFromArchive } from "@/server/modules/storage/quota.service";

import { selectDocument } from "./document.service";
import { visibleDocumentsWhere } from "./visibility";

/**
 * Archiver ou restaurer PLUSIEURS fichiers d'un coup : TOUT OU RIEN, comme les autres opérations groupées. Si un seul fichier est refusé (déjà archivé,
 * archive absente ou pleine, offre sans la place pour la restauration), rien n'est modifié. La place est déplacée en UNE instruction SQL pour le total
 * (la même qui vérifie la limite de l'abonnement), pas fichier par fichier : deux lots qui se croisent ne dépassent jamais l'archive.
 *
 * Réservé à `documents.archive` (propriétaire et administrateurs), qui voient tous les fichiers ; la règle de visibilité est appliquée quand même : un
 * fichier que la personne ne verrait pas répond comme un fichier inexistant. Pas de dossiers : un dossier ne s'archive pas, seulement des fichiers.
 */

/** Les opérations groupées touchent plusieurs centaines de lignes : plus de temps que les 5 secondes par défaut d'une transaction. */
const BULK_TRANSACTION = { timeout: 60_000, maxWait: 10_000 } as const;

export interface ArchiveChange {
  documents: number;
  bytes: number;
}

async function changeArchiveState(membership: Membership, documentIds: string[], mode: "archive" | "restore", now: Date): Promise<ArchiveChange> {
  await requirePermission(membership, "documents.archive");
  assertOrganizationActive(membership);
  const organizationId = membership.organizationId;
  const visible = await visibleDocumentsWhere(membership);
  const action = mode === "archive" ? ("document.archived" as const) : ("document.restored" as const);

  return getDb().$transaction(async (tx) => {
    const rows = await tx.document.findMany({ where: { id: { in: documentIds }, organizationId, status: "AVAILABLE", AND: [visible] }, select: selectDocument });
    if (rows.length !== documentIds.length) throw errors.documentNotFound(); // un identifiant inconnu, d'une autre organisation ou invisible : même réponse

    const wrongState = rows.some((row) => (mode === "archive" ? row.archivedAt !== null : row.archivedAt === null));
    if (wrongState) throw new AppError("INVALID_STATE", mode === "archive" ? "Un des fichiers est déjà archivé." : "Un des fichiers n'est pas archivé.", 409);

    const changed = await tx.document.updateMany({
      where: { id: { in: documentIds }, organizationId, status: "AVAILABLE", archivedAt: mode === "archive" ? null : { not: null } },
      data: mode === "archive" ? { archivedAt: now, archivedById: membership.userId } : { archivedAt: null, archivedById: null },
    });
    if (changed.count !== rows.length) throw new AppError("INVALID_STATE", "L'état d'un fichier a changé pendant l'opération : réessayez.", 409);

    // Le compteur change dans la même instruction qui vérifie la limite : si elle refuse, tout est annulé (y compris les lignes ci-dessus).
    const bytes = rows.reduce((sum, row) => sum + row.sizeBytes, BigInt(0));
    const moved = mode === "archive" ? await tryMoveToArchive(tx, organizationId, bytes, now) : await tryRestoreFromArchive(tx, organizationId, bytes, now);
    if (!moved) throw mode === "archive" ? await explainArchiveRefusal(tx, organizationId, bytes, now) : await explainReservationRefusal(tx, organizationId, bytes, now);

    await recordActivities(
      tx,
      rows.map((row) => ({ action, organizationId, actorUserId: membership.userId, resourceType: "document", resourceId: row.id, metadata: { name: row.name, sizeBytes: Number(row.sizeBytes) } })),
    );
    return { documents: rows.length, bytes: Number(bytes) };
  }, BULK_TRANSACTION);
}

/** Met ces fichiers dans l'archive : ils quittent le stockage de l'offre (qui retrouve sa place) et occupent l'espace d'archive. */
export const archiveDocuments = (membership: Membership, documentIds: string[], now = new Date()) => changeArchiveState(membership, documentIds, "archive", now);

/** Sort ces fichiers de l'archive et les remet dans le stockage de l'offre, s'il y a la place pour TOUS. */
export const restoreDocuments = (membership: Membership, documentIds: string[], now = new Date()) => changeArchiveState(membership, documentIds, "restore", now);
