import type { Db, Tx } from "@/server/db/client";
import type { Prisma } from "@/server/generated/prisma/client";

/**
 * L'historique d'activité (§11). Une ligne par fait notable : qui, quoi, sur quelle ressource, dans
 * quelle organisation, quand. L'adresse IP n'est conservée que pour les événements de sécurité
 * (connexion, mot de passe, sessions, double authentification) : c'est la seule collecte justifiée.
 *
 * Jamais de mot de passe, de code, de jeton, de clé ni de contenu de document : `safeMetadata` retire
 * ce qui y ressemble, en filet de sécurité.
 */
export type ActivityAction =
  | "user.registered"
  | "user.email_verified"
  | "auth.login"
  | "auth.login_failed"
  | "auth.login_locked"
  | "auth.logout"
  | "auth.password_reset_requested"
  | "auth.password_reset"
  | "auth.password_changed"
  | "auth.session_revoked"
  | "auth.sessions_revoked_all"
  | "auth.two_factor_enabled"
  | "auth.two_factor_disabled"
  | "organization.created"
  | "organization.updated"
  | "organization.switched"
  | "member.role_changed"
  | "member.removed"
  | "invitation.sent"
  | "invitation.resent"
  | "invitation.revoked"
  | "invitation.accepted"
  | "document.uploaded"
  | "document.upload_failed"
  | "document.downloaded"
  | "document.renamed"
  | "document.moved"
  | "document.copied"
  | "document.zip_downloaded"
  | "document.deleted"
  | "document.archived"
  | "document.restored"
  | "document.purged"
  | "document.shared"
  | "document.share_revoked"
  | "folder.created"
  | "folder.renamed"
  | "folder.moved"
  | "folder.copied"
  | "folder.shared"
  | "folder.share_revoked"
  | "external_share.created"
  | "external_share.accepted"
  | "external_share.rejected"
  | "external_share.revoked"
  | "external_share.downloaded"
  | "folder.deleted";

/** Les événements dont on garde l'adresse IP. */
const SECURITY_ACTIONS: ReadonlySet<ActivityAction> = new Set([
  "auth.login",
  "auth.login_failed",
  "auth.login_locked",
  "auth.logout",
  "auth.password_reset_requested",
  "auth.password_reset",
  "auth.password_changed",
  "auth.session_revoked",
  "auth.sessions_revoked_all",
  "auth.two_factor_enabled",
  "auth.two_factor_disabled",
]);

const FORBIDDEN_KEYS = /pass|token|secret|code|key|authorization|cookie|hash/i;

type MetadataValue = string | number | boolean | null;

export function safeMetadata(metadata: Record<string, MetadataValue> = {}): Prisma.InputJsonObject {
  const safe: Record<string, MetadataValue> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (FORBIDDEN_KEYS.test(key)) continue;
    safe[key] = typeof value === "string" ? value.slice(0, 200) : value;
  }
  return safe;
}

export interface ActivityEntry {
  action: ActivityAction;
  organizationId?: string | null;
  actorUserId?: string | null;
  resourceType?: string;
  resourceId?: string;
  ip?: string | null;
  metadata?: Record<string, MetadataValue>;
}

/** Plusieurs lignes d'historique en une seule instruction (opérations groupées : des centaines de fichiers à la fois). */
export async function recordActivities(db: Db | Tx, entries: ActivityEntry[]): Promise<void> {
  if (entries.length === 0) return;
  await db.activityLog.createMany({
    data: entries.map((entry) => ({
      action: entry.action,
      organizationId: entry.organizationId ?? null,
      actorUserId: entry.actorUserId ?? null,
      resourceType: entry.resourceType ?? null,
      resourceId: entry.resourceId ?? null,
      ipAddress: SECURITY_ACTIONS.has(entry.action) ? (entry.ip ?? null) : null,
      metadata: safeMetadata(entry.metadata),
    })),
  });
}

export async function recordActivity(db: Db | Tx, entry: ActivityEntry): Promise<void> {
  await db.activityLog.create({
    data: {
      action: entry.action,
      organizationId: entry.organizationId ?? null,
      actorUserId: entry.actorUserId ?? null,
      resourceType: entry.resourceType ?? null,
      resourceId: entry.resourceId ?? null,
      ipAddress: SECURITY_ACTIONS.has(entry.action) ? (entry.ip ?? null) : null,
      metadata: safeMetadata(entry.metadata),
    },
  });
}
