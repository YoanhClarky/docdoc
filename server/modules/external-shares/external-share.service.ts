import { getEnv } from "@/server/config/env";
import { getDb } from "@/server/db/client";
import type { Prisma } from "@/server/generated/prisma/client";
import { AppError, errors } from "@/server/lib/errors";
import { recordActivities } from "@/server/modules/audit/activity.service";
import { findVisibleDocument, keyOf, selectDocument } from "@/server/modules/documents/document.service";
import { loadTree, requireFolder, subtreeIds } from "@/server/modules/documents/folder.service";
import { createNotifications, type NewNotification } from "@/server/modules/notifications/notification.service";
import { assertOrganizationActive, can, requirePermission, type Membership } from "@/server/modules/permissions/authorization.service";
import { assertFeature, getEntitlements } from "@/server/modules/plans/entitlements.service";
import { getObjectStorage } from "@/server/modules/storage/object-storage";

import { MAX_EXTERNAL_SHARE_DAYS } from "./schemas";

/**
 * Le partage entre ORGANISATIONS : une organisation donne à une autre l'accès en LECTURE SEULE à un fichier ou à un dossier, pour une durée limitée.
 *
 * Ce qui fait la sécurité (chaque point est vérifié par un test) :
 *  - DEUX consentements : l'organisation qui partage envoie une demande ; rien ne s'ouvre avant que les administrateurs de l'organisation destinataire
 *    l'aient ACCEPTÉE, et ce sont eux qui choisissent qui, chez eux, voit le partage (leurs administrateurs seulement, ou tous leurs membres) ;
 *  - une date de fin OBLIGATOIRE (90 jours au plus, contrainte en base) : passée, plus rien ne s'ouvre, sans attendre un traitement ;
 *  - l'accès est revérifié À CHAQUE REQUÊTE (état, date de fin, organisations actives, appartenance et audience), jamais « une fois pour toutes » ;
 *  - lecture seule : voir et télécharger, rien d'autre ; pas de repartage (on ne partage que ce qui est chez soi) ; aucune clé S3 n'est donnée, seulement
 *    des adresses signées de quelques secondes, après contrôle ; un fichier n'est atteignable que s'il est DANS le partage (le dossier partagé et ses
 *    sous-dossiers, ou le fichier partagé) ;
 *  - retrait immédiat, des deux côtés ; les octets restent chez l'organisation qui partage (son stockage, son quota) ;
 *  - on ne permet pas de deviner quelles organisations existent : la réponse est la même que l'identifiant saisi existe ou non, et un partage vers une
 *    organisation inconnue ne peut jamais être accepté (contrainte en base) ;
 *  - chaque étape est écrite dans l'historique des DEUX organisations, et l'autre côté est notifié.
 */
export const MAX_PENDING_PER_RECIPIENT = 20;
export const MAX_OPEN_EXTERNAL_SHARES = 200;
const DAY_MS = 86_400_000;

export type ExternalShareStatus = "PENDING" | "ACCEPTED" | "REJECTED" | "REVOKED" | "EXPIRED";

/** L'état réel : un partage en attente ou accepté dont la date de fin est passée est « expiré », sans attendre qu'un traitement le note. */
function effectiveStatus(row: { status: "PENDING" | "ACCEPTED" | "REJECTED" | "REVOKED"; expiresAt: Date }, now: Date): ExternalShareStatus {
  return (row.status === "PENDING" || row.status === "ACCEPTED") && row.expiresAt <= now ? "EXPIRED" : row.status;
}

const isUniqueViolation = (error: unknown) => typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "P2002";
const unavailable = () => new AppError("NOT_FOUND", "Ce partage n'est pas disponible.", 404);

export interface ExternalShareView {
  id: string;
  direction: "sent" | "received";
  status: ExternalShareStatus;
  audience: "ADMINS" | "ALL_MEMBERS";
  message: string | null;
  expiresAt: Date;
  createdAt: Date;
  respondedAt: Date | null;
  lastAccessAt: Date | null;
  resource: { type: "folder" | "document"; name: string };
  /** L'AUTRE organisation. Côté expéditeur : le nom du destinataire n'apparaît qu'une fois le partage accepté (avant : seulement l'identifiant saisi). */
  counterpart: { name: string | null; slug: string | null };
  createdBy: string | null;
}

const selectShare = {
  id: true,
  status: true,
  audience: true,
  message: true,
  expiresAt: true,
  createdAt: true,
  respondedAt: true,
  lastAccessAt: true,
  recipientSlug: true,
  ownerOrganization: { select: { name: true } },
  recipientOrganization: { select: { name: true } },
  folder: { select: { name: true } },
  document: { select: { name: true } },
  createdBy: { select: { name: true } },
} satisfies Prisma.ExternalShareSelect;

type ShareRow = Prisma.ExternalShareGetPayload<{ select: typeof selectShare }>;

function toView(row: ShareRow, direction: "sent" | "received", now: Date): ExternalShareView {
  const status = effectiveStatus(row, now);
  return {
    id: row.id,
    direction,
    status,
    audience: row.audience,
    message: row.message,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    respondedAt: row.respondedAt,
    lastAccessAt: row.lastAccessAt,
    resource: row.folder ? { type: "folder", name: row.folder.name } : { type: "document", name: row.document?.name ?? "" },
    counterpart: direction === "sent" ? { name: row.status === "ACCEPTED" ? (row.recipientOrganization?.name ?? null) : null, slug: row.recipientSlug } : { name: row.ownerOrganization.name, slug: null },
    createdBy: row.createdBy?.name ?? null,
  };
}

/** Les administrateurs actifs d'une organisation (ceux qui reçoivent les demandes et les réponses). */
async function adminsOf(db: ReturnType<typeof getDb>, organizationId: string): Promise<string[]> {
  const rows = await db.organizationMember.findMany({ where: { organizationId, role: { key: { in: ["OWNER", "ADMIN"] } }, user: { status: "ACTIVE" } }, select: { userId: true } });
  return rows.map((row) => row.userId);
}

// ------------------------------------------------------------------ envoyer

export type ShareTarget = { kind: "folder"; folderId: string } | { kind: "document"; documentId: string };

export async function createExternalShare(
  membership: Membership,
  target: ShareTarget,
  input: { recipientSlug: string; expiresInDays: number; message?: string },
  now = new Date(),
): Promise<{ share: ExternalShareView; created: boolean }> {
  assertOrganizationActive(membership);
  // Envoyer ouvre des fichiers (peut-être ceux d'autres membres) à l'extérieur : réservé à ceux qui gèrent ces fichiers ET les partages externes.
  await requirePermission(membership, "external_sharing.manage");
  await requirePermission(membership, "documents.manage");
  if (target.kind === "folder") await requirePermission(membership, "folders.manage");
  const db = getDb();
  const ownerId = membership.organizationId;
  assertFeature(await getEntitlements(ownerId, db, now), "EXTERNAL_SHARING");

  let resourceName: string;
  if (target.kind === "folder") {
    resourceName = (await requireFolder(db, ownerId, target.folderId)).name;
  } else {
    const document = await findVisibleDocument(membership, target.documentId, db);
    if (document.status !== "AVAILABLE") throw new AppError("INVALID_STATE", "Ce document n'est pas encore disponible : terminez l'envoi avant de le partager.", 409);
    resourceName = document.name;
  }

  const recipient = await db.organization.findUnique({ where: { slug: input.recipientSlug }, select: { id: true, name: true } });
  if (recipient?.id === ownerId) throw new AppError("INVALID_REQUEST", "Une organisation ne peut pas partager un élément avec elle-même.", 400);

  // Des plafonds : un partage vers n'importe qui, en masse, serait un moyen d'importuner d'autres organisations ou de tout exfiltrer.
  const open = await db.externalShare.count({ where: { ownerOrganizationId: ownerId, status: { in: ["PENDING", "ACCEPTED"] }, expiresAt: { gt: now } } });
  if (open >= MAX_OPEN_EXTERNAL_SHARES) throw new AppError("INVALID_REQUEST", `Trop de partages externes en cours (${MAX_OPEN_EXTERNAL_SHARES} au plus) : retirez-en avant d'en créer.`, 400);
  const pending = await db.externalShare.count({ where: { ownerOrganizationId: ownerId, recipientSlug: input.recipientSlug, status: "PENDING", expiresAt: { gt: now } } });
  if (pending >= MAX_PENDING_PER_RECIPIENT) throw new AppError("INVALID_REQUEST", "Trop de demandes en attente pour cette organisation : attendez qu'elle y réponde.", 400);

  const expiresAt = new Date(now.getTime() + Math.min(input.expiresInDays, MAX_EXTERNAL_SHARE_DAYS) * DAY_MS);
  const actor = await db.user.findUniqueOrThrow({ where: { id: membership.userId }, select: { name: true } });
  const owner = await db.organization.findUniqueOrThrow({ where: { id: ownerId }, select: { name: true } });
  const recipientAdmins = recipient ? await adminsOf(db, recipient.id) : [];

  try {
    const created = await db.$transaction(async (tx) => {
      const row = await tx.externalShare.create({
        data: {
          ownerOrganizationId: ownerId,
          recipientOrganizationId: recipient?.id ?? null,
          recipientSlug: input.recipientSlug,
          folderId: target.kind === "folder" ? target.folderId : null,
          documentId: target.kind === "document" ? target.documentId : null,
          expiresAt,
          message: input.message || null,
          createdById: membership.userId,
          createdAt: now,
        },
        select: selectShare,
      });
      if (recipient) {
        await createNotifications(
          tx,
          recipientAdmins.map(
            (userId): NewNotification => ({ userId, organizationId: recipient.id, type: "EXTERNAL_SHARE_REQUESTED", actorId: membership.userId, resourceType: "external_share", data: { organizationName: owner.name, resourceName, actorName: actor.name, ...(input.message ? { message: input.message } : {}) } }),
          ),
        );
      }
      await recordActivities(tx, [
        { action: "external_share.created", organizationId: ownerId, actorUserId: membership.userId, resourceType: target.kind, resourceId: target.kind === "folder" ? target.folderId : target.documentId, metadata: { name: resourceName, other: input.recipientSlug, days: input.expiresInDays } },
      ]);
      return row;
    });
    return { share: toView(created, "sent", now), created: true };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // Déjà partagé (en attente ou accepté) avec ce destinataire : la demande répétée réussit sans rien créer ni renotifier.
    const existing = await db.externalShare.findFirst({
      where: { ownerOrganizationId: ownerId, recipientSlug: input.recipientSlug, status: { in: ["PENDING", "ACCEPTED"] }, ...(target.kind === "folder" ? { folderId: target.folderId } : { documentId: target.documentId }) },
      select: selectShare,
    });
    if (!existing) throw error;
    return { share: toView(existing, "sent", now), created: false };
  }
}

// ------------------------------------------------------------------ lister

export async function listExternalShares(membership: Membership, direction: "sent" | "received", now = new Date()): Promise<ExternalShareView[]> {
  const db = getDb();
  const organizationId = membership.organizationId;
  const manages = await can(membership, "external_sharing.manage");

  if (direction === "sent") {
    await requirePermission(membership, "external_sharing.manage");
    const rows = await db.externalShare.findMany({ where: { ownerOrganizationId: organizationId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 200, select: selectShare });
    return rows.map((row) => toView(row, "sent", now));
  }
  // Reçus : les administrateurs voient les demandes et tout ce qui a été accepté ; un membre voit seulement ce qui a été accepté POUR TOUS les membres, et encore valable.
  const where: Prisma.ExternalShareWhereInput = manages
    ? { recipientOrganizationId: organizationId }
    : { recipientOrganizationId: organizationId, status: "ACCEPTED", audience: "ALL_MEMBERS", expiresAt: { gt: now } };
  const rows = await db.externalShare.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 200, select: selectShare });
  return rows.map((row) => toView(row, "received", now));
}

// ------------------------------------------------------------------ répondre

export async function respondToExternalShare(membership: Membership, shareId: string, input: { accept: boolean; audience?: "ADMINS" | "ALL_MEMBERS" }, now = new Date()): Promise<ExternalShareView> {
  assertOrganizationActive(membership);
  await requirePermission(membership, "external_sharing.manage");
  const db = getDb();
  const organizationId = membership.organizationId;

  const share = await db.externalShare.findFirst({
    where: { id: shareId, recipientOrganizationId: organizationId },
    select: { id: true, status: true, expiresAt: true, createdById: true, ownerOrganizationId: true, ownerOrganization: { select: { name: true, status: true } }, folder: { select: { name: true } }, document: { select: { name: true } } },
  });
  if (!share) throw errors.notFound();
  if (share.status !== "PENDING") throw new AppError("INVALID_STATE", "Cette demande a déjà reçu une réponse.", 409);
  if (share.expiresAt <= now) throw new AppError("INVALID_STATE", "Cette demande a expiré.", 409);
  if (input.accept && share.ownerOrganization.status !== "ACTIVE") throw new AppError("INVALID_STATE", "L'organisation qui propose ce partage n'est pas active pour le moment.", 409);

  const recipient = await db.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true } });
  const resourceName = share.folder?.name ?? share.document?.name ?? "";
  const ownerAdmins = await adminsOf(db, share.ownerOrganizationId);
  const audience = input.accept ? (input.audience ?? "ADMINS") : "ADMINS";

  const updated = await db.$transaction(async (tx) => {
    // Une seule réponse gagne : si deux administrateurs répondent ensemble, le second ne change rien.
    const changed = await tx.externalShare.updateMany({
      where: { id: shareId, recipientOrganizationId: organizationId, status: "PENDING", expiresAt: { gt: now } },
      data: { status: input.accept ? "ACCEPTED" : "REJECTED", audience, respondedById: membership.userId, respondedAt: now },
    });
    if (changed.count === 0) throw new AppError("INVALID_STATE", "Cette demande a déjà reçu une réponse.", 409);

    const recipients = new Set([...ownerAdmins, ...(share.createdById ? [share.createdById] : [])]);
    await createNotifications(
      tx,
      [...recipients].map((userId): NewNotification => ({ userId, organizationId: share.ownerOrganizationId, type: input.accept ? "EXTERNAL_SHARE_ACCEPTED" : "EXTERNAL_SHARE_REJECTED", actorId: membership.userId, resourceType: "external_share", data: { organizationName: recipient.name, resourceName } })),
    );
    const action = input.accept ? ("external_share.accepted" as const) : ("external_share.rejected" as const);
    await recordActivities(tx, [
      { action, organizationId: share.ownerOrganizationId, actorUserId: membership.userId, resourceType: "external_share", resourceId: shareId, metadata: { name: resourceName, other: recipient.name } },
      { action, organizationId, actorUserId: membership.userId, resourceType: "external_share", resourceId: shareId, metadata: { name: resourceName, other: share.ownerOrganization.name, ...(input.accept ? { audience } : {}) } },
    ]);
    return tx.externalShare.findUniqueOrThrow({ where: { id: shareId }, select: selectShare });
  });
  return toView(updated, "received", now);
}

// ------------------------------------------------------------------ retirer (côté expéditeur) ou quitter (côté destinataire)

export async function revokeExternalShare(membership: Membership, shareId: string, now = new Date()): Promise<void> {
  assertOrganizationActive(membership);
  await requirePermission(membership, "external_sharing.manage");
  const db = getDb();
  const organizationId = membership.organizationId;

  const share = await db.externalShare.findFirst({
    where: { id: shareId, OR: [{ ownerOrganizationId: organizationId }, { recipientOrganizationId: organizationId }] },
    select: {
      id: true,
      status: true,
      ownerOrganizationId: true,
      recipientOrganizationId: true,
      recipientSlug: true,
      ownerOrganization: { select: { name: true } },
      recipientOrganization: { select: { name: true } },
      folder: { select: { name: true } },
      document: { select: { name: true } },
    },
  });
  if (!share) throw errors.notFound();
  if (share.status !== "PENDING" && share.status !== "ACCEPTED") throw new AppError("INVALID_STATE", "Ce partage n'est plus actif.", 409);

  const byOwner = share.ownerOrganizationId === organizationId;
  const otherId = byOwner ? share.recipientOrganizationId : share.ownerOrganizationId;
  const ownName = byOwner ? share.ownerOrganization.name : (share.recipientOrganization?.name ?? "");
  const resourceName = share.folder?.name ?? share.document?.name ?? "";
  // Ce que l'organisation qui agit lit dans son historique : l'autre organisation. Côté expéditeur, tant que le partage n'est pas accepté, seulement l'identifiant
  // qu'il a saisi (le nom d'une organisation qui n'a encore rien accepté ne lui est pas dit).
  const otherName = byOwner ? (share.status === "ACCEPTED" ? (share.recipientOrganization?.name ?? share.recipientSlug) : share.recipientSlug) : share.ownerOrganization.name;
  const otherAdmins = otherId ? await adminsOf(db, otherId) : [];

  await db.$transaction(async (tx) => {
    const changed = await tx.externalShare.updateMany({ where: { id: shareId, status: { in: ["PENDING", "ACCEPTED"] } }, data: { status: "REVOKED", revokedAt: now, revokedById: membership.userId } });
    if (changed.count === 0) return; // retiré entre-temps par quelqu'un d'autre
    if (otherId) {
      await createNotifications(tx, otherAdmins.map((userId): NewNotification => ({ userId, organizationId: otherId, type: "EXTERNAL_SHARE_REVOKED", actorId: membership.userId, resourceType: "external_share", data: { organizationName: ownName, resourceName } })));
    }
    await recordActivities(tx, [
      { action: "external_share.revoked", organizationId, actorUserId: membership.userId, resourceType: "external_share", resourceId: shareId, metadata: { name: resourceName, other: otherName, by: byOwner ? "expéditeur" : "destinataire" } },
      ...(otherId ? [{ action: "external_share.revoked" as const, organizationId: otherId, actorUserId: membership.userId, resourceType: "external_share", resourceId: shareId, metadata: { name: resourceName, other: ownName, by: byOwner ? "expéditeur" : "destinataire" } }] : []),
    ]);
  });
}

// ------------------------------------------------------------------ lire ce qui est partagé

/**
 * Le droit d'ouvrir un partage reçu, revérifié à CHAQUE requête : le partage appartient bien à l'organisation de la personne, il est accepté et pas
 * expiré, les deux organisations sont actives, et la personne fait partie de l'audience choisie par les administrateurs. Tout échec donne la même
 * réponse (404) : on ne dit pas pourquoi un partage n'est pas disponible.
 */
async function openShare(membership: Membership, shareId: string, now: Date) {
  assertOrganizationActive(membership);
  const db = getDb();
  const share = await db.externalShare.findFirst({
    where: { id: shareId, recipientOrganizationId: membership.organizationId, status: "ACCEPTED", expiresAt: { gt: now }, ownerOrganization: { status: "ACTIVE" } },
    select: {
      id: true,
      audience: true,
      expiresAt: true,
      ownerOrganizationId: true,
      recipientOrganizationId: true,
      folderId: true,
      documentId: true,
      ownerOrganization: { select: { name: true } },
      folder: { select: { name: true } },
      document: { select: { name: true } },
    },
  });
  if (!share) throw unavailable();
  if (share.audience === "ADMINS" && !(await can(membership, "external_sharing.manage"))) throw unavailable();
  return share;
}

export interface ExternalContent {
  share: { id: string; ownerName: string; resource: { type: "folder" | "document"; name: string }; expiresAt: Date };
  /** Le chemin dans le dossier partagé : sa racine d'abord. Vide pour un fichier partagé seul. */
  path: Array<{ id: string; name: string }>;
  folders: Array<{ id: string; name: string }>;
  documents: Array<{ id: string; name: string; contentType: string; sizeBytes: number; createdAt: Date }>;
}

export async function browseExternalShare(membership: Membership, shareId: string, folderId: string | undefined, now = new Date()): Promise<ExternalContent> {
  const share = await openShare(membership, shareId, now);
  const db = getDb();
  const owner = share.ownerOrganizationId;
  const head = { id: share.id, ownerName: share.ownerOrganization.name, expiresAt: share.expiresAt };

  if (share.documentId) {
    if (folderId) throw unavailable(); // un fichier partagé seul n'a pas de dossier à parcourir
    const document = await db.document.findFirst({ where: { id: share.documentId, organizationId: owner, status: "AVAILABLE" }, select: { id: true, name: true, contentType: true, sizeBytes: true, createdAt: true } });
    await db.externalShare.update({ where: { id: share.id }, data: { lastAccessAt: now } });
    return { share: { ...head, resource: { type: "document", name: share.document?.name ?? "" } }, path: [], folders: [], documents: document ? [{ ...document, sizeBytes: Number(document.sizeBytes) }] : [] };
  }

  const tree = await loadTree(db, owner);
  const inScope = new Set(subtreeIds(tree, share.folderId ? [share.folderId] : []));
  const current = folderId ?? share.folderId!;
  if (!inScope.has(current)) throw unavailable(); // un dossier hors du partage répond comme un dossier inexistant
  const chain: Array<{ id: string; name: string }> = [];
  for (let cursor: string | null = current; cursor && chain.length < 20; cursor = tree.get(cursor)?.parentId ?? null) {
    const node = tree.get(cursor);
    if (!node) break;
    chain.unshift({ id: node.id, name: node.name });
    if (cursor === share.folderId) break;
  }
  const folders = [...tree.values()].filter((node) => node.parentId === current).sort((a, b) => a.name.localeCompare(b.name, "fr")).map((node) => ({ id: node.id, name: node.name }));
  const documents = await db.document.findMany({
    where: { organizationId: owner, folderId: current, status: "AVAILABLE" },
    orderBy: [{ sortName: "asc" }, { id: "asc" }],
    take: 500,
    select: { id: true, name: true, contentType: true, sizeBytes: true, createdAt: true },
  });
  await db.externalShare.update({ where: { id: share.id }, data: { lastAccessAt: now } });
  return { share: { ...head, resource: { type: "folder", name: share.folder?.name ?? "" } }, path: chain, folders, documents: documents.map((document) => ({ ...document, sizeBytes: Number(document.sizeBytes) })) };
}

/** L'adresse de téléchargement d'un fichier partagé : après contrôle, signée pour quelques secondes, et écrite dans l'historique des DEUX organisations. */
export async function downloadExternalDocument(membership: Membership, shareId: string, documentId: string, now = new Date()): Promise<{ url: string; expiresAt: Date; filename: string; contentType: string; sizeBytes: number }> {
  await requirePermission(membership, "documents.download");
  const share = await openShare(membership, shareId, now);
  const db = getDb();
  const owner = share.ownerOrganizationId;

  let inScope: boolean;
  const row = await db.document.findFirst({ where: { id: documentId, organizationId: owner, status: "AVAILABLE" }, select: selectDocument });
  if (!row) throw unavailable();
  if (share.documentId) inScope = row.id === share.documentId;
  else inScope = row.folderId !== null && subtreeIds(await loadTree(db, owner), [share.folderId!]).includes(row.folderId);
  if (!inScope) throw unavailable(); // un fichier hors du partage répond comme un fichier inexistant

  const signed = await getObjectStorage().presignDownload({ key: keyOf(row), filename: row.name, expiresInSeconds: getEnv().DOWNLOAD_URL_TTL_SECONDS });
  const recipient = await db.organization.findUniqueOrThrow({ where: { id: membership.organizationId }, select: { name: true } });
  await db.$transaction(async (tx) => {
    await tx.externalShare.update({ where: { id: share.id }, data: { lastAccessAt: now } });
    await recordActivities(tx, [
      { action: "external_share.downloaded", organizationId: owner, actorUserId: membership.userId, resourceType: "document", resourceId: row.id, metadata: { name: row.name, other: recipient.name } },
      { action: "external_share.downloaded", organizationId: membership.organizationId, actorUserId: membership.userId, resourceType: "document", resourceId: row.id, metadata: { name: row.name, other: share.ownerOrganization.name } },
    ]);
  });
  return { url: signed.url, expiresAt: signed.expiresAt, filename: row.name, contentType: row.contentType, sizeBytes: Number(row.sizeBytes) };
}
