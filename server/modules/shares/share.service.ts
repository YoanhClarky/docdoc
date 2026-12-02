import { getDb } from "@/server/db/client";
import type { Prisma } from "@/server/generated/prisma/client";
import { AppError, errors } from "@/server/lib/errors";
import { escapeLike } from "@/server/lib/text";
import { recordActivity } from "@/server/modules/audit/activity.service";
import { assertCanModify, findVisibleDocument, selectDocument, toView, type DocumentView } from "@/server/modules/documents/document.service";
import { createNotifications } from "@/server/modules/notifications/notification.service";
import { assertOrganizationActive, can, type Membership } from "@/server/modules/permissions/authorization.service";
import { assertFeature, getEntitlements } from "@/server/modules/plans/entitlements.service";

/**
 * Le partage d'un document avec un ou plusieurs MEMBRES de la même organisation. Un partage donne à la personne le droit de VOIR et de
 * TÉLÉCHARGER ce document, rien d'autre (ni modifier, ni supprimer, ni repartager). Chaque nouveau destinataire reçoit une
 * notification dans l'application, dans la même transaction que le partage.
 *
 * Ce qui fait la sécurité :
 *  - seuls l'auteur du document et ceux qui gèrent les documents (OWNER, ADMIN) peuvent partager ou retirer un partage ;
 *  - un destinataire doit être un membre ACTIF de CETTE organisation : on ne partage jamais en dehors, et on ne dit pas si un identifiant
 *    inconnu existe ailleurs (même réponse) ;
 *  - un partage est lié à l'organisation : retirer un membre de l'organisation retire ses partages ;
 *  - le partage demande un abonnement actif qui inclut BASIC_SHARING (les lire reste possible quel que soit l'abonnement).
 */
export const MAX_RECIPIENTS_PER_SHARE = 20;

export interface ShareView {
  id: string;
  recipient: { id: string; name: string };
  sharedBy: { id: string; name: string } | null;
  message: string | null;
  createdAt: Date;
}

const selectShare = {
  id: true,
  message: true,
  createdAt: true,
  recipient: { select: { id: true, name: true } },
  sharedBy: { select: { id: true, name: true } },
} as const;

/** Les destinataires d'un document (réservé à son auteur et à ceux qui gèrent les documents). */
export async function listShares(membership: Membership, documentId: string): Promise<ShareView[]> {
  const db = getDb();
  const document = await findVisibleDocument(membership, documentId, db);
  await assertCanModify(membership, document);
  return db.documentShare.findMany({ where: { documentId, organizationId: membership.organizationId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: selectShare });
}

export async function shareDocument(
  membership: Membership,
  documentId: string,
  input: { recipientIds: string[]; message?: string },
): Promise<{ shares: ShareView[]; created: number }> {
  assertOrganizationActive(membership);
  const db = getDb();
  const organizationId = membership.organizationId;

  assertFeature(await getEntitlements(organizationId, db), "BASIC_SHARING");
  const document = await findVisibleDocument(membership, documentId, db);
  if (document.status !== "AVAILABLE") throw new AppError("INVALID_STATE", "Ce document n'est pas encore disponible : terminez l'envoi avant de le partager.", 409);
  await assertCanModify(membership, document);

  const recipientIds = [...new Set(input.recipientIds)];
  if (recipientIds.includes(membership.userId)) throw new AppError("INVALID_REQUEST", "Vous ne pouvez pas partager un document avec vous-même.", 400);

  // Des membres actifs de CETTE organisation, et personne d'autre. Tout identifiant qui n'en est pas un donne la même réponse.
  const members = await db.organizationMember.findMany({ where: { organizationId, userId: { in: recipientIds }, user: { status: "ACTIVE" } }, select: { userId: true } });
  if (members.length !== recipientIds.length) {
    const found = new Set(members.map((member) => member.userId));
    throw new AppError("RECIPIENT_NOT_FOUND", "Un destinataire n'est pas membre de cette organisation.", 422, { details: { invalid: recipientIds.filter((id) => !found.has(id)) } });
  }
  const actor = await db.user.findUniqueOrThrow({ where: { id: membership.userId }, select: { name: true } });

  const created = await db.$transaction(async (tx) => {
    // Partager deux fois avec la même personne ne crée ni second partage ni seconde notification.
    const existing = await tx.documentShare.findMany({ where: { documentId, recipientId: { in: recipientIds } }, select: { recipientId: true } });
    const already = new Set(existing.map((share) => share.recipientId));
    const fresh = recipientIds.filter((id) => !already.has(id));
    if (fresh.length === 0) return 0;

    await tx.documentShare.createMany({
      data: fresh.map((recipientId) => ({ organizationId, documentId, recipientId, sharedById: membership.userId, message: input.message || null })),
      skipDuplicates: true,
    });
    await createNotifications(
      tx,
      fresh.map((userId) => ({
        userId,
        organizationId,
        type: "DOCUMENT_SHARED" as const,
        actorId: membership.userId,
        resourceType: "document",
        resourceId: documentId,
        data: { documentName: document.name, actorName: actor.name, ...(input.message ? { message: input.message } : {}) },
      })),
    );
    await recordActivity(tx, { action: "document.shared", organizationId, actorUserId: membership.userId, resourceType: "document", resourceId: documentId, metadata: { name: document.name, recipients: fresh.length } });
    return fresh.length;
  });

  const shares = await db.documentShare.findMany({ where: { documentId, organizationId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: selectShare });
  return { shares, created };
}

/**
 * Retire un partage. Peuvent le faire : l'auteur du document, ceux qui gèrent les documents, la personne qui avait partagé, et le
 * destinataire lui-même (« retirer de ma liste »). Quand quelqu'un d'autre que le destinataire le retire, celui-ci est prévenu.
 */
export async function revokeShare(membership: Membership, documentId: string, shareId: string): Promise<void> {
  assertOrganizationActive(membership);
  const db = getDb();
  const share = await db.documentShare.findFirst({
    where: { id: shareId, documentId, organizationId: membership.organizationId },
    select: { id: true, recipientId: true, sharedById: true, document: { select: { name: true, createdById: true } } },
  });
  if (!share) throw new AppError("NOT_FOUND", "Partage introuvable.", 404);

  const isRecipient = share.recipientId === membership.userId;
  const mayRevoke = isRecipient || share.document.createdById === membership.userId || share.sharedById === membership.userId || (await can(membership, "documents.manage"));
  if (!mayRevoke) throw errors.forbidden();

  const actor = await db.user.findUniqueOrThrow({ where: { id: membership.userId }, select: { name: true } });
  await db.$transaction(async (tx) => {
    const removed = await tx.documentShare.deleteMany({ where: { id: share.id, organizationId: membership.organizationId } });
    if (removed.count === 0) return; // retiré entre-temps par quelqu'un d'autre
    if (!isRecipient) {
      await createNotifications(tx, [
        { userId: share.recipientId, organizationId: membership.organizationId, type: "SHARE_REVOKED", actorId: membership.userId, resourceType: "document", resourceId: documentId, data: { documentName: share.document.name, actorName: actor.name } },
      ]);
    }
    await recordActivity(tx, { action: "document.share_revoked", organizationId: membership.organizationId, actorUserId: membership.userId, resourceType: "document", resourceId: documentId, metadata: { name: share.document.name, self: isRecipient } });
  });
}

// ------------------------------------------------------------------ « Partagés avec moi »

export interface SharedWithMeView {
  share: { id: string; sharedAt: Date; message: string | null; sharedBy: { id: string; name: string } | null };
  document: DocumentView;
}

export interface ListedShared {
  items: SharedWithMeView[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

/** Les documents que d'autres ont partagés avec la personne, dans cette organisation. Seuls les documents encore disponibles comptent. */
export async function listSharedWithMe(
  membership: Membership,
  query: { q?: string; sort: "date" | "name" | "size"; order: "asc" | "desc"; page: number; pageSize: number },
): Promise<ListedShared> {
  const db = getDb();
  const where: Prisma.DocumentShareWhereInput = {
    organizationId: membership.organizationId,
    recipientId: membership.userId,
    document: { status: "AVAILABLE", organizationId: membership.organizationId, ...(query.q ? { name: { contains: escapeLike(query.q), mode: "insensitive" as const } } : {}) },
  };
  const direction = query.order;
  const orderBy: Prisma.DocumentShareOrderByWithRelationInput[] =
    query.sort === "name" ? [{ document: { sortName: direction } }, { id: direction }] : query.sort === "size" ? [{ document: { sizeBytes: direction } }, { id: direction }] : [{ createdAt: direction }, { id: direction }];

  const total = await db.documentShare.count({ where });
  const rows = await db.documentShare.findMany({
    where,
    orderBy,
    skip: (query.page - 1) * query.pageSize,
    take: query.pageSize,
    select: { id: true, message: true, createdAt: true, sharedBy: { select: { id: true, name: true } }, document: { select: selectDocument } },
  });
  return {
    items: rows.map((row) => ({ share: { id: row.id, sharedAt: row.createdAt, message: row.message, sharedBy: row.sharedBy }, document: toView(row.document) })),
    page: query.page,
    pageSize: query.pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
  };
}
