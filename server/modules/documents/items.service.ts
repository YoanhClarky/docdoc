import { randomUUID } from "node:crypto";

import { MAX_FOLDERS_PER_ORGANIZATION, MAX_FOLDER_DEPTH, UPLOAD_RESERVATION_SECONDS, documentKey } from "@/server/config/storage";
import { getDb, type Tx } from "@/server/db/client";
import { AppError, errors } from "@/server/lib/errors";
import { logger } from "@/server/lib/logger";
import { sortKey } from "@/server/lib/text";
import { recordActivities, recordActivity } from "@/server/modules/audit/activity.service";
import { assertOrganizationActive, requirePermission, type Membership } from "@/server/modules/permissions/authorization.service";
import { getObjectStorage } from "@/server/modules/storage/object-storage";
import { commitReservation, explainReservationRefusal, releaseReservation, tryReserve } from "@/server/modules/storage/quota.service";

import { assertCanModify, keyOf, softDeleteDocument, type DocumentRow } from "./document.service";
import { depthOf, heightOf, isDescendant, requireFolder, type FolderTree } from "./folder.service";
import { loadSelection, type SelectionInput } from "./selection";

/**
 * Les opérations groupées sur une sélection de fichiers et de dossiers : déplacer, copier, supprimer. Chacune est TOUT OU RIEN du point de vue
 * de l'utilisateur : si un seul élément est refusé (droit, nom déjà pris, quota, panne de S3), rien n'est modifié.
 *
 * Les droits sont ceux des opérations à l'unité, vérifiés pour CHAQUE élément : on ne modifie que les fichiers qu'on a le droit de modifier
 * (les siens, ou tous pour ceux qui gèrent les documents), et les dossiers exigent `folders.manage`.
 */

const isUniqueViolation = (error: unknown) => typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "P2002";
const nameTaken = (details?: unknown) => new AppError("NAME_ALREADY_USED", "Un élément porte déjà ce nom à cet endroit.", 409, details === undefined ? {} : { details });
const lower = (name: string) => name.toLowerCase();

/** Les opérations groupées touchent jusqu'à un millier de lignes : plus de temps que les 5 secondes par défaut d'une transaction. */
const BULK_TRANSACTION = { timeout: 60_000, maxWait: 10_000 } as const;

function assertDepth(tree: FolderTree, targetFolderId: string | null, folderId: string): void {
  if (depthOf(tree, targetFolderId) + heightOf(tree, folderId) > MAX_FOLDER_DEPTH) {
    throw new AppError("INVALID_REQUEST", `Les dossiers ne peuvent pas être imbriqués sur plus de ${MAX_FOLDER_DEPTH} niveaux.`, 400);
  }
}

// ------------------------------------------------------------------ déplacer

export interface MoveInput extends SelectionInput {
  targetFolderId: string | null;
}

export async function moveItems(membership: Membership, input: MoveInput): Promise<{ documents: number; folders: number }> {
  assertOrganizationActive(membership);
  if (input.folderIds.length > 0) await requirePermission(membership, "folders.manage");
  const db = getDb();
  const organizationId = membership.organizationId;
  const target = input.targetFolderId;

  try {
    return await db.$transaction(async (tx) => {
      const targetFolder = target ? await requireFolder(tx, organizationId, target) : null;
      const selection = await loadSelection(tx, membership, input);
      const { tree } = selection;

      // Déplacer un dossier ET ce qu'il contient dans la même opération n'a pas de sens : on refuse plutôt que de deviner.
      const selectedFolders = new Set(input.folderIds);
      const redundant =
        selection.roots.length !== input.folderIds.length || input.documentIds.length !== selection.direct.length;
      if (redundant) throw new AppError("INVALID_REQUEST", "Un élément ne peut pas être déplacé en même temps que le dossier qui le contient.", 400);

      for (const row of selection.direct) {
        await assertCanModify(membership, row);
        if (row.archivedAt) throw new AppError("INVALID_STATE", "Un fichier archivé ne peut pas être déplacé : restaurez-le d'abord.", 409);
      }
      for (const folderId of selectedFolders) {
        if (target && isDescendant(tree, target, folderId)) throw new AppError("INVALID_REQUEST", "Un dossier ne peut pas être déplacé dans lui-même ni dans l'un de ses sous-dossiers.", 400);
        assertDepth(tree, target, folderId);
      }

      // Les noms de dossiers sont uniques par dossier parent : on le vérifie ici pour dire lesquels posent problème (l'index unique reste le dernier garde-fou).
      const movingFolders = input.folderIds.filter((id) => tree.get(id)!.parentId !== target);
      const takenNames = new Set([...tree.values()].filter((folder) => folder.parentId === target && !selectedFolders.has(folder.id)).map((folder) => lower(folder.name)));
      const conflicts: string[] = [];
      for (const folderId of movingFolders) {
        const name = tree.get(folderId)!.name;
        if (takenNames.has(lower(name))) conflicts.push(name);
        takenNames.add(lower(name));
      }
      if (conflicts.length > 0) throw nameTaken({ names: conflicts });

      const movingDocuments = selection.direct.filter((row) => row.folderId !== target);
      if (movingDocuments.length > 0) {
        const changed = await tx.document.updateMany({
          where: { id: { in: movingDocuments.map((row) => row.id) }, organizationId, status: "AVAILABLE", archivedAt: null },
          data: { folderId: target },
        });
        if (changed.count !== movingDocuments.length) throw errors.documentNotFound(); // un fichier a été supprimé ou archivé pendant ce temps
      }
      for (const folderId of movingFolders) await tx.folder.update({ where: { id: folderId }, data: { parentId: target } });

      const to = targetFolder?.name ?? "racine";
      for (const row of movingDocuments) await recordActivity(tx, { action: "document.moved", organizationId, actorUserId: membership.userId, resourceType: "document", resourceId: row.id, metadata: { name: row.name, to } });
      for (const folderId of movingFolders) await recordActivity(tx, { action: "folder.moved", organizationId, actorUserId: membership.userId, resourceType: "folder", resourceId: folderId, metadata: { name: tree.get(folderId)!.name, to } });
      return { documents: movingDocuments.length, folders: movingFolders.length };
    }, BULK_TRANSACTION);
  } catch (error) {
    if (isUniqueViolation(error)) throw nameTaken();
    throw error;
  }
}

// ------------------------------------------------------------------ supprimer

/**
 * Supprime les fichiers choisis et les dossiers choisis AVEC tout leur contenu. Supprimer un dossier exige de pouvoir gérer les dossiers ET les
 * documents des autres (propriétaire, administrateur) : il contient peut-être des fichiers que d'autres ont envoyés. Les fichiers sont
 * supprimés « logiquement » (récupérables pendant la période de conservation), comme à l'unité.
 */
export async function deleteItems(membership: Membership, input: SelectionInput, now = new Date()): Promise<{ documents: number; folders: number }> {
  assertOrganizationActive(membership);
  if (input.folderIds.length > 0) {
    await requirePermission(membership, "folders.manage");
    await requirePermission(membership, "documents.manage");
  }
  const db = getDb();
  const organizationId = membership.organizationId;

  return db.$transaction(async (tx) => {
    const selection = await loadSelection(tx, membership, input, { nested: "everything" });
    const documents: DocumentRow[] = [...selection.direct, ...selection.nested];
    for (const row of selection.direct) await assertCanModify(membership, row);

    for (const row of documents) await softDeleteDocument(tx, membership, row, now);

    if (selection.folderIds.length > 0) {
      // Les fichiers déjà supprimés (en attente d'effacement sur S3) ne retiennent pas leur dossier.
      await tx.document.updateMany({ where: { organizationId, folderId: { in: selection.folderIds } }, data: { folderId: null } });
      // Du plus profond au plus haut : un dossier ne peut être supprimé que sans enfant (le parent est protégé par la base).
      for (const folderId of [...selection.folderIds].reverse()) {
        await tx.folder.delete({ where: { id: folderId } });
        await recordActivity(tx, { action: "folder.deleted", organizationId, actorUserId: membership.userId, resourceType: "folder", resourceId: folderId, metadata: { name: selection.tree.get(folderId)!.name } });
      }
    }
    return { documents: documents.length, folders: selection.folderIds.length };
  }, BULK_TRANSACTION);
}

// ------------------------------------------------------------------ copier

/** « rapport.pdf » devient « rapport (copie).pdf », puis « rapport (copie 2).pdf » : le premier nom libre. */
export function copyName(name: string, taken: ReadonlySet<string>, maxLength: number): string {
  if (!taken.has(lower(name))) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : "";
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? " (copie)" : ` (copie ${n})`;
    const candidate = `${stem.slice(0, Math.max(1, maxLength - suffix.length - extension.length))}${suffix}${extension}`;
    if (!taken.has(lower(candidate))) return candidate;
  }
}

interface PlannedCopy {
  source: DocumentRow;
  id: string;
  key: string;
  name: string;
  folderId: string | null;
}

/**
 * Copie les fichiers choisis et les dossiers choisis AVEC leur contenu (seulement ce que la personne a le droit de voir) vers un dossier.
 * La copie se fait chez S3 : rien ne transite par le serveur. Les copies appartiennent à la personne qui copie, et occupent de la place dans
 * l'offre comme n'importe quel fichier (réservée d'un coup avant de commencer, donc jamais de dépassement du quota). Si une copie échoue,
 * tout est annulé : place rendue, fichiers et dossiers créés retirés.
 */
export async function copyItems(membership: Membership, input: MoveInput, now = new Date()): Promise<{ documents: number; folders: number; bytes: number }> {
  await requirePermission(membership, "documents.upload");
  if (input.folderIds.length > 0) await requirePermission(membership, "folders.manage");
  assertOrganizationActive(membership);
  const storage = getObjectStorage(); // refuse tout de suite (503) si le stockage n'est pas configuré
  const db = getDb();
  const organizationId = membership.organizationId;
  const target = input.targetFolderId;
  const completeBefore = new Date(now.getTime() + UPLOAD_RESERVATION_SECONDS * 1000);

  // 1. Tout préparer et réserver la place, en une transaction. Les nouveaux fichiers sont « en cours d'envoi » tant que S3 n'a pas copié.
  let plan: { copies: PlannedCopy[]; createdFolders: string[]; rootCopies: Array<{ id: string; name: string }>; total: bigint };
  try {
    plan = await db.$transaction(async (tx) => {
      if (target) await requireFolder(tx, organizationId, target);
      const selection = await loadSelection(tx, membership, input);
      const { tree } = selection;
      const sources: DocumentRow[] = [...selection.direct, ...selection.nested];
      if (sources.some((row) => row.archivedAt)) throw new AppError("INVALID_STATE", "Un fichier archivé ne peut pas être copié : restaurez-le d'abord.", 409);

      for (const root of selection.roots) assertDepth(tree, target, root);
      if (tree.size + selection.folderIds.length > MAX_FOLDERS_PER_ORGANIZATION) {
        throw new AppError("INVALID_REQUEST", `Une organisation ne peut pas avoir plus de ${MAX_FOLDERS_PER_ORGANIZATION} dossiers.`, 400);
      }

      // Les noms libres à l'arrivée : dossiers (uniques par parent) et fichiers (on évite les doublons visibles).
      const takenFolders = new Set([...tree.values()].filter((folder) => folder.parentId === target).map((folder) => lower(folder.name)));
      const existingDocuments = await tx.document.findMany({ where: { organizationId, folderId: target, status: "AVAILABLE" }, select: { name: true } });
      const takenDocuments = new Set(existingDocuments.map((row) => lower(row.name)));

      const newFolderId = new Map<string, string>();
      const folderOrder: Array<{ id: string; parentId: string | null; name: string }> = [];
      const rootCopies: Array<{ id: string; name: string }> = [];
      for (const folderId of selection.folderIds) {
        const source = tree.get(folderId)!;
        const isRoot = selection.roots.includes(folderId);
        const name = isRoot ? copyName(source.name, takenFolders, 120) : source.name;
        if (isRoot) takenFolders.add(lower(name));
        const id = randomUUID();
        newFolderId.set(folderId, id);
        folderOrder.push({ id, parentId: isRoot ? target : (newFolderId.get(source.parentId!) ?? null), name });
        if (isRoot) rootCopies.push({ id, name });
      }

      const copies: PlannedCopy[] = [];
      const place = (row: DocumentRow, folderId: string | null, name: string) => {
        const id = randomUUID();
        copies.push({ source: row, id, key: documentKey(organizationId, id), name, folderId });
      };
      for (const row of selection.direct) {
        const name = copyName(row.name, takenDocuments, 255);
        takenDocuments.add(lower(name));
        place(row, target, name);
      }
      for (const row of selection.nested) place(row, newFolderId.get(row.folderId!)!, row.name);

      const total = copies.reduce((sum, copy) => sum + copy.source.sizeBytes, BigInt(0));
      if (total > BigInt(0) && !(await tryReserve(tx, organizationId, total, now))) throw await explainReservationRefusal(tx, organizationId, total, now);

      // Une instruction par table (et non une par ligne) : un dossier de mille fichiers ne fait pas des milliers d'allers-retours à la base.
      // Les dossiers se référencent entre eux dans la même instruction : la contrainte est vérifiée à la fin de l'instruction.
      await tx.folder.createMany({ data: folderOrder.map((folder) => ({ id: folder.id, organizationId, parentId: folder.parentId, name: folder.name, createdById: membership.userId })) });
      await tx.document.createMany({
        data: copies.map((copy) => ({ id: copy.id, organizationId, folderId: copy.folderId, name: copy.name, sortName: sortKey(copy.name), contentType: copy.source.contentType, sizeBytes: copy.source.sizeBytes, storageKey: copy.key, status: "PENDING" as const, createdById: membership.userId })),
      });
      await tx.documentUpload.createMany({
        data: copies.map((copy) => ({ documentId: copy.id, organizationId, userId: membership.userId, declaredSizeBytes: copy.source.sizeBytes, declaredContentType: copy.source.contentType, reservedBytes: copy.source.sizeBytes, status: "PENDING" as const, expiresAt: completeBefore })),
      });
      return { copies, createdFolders: folderOrder.map((folder) => folder.id), rootCopies, total };
    }, BULK_TRANSACTION);
  } catch (error) {
    if (isUniqueViolation(error)) throw nameTaken();
    throw error;
  }

  // 2. La copie chez S3, quatre à la fois. Au premier échec on arrête d'en lancer d'autres.
  const copiedKeys: string[] = [];
  let failure: unknown = null;
  const queue = [...plan.copies];
  await Promise.all(
    Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (failure === null) {
        const next = queue.shift();
        if (!next) return;
        try {
          await storage.copy(keyOf(next.source), next.key);
          copiedKeys.push(next.key);
        } catch (error) {
          failure = error;
        }
      }
    }),
  );

  if (failure !== null) {
    await cancelCopy(organizationId, plan, copiedKeys, now);
    throw failure;
  }

  // 3. Tout est copié : les fichiers deviennent disponibles et la place retenue devient de la place utilisée, en une transaction.
  await db.$transaction(async (tx) => {
    const ids = plan.copies.map((copy) => copy.id);
    if (ids.length > 0) {
      const uploads = await tx.documentUpload.updateMany({ where: { documentId: { in: ids }, status: "PENDING" }, data: { status: "COMPLETED", completedAt: now } });
      const documents = await tx.document.updateMany({ where: { id: { in: ids }, organizationId, status: "PENDING" }, data: { status: "AVAILABLE", availableAt: now } });
      if (uploads.count !== ids.length || documents.count !== ids.length) throw new AppError("UPLOAD_EXPIRED", "Cette copie n'est plus valable. Recommencez-la.", 410);
      await commitReservation(tx, organizationId, plan.total, plan.total, now);
    }
    await recordActivities(tx, [
      ...plan.copies.map((copy) => ({ action: "document.copied" as const, organizationId, actorUserId: membership.userId, resourceType: "document", resourceId: copy.id, metadata: { name: copy.name, sizeBytes: Number(copy.source.sizeBytes) } })),
      ...plan.rootCopies.map((root) => ({ action: "folder.copied" as const, organizationId, actorUserId: membership.userId, resourceType: "folder", resourceId: root.id, metadata: { name: root.name } })),
    ]);
  }, BULK_TRANSACTION);

  return { documents: plan.copies.length, folders: plan.createdFolders.length, bytes: Number(plan.total) };
}

/** Une copie a échoué : on rend la place, on retire fichiers et dossiers créés, et on efface (si possible) les objets déjà copiés. Jamais d'erreur ici. */
async function cancelCopy(organizationId: string, plan: { copies: PlannedCopy[]; createdFolders: string[]; total: bigint }, copiedKeys: string[], now: Date): Promise<void> {
  try {
    await getDb().$transaction(async (tx: Tx) => {
      const ids = plan.copies.map((copy) => copy.id);
      if (ids.length > 0) {
        await tx.documentUpload.updateMany({ where: { documentId: { in: ids }, status: "PENDING" }, data: { status: "FAILED", failureReason: "copy_failed" } });
        await tx.document.updateMany({ where: { id: { in: ids }, organizationId, status: "PENDING" }, data: { status: "DELETED", deletedAt: now, purgeAfter: now, folderId: null } });
        await releaseReservation(tx, organizationId, plan.total, now);
      }
      for (const folderId of [...plan.createdFolders].reverse()) await tx.folder.deleteMany({ where: { id: folderId, organizationId } });
    }, BULK_TRANSACTION);
  } catch (error) {
    logger.error({ organizationId, error: String(error) }, "annulation d'une copie groupée impossible : le nettoyage des envois expirés s'en chargera");
  }
  const storage = getObjectStorage();
  await Promise.all(copiedKeys.map((key) => storage.delete(key).catch((error: unknown) => logger.warn({ error: String(error) }, "effacement d'une copie annulée impossible, la maintenance s'en chargera"))));
}

