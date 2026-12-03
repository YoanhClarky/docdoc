import { documentKey, isKeyOfDocument } from "@/server/config/storage";
import { getDb } from "@/server/db/client";
import { logger } from "@/server/lib/logger";
import { recordActivity } from "@/server/modules/audit/activity.service";
import { getObjectStorage } from "@/server/modules/storage/object-storage";

import { abandonUpload } from "./document.service";

/**
 * La maintenance des documents, à lancer régulièrement (cron : `npm run maintenance:purge`).
 *
 *  1. Les envois abandonnés : une demande d'envoi dont la réservation a expiré sans finalisation devient un échec, sa place est rendue
 *     et son document est marqué supprimé.
 *  2. L'effacement physique : un document supprimé (ou un envoi échoué) dont le délai de conservation est passé est effacé de S3.
 *  3. Les billets de téléchargement groupé (ZIP) périmés sont supprimés.
 *
 * Aucun des deux ne touche à un document disponible. L'effacement S3 recalcule la clé depuis l'organisation et le document et refuse
 * toute clé qui ne correspond pas : il ne supprime jamais « ce que dit la base » sans cette vérification.
 */
const BATCH = 200;

/** Passe les envois périmés en EXPIRED et rend leur place. Renvoie le nombre d'envois traités. */
export async function expireStaleUploads(now = new Date()): Promise<number> {
  const db = getDb();
  const stale = await db.documentUpload.findMany({ where: { status: "PENDING", expiresAt: { lte: now } }, orderBy: { expiresAt: "asc" }, take: BATCH });
  let expired = 0;
  for (const upload of stale) {
    const done = await abandonUpload(db, { documentId: upload.documentId, uploadId: upload.id, organizationId: upload.organizationId, reservedBytes: upload.reservedBytes, status: "EXPIRED", reason: "expired", actorUserId: null }, now);
    if (done) expired++;
  }
  return expired;
}

/** Efface de S3 les documents supprimés dont le délai est passé. Un échec sur l'un n'arrête pas les autres : il sera retenté au prochain passage. */
export async function purgeDeletedDocuments(now = new Date()): Promise<{ purged: number; failed: number }> {
  const db = getDb();
  const due = await db.document.findMany({
    where: { status: "DELETED", purgedAt: null, purgeAfter: { lte: now } },
    orderBy: { purgeAfter: "asc" },
    take: BATCH,
    select: { id: true, organizationId: true, storageKey: true },
  });
  if (due.length === 0) return { purged: 0, failed: 0 };

  const storage = getObjectStorage();
  let purged = 0;
  let failed = 0;
  for (const document of due) {
    try {
      if (!isKeyOfDocument(document.storageKey, document.organizationId, document.id)) {
        logger.error({ documentId: document.id }, "clé S3 incohérente : effacement refusé");
        failed++;
        continue;
      }
      await storage.delete(documentKey(document.organizationId, document.id)); // sans effet si l'objet n'existe plus
      await db.$transaction(async (tx) => {
        await tx.document.update({ where: { id: document.id }, data: { purgedAt: now } });
        await recordActivity(tx, { action: "document.purged", organizationId: document.organizationId, actorUserId: null, resourceType: "document", resourceId: document.id });
      });
      purged++;
    } catch (error) {
      failed++;
      logger.warn({ documentId: document.id, error: error instanceof Error ? error.message : String(error) }, "effacement S3 impossible, nouvel essai au prochain passage");
    }
  }
  return { purged, failed };
}

/** Supprime les billets de téléchargement groupé périmés depuis plus d'une heure (ils ne valent que deux minutes). */
export async function purgeDownloadTickets(now = new Date()): Promise<number> {
  const result = await getDb().downloadTicket.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - 3_600_000) } } });
  return result.count;
}

export async function runDocumentMaintenance(now = new Date()): Promise<{ expiredUploads: number; purged: number; failed: number; tickets: number }> {
  const expiredUploads = await expireStaleUploads(now);
  const { purged, failed } = await purgeDeletedDocuments(now);
  const tickets = await purgeDownloadTickets(now);
  return { expiredUploads, purged, failed, tickets };
}
