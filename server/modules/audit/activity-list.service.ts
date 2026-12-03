import { z } from "zod";

import { getDb } from "@/server/db/client";
import type { Prisma } from "@/server/generated/prisma/client";
import { requirePermission, type Membership } from "@/server/modules/permissions/authorization.service";

import type { ActivityAction } from "./activity.service";

/**
 * L'historique des opérations d'une organisation, consultable par ceux qui ont `activity.read` (propriétaire et administrateurs) : qui a envoyé,
 * téléchargé, renommé, déplacé, copié, partagé ou supprimé quoi, et quand. Toutes les lignes sont celles de CETTE organisation ; les événements de
 * sécurité d'un compte (connexion, mot de passe) n'y sont pas : ils appartiennent à la personne, pas à l'organisation.
 *
 * Les noms des fichiers y figurent (c'est l'objet d'un historique), jamais une clé S3, une adresse signée ou un contenu.
 */
export const ACTIVITY_CATEGORIES: Record<string, readonly ActivityAction[]> = {
  files: ["document.uploaded", "document.upload_failed", "document.downloaded", "document.zip_downloaded", "document.renamed", "document.moved", "document.copied", "document.deleted", "document.archived", "document.restored", "document.purged"],
  folders: ["folder.created", "folder.renamed", "folder.moved", "folder.copied", "folder.deleted"],
  sharing: ["document.shared", "document.share_revoked", "folder.shared", "folder.share_revoked", "external_share.created", "external_share.accepted", "external_share.rejected", "external_share.revoked", "external_share.downloaded"],
  team: ["member.role_changed", "member.removed", "invitation.sent", "invitation.resent", "invitation.revoked", "invitation.accepted", "organization.created", "organization.updated"],
};

export const listActivityQuerySchema = z
  .strictObject({
    category: z.enum(["all", "files", "folders", "sharing", "team"], { error: "category : all, files, folders, sharing ou team" }).default("all"),
    actorId: z.uuid("Identifiant d'utilisateur invalide").optional(),
    from: z.iso.datetime({ offset: true, error: "from doit être une date ISO 8601" }).optional(),
    to: z.iso.datetime({ offset: true, error: "to doit être une date ISO 8601" }).optional(),
    page: z.coerce.number("page doit être un nombre").int().min(1, "page : 1 au minimum").max(100_000, "page trop grande").default(1),
    pageSize: z.coerce.number("pageSize doit être un nombre").int().min(1, "pageSize : 1 au minimum").max(100, "pageSize : 100 au maximum").default(25),
  })
  .refine((query) => !query.from || !query.to || new Date(query.from) <= new Date(query.to), { message: "from doit précéder to", path: ["from"] });

export type ListActivityQuery = z.infer<typeof listActivityQuerySchema>;

export interface ActivityItem {
  id: string;
  action: string;
  actor: { id: string; name: string } | null;
  resourceType: string | null;
  resourceId: string | null;
  metadata: unknown;
  createdAt: Date;
}

export async function listActivity(membership: Membership, query: ListActivityQuery): Promise<{ items: ActivityItem[]; page: number; pageSize: number; total: number; totalPages: number }> {
  await requirePermission(membership, "activity.read");
  const db = getDb();
  const categories = query.category === "all" ? Object.values(ACTIVITY_CATEGORIES).flat() : ACTIVITY_CATEGORIES[query.category]!;
  const where: Prisma.ActivityLogWhereInput = {
    organizationId: membership.organizationId,
    action: { in: [...categories] },
    ...(query.actorId ? { actorUserId: query.actorId } : {}),
    ...(query.from || query.to ? { createdAt: { ...(query.from ? { gte: new Date(query.from) } : {}), ...(query.to ? { lte: new Date(query.to) } : {}) } } : {}),
  };
  const total = await db.activityLog.count({ where });
  const rows = await db.activityLog.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (query.page - 1) * query.pageSize,
    take: query.pageSize,
    select: { id: true, action: true, resourceType: true, resourceId: true, metadata: true, createdAt: true, actor: { select: { id: true, name: true } } },
  });
  return {
    items: rows.map((row) => ({ id: row.id, action: row.action, actor: row.actor, resourceType: row.resourceType, resourceId: row.resourceId, metadata: row.metadata, createdAt: row.createdAt })),
    page: query.page,
    pageSize: query.pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
  };
}
