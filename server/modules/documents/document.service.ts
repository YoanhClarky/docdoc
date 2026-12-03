import { randomUUID } from "node:crypto";

import { getEnv } from "@/server/config/env";
import { DELETED_DOCUMENT_RETENTION_DAYS, MAX_PENDING_UPLOADS_PER_ORGANIZATION, UPLOAD_RESERVATION_SECONDS, documentKey, isKeyOfDocument } from "@/server/config/storage";
import { type DocumentKind } from "@/lib/document-kinds";
import { getDb, type Db, type Tx } from "@/server/db/client";
import type { Prisma } from "@/server/generated/prisma/client";
import { AppError, errors } from "@/server/lib/errors";
import { escapeLike, sortKey } from "@/server/lib/text";
import { logger } from "@/server/lib/logger";
import { recordActivity } from "@/server/modules/audit/activity.service";
import { assertOrganizationActive, can, requirePermission, type Membership } from "@/server/modules/permissions/authorization.service";
import { getObjectStorage, type PresignedUpload } from "@/server/modules/storage/object-storage";
import {
  commitReservation,
  explainArchiveRefusal,
  explainReservationRefusal,
  releaseDocument,
  releaseReservation,
  tryMoveToArchive,
  tryReserve,
  tryRestoreFromArchive,
} from "@/server/modules/storage/quota.service";

import { requireFolder } from "./folder.service";
import { kindWhere } from "./kinds";
import { visibleDocumentsWhere } from "./visibility";

/**
 * Documents. Le fichier voyage directement entre le navigateur et S3 (adresses signées) ; ce service tient la base :
 * qui a le droit, combien de place reste, dans quel état est chaque document.
 *
 * Ce qui fait la sécurité :
 *  - toutes les lectures filtrent sur `membership.organizationId` (jamais sur l'identifiant seul) ; un document d'une autre
 *    organisation répond comme un document inexistant ;
 *  - la clé S3 est fabriquée ici (tenants/<organisation>/files/<document>), jamais reçue ; elle n'est jamais renvoyée ;
 *  - la taille annoncée réserve la place, mais seule la taille RÉELLE lue sur S3 (HeadObject) compte : un envoi qui ne
 *    correspond pas est refusé et effacé ;
 *  - un envoi non finalisé n'est pas un document : il n'apparaît pas dans les listes et ne se télécharge pas ;
 *  - supprimer est en deux temps (suppression logique, puis effacement S3 après un délai de conservation).
 */
const DAY_MS = 86_400_000;

export interface DocumentView {
  id: string;
  name: string;
  contentType: string;
  sizeBytes: number;
  status: "PENDING" | "AVAILABLE";
  folderId: string | null;
  archived: boolean;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: { id: string; name: string } | null;
  /**
   * Avec combien de personnes ce document est partagé un à un (jamais lesquelles). Seulement dans la LISTE, et seulement pour ceux qui gèrent le document
   * (son auteur, ou `documents.manage`) : pour les autres le champ est absent. 0 : privé (restent l'auteur et ceux qui gèrent tous les documents).
   */
  shareCount?: number;
}

export const selectDocument = {
  id: true,
  name: true,
  contentType: true,
  sizeBytes: true,
  status: true,
  folderId: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
  createdById: true,
  organizationId: true,
  storageKey: true,
  createdBy: { select: { id: true, name: true } },
} as const;

export type DocumentRow = {
  id: string;
  name: string;
  contentType: string;
  sizeBytes: bigint;
  status: "PENDING" | "AVAILABLE" | "DELETED";
  folderId: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdById: string | null;
  organizationId: string;
  storageKey: string;
  createdBy: { id: string; name: string } | null;
};

/** Ce que voit le client : jamais la clé S3, jamais l'identifiant d'organisation (il le connaît déjà). */
export function toView(row: DocumentRow): DocumentView {
  // Un document supprimé n'est jamais montré : toutes les lectures le filtrent, ceci est le dernier filet.
  if (row.status === "DELETED") throw errors.documentNotFound();
  return {
    id: row.id,
    name: row.name,
    contentType: row.contentType,
    sizeBytes: Number(row.sizeBytes),
    status: row.status,
    folderId: row.folderId,
    archived: row.archivedAt !== null,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    createdBy: row.createdBy,
  };
}

/**
 * La clé S3 d'un document, recalculée depuis l'organisation et le document, et comparée à celle de la base. Si elles diffèrent,
 * quelque chose est très anormal (base modifiée à la main, bogue) : on ne touche à aucun objet S3 sur la foi d'une clé suspecte.
 */
export function keyOf(row: { id: string; organizationId: string; storageKey: string }): string {
  const key = documentKey(row.organizationId, row.id);
  if (!isKeyOfDocument(row.storageKey, row.organizationId, row.id)) {
    logger.error({ documentId: row.id }, "la clé S3 enregistrée ne correspond pas à l'organisation et au document : accès refusé");
    throw new AppError("INTERNAL_SERVER_ERROR", "Une erreur interne est survenue. Réessayez plus tard.", 500);
  }
  return key;
}

function isForeignKeyViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "P2003";
}

/**
 * Le droit de modifier (renommer, déplacer, supprimer) un document : tout membre qui peut gérer les documents des autres
 * (documents.manage), ou son auteur (qui doit pouvoir téléverser).
 */
export async function assertCanModify(membership: Membership, document: { createdById: string | null }): Promise<void> {
  if (await can(membership, "documents.manage")) return;
  if (document.createdById === membership.userId && (await can(membership, "documents.upload"))) return;
  throw errors.forbidden();
}

// ------------------------------------------------------------------ envoi

export interface InitiatedUpload {
  document: DocumentView;
  upload: PresignedUpload & { /** Fin de la réservation de place : finalisez avant. */ completeBefore: Date };
}

export async function initiateUpload(
  membership: Membership,
  input: { name: string; size: number; contentType: string; folderId?: string | null },
  now = new Date(),
): Promise<InitiatedUpload> {
  await requirePermission(membership, "documents.upload");
  assertOrganizationActive(membership);

  const db = getDb();
  const organizationId = membership.organizationId;
  const folderId = input.folderId ?? null;
  const size = BigInt(input.size);
  const storage = getObjectStorage(); // refuse tout de suite (503) si le stockage n'est pas configuré
  if (folderId) await requireFolder(db, organizationId, folderId);

  const documentId = randomUUID();
  const key = documentKey(organizationId, documentId);
  // La signature est un calcul local : on la fait AVANT de toucher à la base, pour ne jamais laisser une réservation orpheline si elle échouait.
  const presigned = await storage.presignUpload({ key, sizeBytes: input.size, contentType: input.contentType, expiresInSeconds: getEnv().UPLOAD_URL_TTL_SECONDS });
  const completeBefore = new Date(now.getTime() + UPLOAD_RESERVATION_SECONDS * 1000);

  try {
    const created = await db.$transaction(async (tx) => {
      // 1. La place, d'un seul coup sous la ligne de l'organisation : deux envois simultanés ne peuvent pas dépasser le quota à eux deux.
      if (!(await tryReserve(tx, organizationId, size, now))) throw await explainReservationRefusal(tx, organizationId, size, now);

      // 2. Le plafond d'envois en cours, compté APRÈS la réservation : les demandes de la même organisation passent l'une après l'autre.
      const pending = await tx.documentUpload.count({ where: { organizationId, status: "PENDING" } });
      if (pending >= MAX_PENDING_UPLOADS_PER_ORGANIZATION) {
        throw new AppError("TOO_MANY_PENDING_UPLOADS", "Trop d'envois sont en cours dans cette organisation. Terminez-en avant d'en commencer d'autres.", 429, { retryAfterSeconds: 60 });
      }

      const document = await tx.document.create({
        data: { id: documentId, organizationId, folderId, name: input.name, sortName: sortKey(input.name), contentType: input.contentType, sizeBytes: size, storageKey: key, status: "PENDING", createdById: membership.userId },
        select: selectDocument,
      });
      await tx.documentUpload.create({
        data: { documentId, organizationId, userId: membership.userId, declaredSizeBytes: size, declaredContentType: input.contentType, reservedBytes: size, status: "PENDING", expiresAt: completeBefore },
      });
      return document;
    });
    return { document: toView(created), upload: { ...presigned, completeBefore } };
  } catch (error) {
    if (isForeignKeyViolation(error)) throw errors.folderNotFound(); // le dossier a disparu entre la vérification et l'insertion
    throw error;
  }
}

/** Marque un envoi comme échoué ou expiré, rend la place et rend le document supprimable. Sans effet si un autre traitement l'a déjà fait. */
export async function abandonUpload(db: Db | Tx, input: { documentId: string; uploadId: string; organizationId: string; reservedBytes: bigint; status: "FAILED" | "EXPIRED"; reason: string; actorUserId: string | null }, now: Date): Promise<boolean> {
  const run = async (tx: Tx): Promise<boolean> => {
    const changed = await tx.documentUpload.updateMany({ where: { id: input.uploadId, status: "PENDING" }, data: { status: input.status, failureReason: input.reason } });
    if (changed.count === 0) return false;
    await tx.document.updateMany({ where: { id: input.documentId, organizationId: input.organizationId, status: "PENDING" }, data: { status: "DELETED", deletedAt: now, purgeAfter: now } });
    await releaseReservation(tx, input.organizationId, input.reservedBytes, now);
    await recordActivity(tx, { action: "document.upload_failed", organizationId: input.organizationId, actorUserId: input.actorUserId, resourceType: "document", resourceId: input.documentId, metadata: { reason: input.reason } });
    return true;
  };
  return "$transaction" in db ? db.$transaction(run) : run(db);
}

export async function completeUpload(membership: Membership, documentId: string, now = new Date()): Promise<DocumentView> {
  await requirePermission(membership, "documents.upload");
  assertOrganizationActive(membership);

  const db = getDb();
  const organizationId = membership.organizationId;
  const document = await db.document.findFirst({ where: { id: documentId, organizationId }, select: { ...selectDocument, upload: true } });
  if (!document || !document.upload) throw errors.documentNotFound();
  await assertCanModify(membership, document);

  if (document.status === "AVAILABLE") return toView(document); // déjà finalisé : la demande répétée réussit sans rien changer
  const upload = document.upload;
  if (document.status !== "PENDING") throw errors.documentNotFound();
  if (upload.status === "COMPLETED") {
    // Une autre demande vient de finaliser cet envoi (le document et l'envoi sont lus par deux requêtes, que sa transaction a pu séparer) :
    // la demande répétée réussit, comme celle qui voit le document déjà disponible.
    const finished = await db.document.findFirst({ where: { id: documentId, organizationId, status: "AVAILABLE" }, select: selectDocument });
    if (finished) return toView(finished);
  }
  if (upload.status !== "PENDING") throw new AppError("UPLOAD_EXPIRED", "Cet envoi n'est plus valable. Recommencez-le.", 410);

  const base = { documentId, uploadId: upload.id, organizationId, reservedBytes: upload.reservedBytes, actorUserId: membership.userId };
  if (upload.expiresAt <= now) {
    await abandonUpload(db, { ...base, status: "EXPIRED", reason: "expired" }, now);
    throw new AppError("UPLOAD_EXPIRED", "Cet envoi a expiré. Recommencez-le.", 410);
  }

  // La vérité vient de S3, pas du navigateur : taille et type de l'objet réellement reçu.
  const storage = getObjectStorage();
  const key = keyOf(document);
  const stored = await storage.head(key);
  if (!stored) throw new AppError("UPLOAD_INVALID", "Le fichier n'est pas encore arrivé. Terminez l'envoi puis réessayez.", 409);
  const actual = BigInt(stored.sizeBytes);
  if (!stored.serverSideEncryption) logger.warn({ documentId }, "l'objet S3 n'est pas chiffré au repos : vérifiez le chiffrement par défaut (SSE-S3) du bucket");
  if (actual !== upload.declaredSizeBytes || (stored.contentType ?? "").toLowerCase() !== upload.declaredContentType) {
    // Un objet qui ne correspond pas à ce qui a été annoncé n'entre jamais dans le stockage : on le refuse et on l'efface.
    await abandonUpload(db, { ...base, status: "FAILED", reason: actual !== upload.declaredSizeBytes ? "size_mismatch" : "type_mismatch" }, now);
    await storage.delete(key).catch((error: unknown) => logger.warn({ documentId, error: String(error) }, "effacement de l'objet refusé impossible, le nettoyage s'en chargera"));
    throw new AppError("UPLOAD_INVALID", "Le fichier reçu ne correspond pas à celui qui était annoncé (taille ou type). Il a été refusé.", 422);
  }

  await db.$transaction(async (tx) => {
    // Une seule finalisation gagne : si deux demandes arrivent ensemble, la seconde ne passe pas ce verrou, ne change rien et relit le résultat.
    const claimed = await tx.documentUpload.updateMany({ where: { id: upload.id, status: "PENDING" }, data: { status: "COMPLETED", completedAt: now } });
    if (claimed.count === 0) return;
    await tx.document.update({ where: { id: documentId }, data: { status: "AVAILABLE", availableAt: now, sizeBytes: actual } });
    await commitReservation(tx, organizationId, upload.reservedBytes, actual, now);
    await recordActivity(tx, { action: "document.uploaded", organizationId, actorUserId: membership.userId, resourceType: "document", resourceId: documentId, metadata: { name: document.name, sizeBytes: Number(actual) } });
  });

  const current = await db.document.findFirst({ where: { id: documentId, organizationId }, select: selectDocument });
  // Absent ou pas disponible : le nettoyage des envois expirés est passé entre la vérification et la finalisation.
  if (!current || current.status !== "AVAILABLE") throw new AppError("UPLOAD_EXPIRED", "Cet envoi n'est plus valable. Recommencez-le.", 410);
  return toView(current);
}

// ------------------------------------------------------------------ lecture

export interface ListedDocuments {
  documents: DocumentView[];
  page: number;
  pageSize: number;
  /** Le nombre de documents qui correspondent aux filtres, toutes pages confondues. */
  total: number;
  totalPages: number;
}

export interface ListQuery {
  folderId?: string;
  archived?: boolean;
  q?: string;
  kind?: DocumentKind;
  uploadedBy?: string;
  from?: string;
  to?: string;
  sort: "date" | "name" | "size";
  order: "asc" | "desc";
  page: number;
  pageSize: number;
}

/**
 * La liste paginée des documents DISPONIBLES de l'organisation, avec recherche dans le nom, filtres (dossier, archive, type, auteur,
 * période) et tri (date, nom, taille). Toutes les conditions s'ajoutent à `organizationId` : aucun filtre ne peut sortir de
 * l'organisation (un `uploadedBy` d'une autre organisation ne renvoie rien, comme un identifiant inconnu).
 */
export async function listDocuments(membership: Membership, query: ListQuery): Promise<ListedDocuments> {
  await requirePermission(membership, "documents.read");
  const db = getDb();
  if (query.folderId && query.folderId !== "root") await requireFolder(db, membership.organizationId, query.folderId);

  const where: Prisma.DocumentWhereInput = {
    organizationId: membership.organizationId,
    status: "AVAILABLE", // un envoi non finalisé n'est pas un document disponible
    archivedAt: query.archived ? { not: null } : null,
    ...(query.folderId === "root" ? { folderId: null } : query.folderId ? { folderId: query.folderId } : {}),
    ...(query.q ? { name: { contains: escapeLike(query.q), mode: "insensitive" as const } } : {}),
    ...(query.uploadedBy ? { createdById: query.uploadedBy } : {}),
    ...(query.from || query.to ? { createdAt: { ...(query.from ? { gte: new Date(query.from) } : {}), ...(query.to ? { lte: new Date(query.to) } : {}) } } : {}),
    // Chaque règle dans son propre `AND` : leurs `OR` internes ne se mélangent jamais.
    AND: [await visibleDocumentsWhere(membership), ...(query.kind ? [kindWhere(query.kind)] : [])],
  };

  // Chaque tri se termine par `id` : deux documents qui ont la même valeur ne changent jamais de place d'une page à l'autre.
  const direction = query.order;
  const orderBy: Prisma.DocumentOrderByWithRelationInput[] =
    query.sort === "name"
      ? [{ sortName: direction }, { id: direction }]
      : query.sort === "size"
        ? [{ sizeBytes: direction }, { createdAt: "desc" }, { id: "desc" }]
        : [{ createdAt: direction }, { id: direction }];

  const total = await db.document.count({ where });
  const rows = await db.document.findMany({ where, orderBy, skip: (query.page - 1) * query.pageSize, take: query.pageSize, select: selectDocument });

  // Combien de personnes voient chaque document par un partage direct : seulement pour ceux que la personne gère (les siens, ou tous si elle gère les documents).
  const manager = await can(membership, "documents.manage");
  const countable = rows.filter((row) => manager || row.createdById === membership.userId).map((row) => row.id);
  const counts = countable.length > 0 ? await db.documentShare.groupBy({ by: ["documentId"], where: { organizationId: membership.organizationId, documentId: { in: countable } }, _count: { _all: true } }) : [];
  const shareCounts = new Map(counts.map((entry) => [entry.documentId, entry._count._all]));
  const countableIds = new Set(countable);
  return { documents: rows.map((row) => ({ ...toView(row), ...(countableIds.has(row.id) ? { shareCount: shareCounts.get(row.id) ?? 0 } : {}) })), page: query.page, pageSize: query.pageSize, total, totalPages: Math.max(1, Math.ceil(total / query.pageSize)) };
}

/** Un document disponible de CETTE organisation, ou 404. Un envoi en cours n'est visible que de son auteur et de ceux qui gèrent les documents. */
export async function findVisibleDocument(membership: Membership, documentId: string, db: Db | Tx = getDb()): Promise<DocumentRow> {
  const row = await db.document.findFirst({
    where: { id: documentId, organizationId: membership.organizationId, status: { in: ["AVAILABLE", "PENDING"] }, AND: [await visibleDocumentsWhere(membership)] },
    select: selectDocument,
  });
  if (!row) throw errors.documentNotFound();
  if (row.status === "PENDING") {
    const mayLook = row.createdById === membership.userId || (await can(membership, "documents.manage"));
    if (!mayLook) throw errors.documentNotFound();
  }
  return row;
}

export async function getDocument(membership: Membership, documentId: string): Promise<DocumentView> {
  await requirePermission(membership, "documents.read");
  return toView(await findVisibleDocument(membership, documentId));
}

export async function downloadDocument(membership: Membership, documentId: string): Promise<{ url: string; expiresAt: Date; filename: string; contentType: string; sizeBytes: number }> {
  await requirePermission(membership, "documents.download");
  // Une organisation suspendue ne sert plus de fichiers. Un abonnement expiré, lui, ne retient jamais les documents en otage : on peut toujours les récupérer.
  assertOrganizationActive(membership);

  const row = await getDb().document.findFirst({
    where: { id: documentId, organizationId: membership.organizationId, status: "AVAILABLE", AND: [await visibleDocumentsWhere(membership)] },
    select: selectDocument,
  });
  if (!row) throw errors.documentNotFound();

  const signed = await getObjectStorage().presignDownload({ key: keyOf(row), filename: row.name, expiresInSeconds: getEnv().DOWNLOAD_URL_TTL_SECONDS });
  await recordActivity(getDb(), { action: "document.downloaded", organizationId: membership.organizationId, actorUserId: membership.userId, resourceType: "document", resourceId: row.id, metadata: { name: row.name } });
  return { url: signed.url, expiresAt: signed.expiresAt, filename: row.name, contentType: row.contentType, sizeBytes: Number(row.sizeBytes) };
}

// ------------------------------------------------------------------ modification

export async function updateDocument(membership: Membership, documentId: string, input: { name?: string; folderId?: string | null }): Promise<DocumentView> {
  assertOrganizationActive(membership);
  const db = getDb();
  const row = await findVisibleDocument(membership, documentId, db);
  await assertCanModify(membership, row);
  if (row.status !== "AVAILABLE") throw new AppError("INVALID_STATE", "Ce document n'est pas encore disponible.", 409);
  if (row.archivedAt) throw new AppError("INVALID_STATE", "Ce document est archivé : restaurez-le avant de le modifier.", 409);

  const moving = input.folderId !== undefined && input.folderId !== row.folderId;
  const renaming = input.name !== undefined && input.name !== row.name;
  if (!moving && !renaming) return toView(row);

  try {
    const updated = await db.$transaction(async (tx) => {
      if (moving && input.folderId) await requireFolder(tx, membership.organizationId, input.folderId);
      // `where` rappelle l'organisation et l'état : même en cas de course avec une suppression, on ne modifie jamais autre chose.
      const changed = await tx.document.updateMany({
        where: { id: documentId, organizationId: membership.organizationId, status: "AVAILABLE", archivedAt: null },
        data: { ...(renaming && { name: input.name, sortName: sortKey(input.name!) }), ...(moving && { folderId: input.folderId ?? null }) },
      });
      if (changed.count === 0) throw errors.documentNotFound();
      if (renaming) {
        await recordActivity(tx, { action: "document.renamed", organizationId: membership.organizationId, actorUserId: membership.userId, resourceType: "document", resourceId: documentId, metadata: { from: row.name, to: input.name! } });
      }
      if (moving) {
        await recordActivity(tx, { action: "document.moved", organizationId: membership.organizationId, actorUserId: membership.userId, resourceType: "document", resourceId: documentId, metadata: { name: input.name ?? row.name } });
      }
      return tx.document.findFirstOrThrow({ where: { id: documentId, organizationId: membership.organizationId }, select: selectDocument });
    });
    return toView(updated);
  } catch (error) {
    if (isForeignKeyViolation(error)) throw errors.folderNotFound();
    throw error;
  }
}

/**
 * Suppression logique : le document disparaît tout de suite pour tout le monde et sa place est rendue ; le fichier S3 est effacé
 * plus tard par la maintenance (DELETED_DOCUMENT_RETENTION_DAYS), ce qui laisse une fenêtre de récupération au support.
 */
export async function deleteDocument(membership: Membership, documentId: string, now = new Date()): Promise<void> {
  assertOrganizationActive(membership);
  const db = getDb();
  const row = await findVisibleDocument(membership, documentId, db);
  await assertCanModify(membership, row);
  await db.$transaction((tx) => softDeleteDocument(tx, membership, row, now));
}

/** La suppression logique d'UN document dans une transaction : état, place rendue, historique. Sert aussi à la suppression groupée. */
export async function softDeleteDocument(tx: Tx, membership: Membership, row: Pick<DocumentRow, "id" | "name" | "status" | "sizeBytes" | "archivedAt">, now: Date): Promise<void> {
  const purgeAfter = row.status === "PENDING" ? now : new Date(now.getTime() + DELETED_DOCUMENT_RETENTION_DAYS * DAY_MS);
  const changed = await tx.document.updateMany({
    where: { id: row.id, organizationId: membership.organizationId, status: row.status },
    data: { status: "DELETED", deletedAt: now, deletedById: membership.userId, purgeAfter },
  });
  if (changed.count === 0) throw errors.documentNotFound(); // supprimé ou finalisé entre-temps

  if (row.status === "AVAILABLE") {
    await releaseDocument(tx, membership.organizationId, row.sizeBytes, row.archivedAt !== null, now);
  } else {
    const upload = await tx.documentUpload.findUnique({ where: { documentId: row.id } });
    if (upload && upload.status === "PENDING") {
      await tx.documentUpload.update({ where: { id: upload.id }, data: { status: "FAILED", failureReason: "deleted" } });
      await releaseReservation(tx, membership.organizationId, upload.reservedBytes, now);
    }
  }
  await recordActivity(tx, { action: "document.deleted", organizationId: membership.organizationId, actorUserId: membership.userId, resourceType: "document", resourceId: row.id, metadata: { name: row.name, sizeBytes: Number(row.sizeBytes) } });
}

// ------------------------------------------------------------------ archive

/** Met un document dans l'archive : il quitte le stockage de l'offre (qui retrouve sa place) et occupe l'espace d'archive, acheté à part. */
export async function archiveDocument(membership: Membership, documentId: string, now = new Date()): Promise<DocumentView> {
  await requirePermission(membership, "documents.archive");
  assertOrganizationActive(membership);
  const db = getDb();

  const archived = await db.$transaction(async (tx) => {
    const changed = await tx.document.updateMany({
      where: { id: documentId, organizationId: membership.organizationId, status: "AVAILABLE", archivedAt: null },
      data: { archivedAt: now, archivedById: membership.userId },
    });
    if (changed.count === 0) {
      const existing = await tx.document.findFirst({ where: { id: documentId, organizationId: membership.organizationId, status: "AVAILABLE" }, select: { id: true } });
      throw existing ? new AppError("INVALID_STATE", "Ce document est déjà archivé.", 409) : errors.documentNotFound();
    }
    const row = await tx.document.findFirstOrThrow({ where: { id: documentId, organizationId: membership.organizationId }, select: selectDocument });
    // Le compteur change dans la même instruction qui vérifie l'archive : si elle manque de place, tout est annulé (y compris la ligne ci-dessus).
    if (!(await tryMoveToArchive(tx, membership.organizationId, row.sizeBytes, now))) throw await explainArchiveRefusal(tx, membership.organizationId, row.sizeBytes, now);
    await recordActivity(tx, { action: "document.archived", organizationId: membership.organizationId, actorUserId: membership.userId, resourceType: "document", resourceId: documentId, metadata: { name: row.name, sizeBytes: Number(row.sizeBytes) } });
    return row;
  });
  return toView(archived);
}

/** Sort un document de l'archive et le remet dans le stockage de l'offre, s'il y a la place. */
export async function restoreDocument(membership: Membership, documentId: string, now = new Date()): Promise<DocumentView> {
  await requirePermission(membership, "documents.archive");
  assertOrganizationActive(membership);
  const db = getDb();

  const restored = await db.$transaction(async (tx) => {
    const changed = await tx.document.updateMany({
      where: { id: documentId, organizationId: membership.organizationId, status: "AVAILABLE", archivedAt: { not: null } },
      data: { archivedAt: null, archivedById: null },
    });
    if (changed.count === 0) {
      const existing = await tx.document.findFirst({ where: { id: documentId, organizationId: membership.organizationId, status: "AVAILABLE" }, select: { id: true } });
      throw existing ? new AppError("INVALID_STATE", "Ce document n'est pas archivé.", 409) : errors.documentNotFound();
    }
    const row = await tx.document.findFirstOrThrow({ where: { id: documentId, organizationId: membership.organizationId }, select: selectDocument });
    if (!(await tryRestoreFromArchive(tx, membership.organizationId, row.sizeBytes, now))) throw await explainReservationRefusal(tx, membership.organizationId, row.sizeBytes, now);
    await recordActivity(tx, { action: "document.restored", organizationId: membership.organizationId, actorUserId: membership.userId, resourceType: "document", resourceId: documentId, metadata: { name: row.name, sizeBytes: Number(row.sizeBytes) } });
    return row;
  });
  return toView(restored);
}
