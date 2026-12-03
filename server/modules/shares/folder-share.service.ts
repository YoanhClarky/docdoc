import { getDb } from "@/server/db/client";
import { AppError, errors } from "@/server/lib/errors";
import { recordActivity } from "@/server/modules/audit/activity.service";
import { requireFolder } from "@/server/modules/documents/folder.service";
import { createNotifications } from "@/server/modules/notifications/notification.service";
import { assertOrganizationActive, can, requirePermission, type Membership } from "@/server/modules/permissions/authorization.service";
import { assertFeature, getEntitlements } from "@/server/modules/plans/entitlements.service";

import { MAX_RECIPIENTS_PER_SHARE, type ShareView } from "./share.service";

/**
 * Le partage d'un DOSSIER entier avec un ou plusieurs MEMBRES de la même organisation : la personne voit et télécharge tout ce que le dossier
 * contient, sous-dossiers compris, y compris les fichiers qu'on y ajoutera plus tard, tant que le partage existe. Rien d'autre : ni modifier, ni
 * supprimer, ni repartager. La règle de lecture est dans `documents/visibility.ts` (la seule définition de « qui voit quel document »).
 *
 * Ce qui fait la sécurité (en plus de celle du partage d'un document, voir share.service.ts) :
 *  - partager un dossier expose TOUS ses fichiers, même ceux envoyés par d'autres membres : il faut donc gérer les dossiers ET les documents des
 *    autres (`folders.manage` et `documents.manage` : propriétaire et administrateurs), comme pour supprimer un dossier ;
 *  - le partage est attaché au dossier, dans l'organisation : un destinataire doit en être membre actif, et sortir de l'organisation retire ses partages ;
 *  - copier un dossier ne copie jamais ses partages (la copie est privée) ;
 *  - ajouter un fichier dans un dossier partagé le rend visible aux destinataires : l'écran le dit (badge « Partagé » sur le dossier, message dans
 *    la boîte de déplacement).
 */
const selectShare = {
  id: true,
  message: true,
  createdAt: true,
  recipient: { select: { id: true, name: true } },
  sharedBy: { select: { id: true, name: true } },
} as const;

async function requireFolderSharing(membership: Membership): Promise<void> {
  await requirePermission(membership, "folders.manage");
  await requirePermission(membership, "documents.manage");
}

/** Les destinataires d'un dossier (propriétaire et administrateurs). */
export async function listFolderShares(membership: Membership, folderId: string): Promise<ShareView[]> {
  await requireFolderSharing(membership);
  const db = getDb();
  await requireFolder(db, membership.organizationId, folderId);
  return db.folderShare.findMany({ where: { folderId, organizationId: membership.organizationId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: selectShare });
}

export async function shareFolder(membership: Membership, folderId: string, input: { recipientIds: string[]; message?: string }): Promise<{ shares: ShareView[]; created: number }> {
  assertOrganizationActive(membership);
  await requireFolderSharing(membership);
  const db = getDb();
  const organizationId = membership.organizationId;

  assertFeature(await getEntitlements(organizationId, db), "BASIC_SHARING");
  const folder = await requireFolder(db, organizationId, folderId);

  const recipientIds = [...new Set(input.recipientIds)];
  if (recipientIds.includes(membership.userId)) throw new AppError("INVALID_REQUEST", "Vous ne pouvez pas partager un dossier avec vous-même.", 400);
  if (recipientIds.length > MAX_RECIPIENTS_PER_SHARE) throw new AppError("INVALID_REQUEST", `${MAX_RECIPIENTS_PER_SHARE} destinataires au plus à la fois.`, 400);

  // Des membres actifs de CETTE organisation, et personne d'autre. Tout identifiant qui n'en est pas un donne la même réponse.
  const members = await db.organizationMember.findMany({ where: { organizationId, userId: { in: recipientIds }, user: { status: "ACTIVE" } }, select: { userId: true } });
  if (members.length !== recipientIds.length) {
    const found = new Set(members.map((member) => member.userId));
    throw new AppError("RECIPIENT_NOT_FOUND", "Un destinataire n'est pas membre de cette organisation.", 422, { details: { invalid: recipientIds.filter((id) => !found.has(id)) } });
  }
  const actor = await db.user.findUniqueOrThrow({ where: { id: membership.userId }, select: { name: true } });

  const created = await db.$transaction(async (tx) => {
    const existing = await tx.folderShare.findMany({ where: { folderId, recipientId: { in: recipientIds } }, select: { recipientId: true } });
    const already = new Set(existing.map((share) => share.recipientId));
    const fresh = recipientIds.filter((id) => !already.has(id));
    if (fresh.length === 0) return 0;

    await tx.folderShare.createMany({ data: fresh.map((recipientId) => ({ organizationId, folderId, recipientId, sharedById: membership.userId, message: input.message || null })), skipDuplicates: true });
    await createNotifications(
      tx,
      fresh.map((userId) => ({
        userId,
        organizationId,
        type: "FOLDER_SHARED" as const,
        actorId: membership.userId,
        resourceType: "folder",
        resourceId: folderId,
        data: { folderName: folder.name, actorName: actor.name, ...(input.message ? { message: input.message } : {}) },
      })),
    );
    await recordActivity(tx, { action: "folder.shared", organizationId, actorUserId: membership.userId, resourceType: "folder", resourceId: folderId, metadata: { name: folder.name, recipients: fresh.length } });
    return fresh.length;
  });

  const shares = await db.folderShare.findMany({ where: { folderId, organizationId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: selectShare });
  return { shares, created };
}

/**
 * Retire le partage d'un dossier. Peuvent le faire : ceux qui gèrent les dossiers et les documents, la personne qui avait partagé, et le destinataire
 * lui-même (« retirer de ma liste »). Quand quelqu'un d'autre que le destinataire le retire, celui-ci est prévenu. L'accès disparaît tout de suite.
 */
export async function revokeFolderShare(membership: Membership, folderId: string, shareId: string): Promise<void> {
  assertOrganizationActive(membership);
  const db = getDb();
  const share = await db.folderShare.findFirst({
    where: { id: shareId, folderId, organizationId: membership.organizationId },
    select: { id: true, recipientId: true, sharedById: true, folder: { select: { name: true } } },
  });
  if (!share) throw new AppError("NOT_FOUND", "Partage introuvable.", 404);

  const isRecipient = share.recipientId === membership.userId;
  const manages = (await can(membership, "folders.manage")) && (await can(membership, "documents.manage"));
  if (!(isRecipient || share.sharedById === membership.userId || manages)) throw errors.forbidden();

  const actor = await db.user.findUniqueOrThrow({ where: { id: membership.userId }, select: { name: true } });
  await db.$transaction(async (tx) => {
    const removed = await tx.folderShare.deleteMany({ where: { id: share.id, organizationId: membership.organizationId } });
    if (removed.count === 0) return; // retiré entre-temps par quelqu'un d'autre
    if (!isRecipient) {
      await createNotifications(tx, [
        { userId: share.recipientId, organizationId: membership.organizationId, type: "FOLDER_SHARE_REVOKED", actorId: membership.userId, resourceType: "folder", resourceId: folderId, data: { folderName: share.folder.name, actorName: actor.name } },
      ]);
    }
    await recordActivity(tx, { action: "folder.share_revoked", organizationId: membership.organizationId, actorUserId: membership.userId, resourceType: "folder", resourceId: folderId, metadata: { name: share.folder.name, self: isRecipient } });
  });
}

export interface SharedFolderView {
  share: { id: string; sharedAt: Date; message: string | null; sharedBy: { id: string; name: string } | null };
  folder: { id: string; name: string; parentId: string | null };
}

/** Les dossiers que d'autres ont partagés avec la personne (directement : leurs sous-dossiers en héritent sans figurer ici). */
export async function listFoldersSharedWithMe(membership: Membership): Promise<SharedFolderView[]> {
  const rows = await getDb().folderShare.findMany({
    where: { organizationId: membership.organizationId, recipientId: membership.userId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, message: true, createdAt: true, sharedBy: { select: { id: true, name: true } }, folder: { select: { id: true, name: true, parentId: true } } },
  });
  return rows.map((row) => ({ share: { id: row.id, sharedAt: row.createdAt, message: row.message, sharedBy: row.sharedBy }, folder: row.folder }));
}
