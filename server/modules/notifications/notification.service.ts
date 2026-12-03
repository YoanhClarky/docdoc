import { getDb, type Db, type Tx } from "@/server/db/client";
import type { NotificationType, Prisma } from "@/server/generated/prisma/client";
import { errors } from "@/server/lib/errors";

/**
 * Les notifications dans l'application (pas d'e-mail). Une ligne par personne notifiée ; elle porte les mots à afficher (nom de la
 * personne, du document) copiés au moment de l'événement, pour rester lisible si le document est renommé ou supprimé ensuite.
 * Une notification ne contient jamais de clé S3 ni de contenu de document.
 *
 * Elles appartiennent à la personne, pas à l'organisation : une personne ne lit, ne marque et ne compte que les siennes, et ne voit
 * que celles des organisations dont elle est encore membre.
 */
export interface NotificationData {
  documentName?: string;
  folderName?: string;
  /** Partage entre organisations : l'AUTRE organisation (celle qui écrit, ou celle qui répond) et ce qui est partagé. */
  organizationName?: string;
  resourceName?: string;
  actorName?: string;
  message?: string;
}

export function renderNotificationText(type: NotificationType, data: NotificationData): string {
  const actor = data.actorName ?? "Quelqu'un";
  const document = data.documentName ?? "un document";
  const folder = data.folderName ?? "un dossier";
  if (type === "DOCUMENT_SHARED") return `${actor} a partagé « ${document} » avec vous.`;
  const organization = data.organizationName ?? "Une organisation";
  const resource = data.resourceName ?? "un élément";
  if (type === "EXTERNAL_SHARE_REQUESTED") return `L'organisation « ${organization} » vous propose de partager « ${resource} ». Les administrateurs peuvent accepter ou refuser.`;
  if (type === "EXTERNAL_SHARE_ACCEPTED") return `« ${organization} » a accepté le partage de « ${resource} ».`;
  if (type === "EXTERNAL_SHARE_REJECTED") return `« ${organization} » a refusé le partage de « ${resource} ».`;
  if (type === "EXTERNAL_SHARE_REVOKED") return `« ${organization} » a mis fin au partage de « ${resource} ».`;
  if (type === "FOLDER_SHARED") return `${actor} a partagé le dossier « ${folder} » avec vous.`;
  if (type === "FOLDER_SHARE_REVOKED") return `${actor} ne partage plus le dossier « ${folder} » avec vous.`;
  return `${actor} ne partage plus « ${document} » avec vous.`;
}

export interface NewNotification {
  userId: string;
  organizationId: string | null;
  type: NotificationType;
  actorId: string | null;
  resourceType?: string;
  resourceId?: string;
  data: NotificationData;
}

/** Crée les notifications dans la transaction de l'événement qui les cause : pas de partage sans notification, ni l'inverse. */
export async function createNotifications(db: Db | Tx, entries: NewNotification[]): Promise<void> {
  if (entries.length === 0) return;
  await db.notification.createMany({
    data: entries.map((entry) => ({
      userId: entry.userId,
      organizationId: entry.organizationId,
      type: entry.type,
      actorId: entry.actorId,
      resourceType: entry.resourceType ?? null,
      resourceId: entry.resourceId ?? null,
      data: { ...entry.data, ...(entry.data.message ? { message: entry.data.message.slice(0, 300) } : {}) } as Prisma.InputJsonObject,
    })),
  });
}

export interface NotificationView {
  id: string;
  type: NotificationType;
  /** La phrase toute faite, en français. */
  text: string;
  /** Le mot de la personne qui a partagé, s'il y en a un. */
  message: string | null;
  read: boolean;
  createdAt: Date;
  organizationId: string | null;
  resource: { type: string; id: string } | null;
}

export interface ListedNotifications {
  notifications: NotificationView[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  /** Combien ne sont pas lues, toutes pages confondues (pour la pastille de la cloche). */
  unreadCount: number;
}

/** Les organisations dont la personne est membre : ses notifications d'ailleurs ne lui sont plus montrées. */
async function visibleScope(db: Db, userId: string): Promise<Prisma.NotificationWhereInput> {
  const memberships = await db.organizationMember.findMany({ where: { userId }, select: { organizationId: true } });
  return { userId, OR: [{ organizationId: null }, { organizationId: { in: memberships.map((member) => member.organizationId) } }] };
}

export async function listNotifications(userId: string, query: { unread?: boolean; page: number; pageSize: number }): Promise<ListedNotifications> {
  const db = getDb();
  const scope = await visibleScope(db, userId);
  const where: Prisma.NotificationWhereInput = query.unread ? { AND: [scope, { readAt: null }] } : scope;

  const total = await db.notification.count({ where });
  const unreadCount = await db.notification.count({ where: { AND: [scope, { readAt: null }] } });
  const rows = await db.notification.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (query.page - 1) * query.pageSize, take: query.pageSize });

  return {
    notifications: rows.map((row) => {
      const data = (row.data ?? {}) as NotificationData;
      return {
        id: row.id,
        type: row.type,
        text: renderNotificationText(row.type, data),
        message: data.message ?? null,
        read: row.readAt !== null,
        createdAt: row.createdAt,
        organizationId: row.organizationId,
        resource: row.resourceType && row.resourceId ? { type: row.resourceType, id: row.resourceId } : null,
      };
    }),
    page: query.page,
    pageSize: query.pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
    unreadCount,
  };
}

/** Marque UNE notification comme lue. Celle d'un autre utilisateur répond comme une notification inexistante. Sans effet si elle l'est déjà. */
export async function markNotificationRead(userId: string, notificationId: string, now = new Date()): Promise<void> {
  const db = getDb();
  const existing = await db.notification.findFirst({ where: { id: notificationId, userId }, select: { id: true } });
  if (!existing) throw errors.notFound();
  await db.notification.updateMany({ where: { id: notificationId, userId, readAt: null }, data: { readAt: now } });
}

/** Marque toutes les notifications de la personne comme lues. Renvoie combien l'étaient pas encore. */
export async function markAllNotificationsRead(userId: string, now = new Date()): Promise<number> {
  const result = await getDb().notification.updateMany({ where: { userId, readAt: null }, data: { readAt: now } });
  return result.count;
}
