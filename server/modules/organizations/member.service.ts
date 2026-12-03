import { getDb } from "@/server/db/client";
import { AppError, errors } from "@/server/lib/errors";
import { recordActivity } from "@/server/modules/audit/activity.service";
import { assertOrganizationActive, can, requirePermission, type Membership } from "@/server/modules/permissions/authorization.service";

/**
 * Les membres d'une organisation. Chaque requête filtre sur l'organisation du `membership` : un
 * identifiant de membre qui appartient à une AUTRE organisation est traité comme inexistant (404),
 * jamais comme « interdit », pour ne rien confirmer.
 */
export interface MemberView {
  id: string;
  userId: string;
  name: string;
  /** Visible seulement pour ceux qui peuvent inviter (OWNER, ADMIN). */
  email: string | null;
  role: string;
  joinedAt: Date;
}

const memberNotFound = () => new AppError("MEMBER_NOT_FOUND", "Membre introuvable.", 404);

export async function listMembers(membership: Membership): Promise<MemberView[]> {
  await requirePermission(membership, "members.read");
  const showEmail = await can(membership, "members.invite");
  const rows = await getDb().organizationMember.findMany({
    where: { organizationId: membership.organizationId },
    orderBy: { createdAt: "asc" },
    select: { id: true, createdAt: true, user: { select: { id: true, name: true, email: true } }, role: { select: { key: true } } },
  });
  return rows.map((row) => ({ id: row.id, userId: row.user.id, name: row.user.name, email: showEmail ? row.user.email : null, role: row.role.key, joinedAt: row.createdAt }));
}

/**
 * Change le rôle d'un membre (ADMIN ou MEMBER). Réservé aux propriétaires. Le rôle du propriétaire
 * ne change jamais par l'API : il n'y a qu'un propriétaire, et la propriété ne se transfère pas encore.
 */
export async function updateMemberRole(membership: Membership, memberId: string, roleKey: "ADMIN" | "MEMBER"): Promise<MemberView> {
  await requirePermission(membership, "members.update_role");
  assertOrganizationActive(membership);

  const db = getDb();
  const target = await db.organizationMember.findFirst({
    where: { id: memberId, organizationId: membership.organizationId }, // jamais par identifiant seul
    select: { id: true, userId: true, createdAt: true, role: { select: { key: true } }, user: { select: { id: true, name: true, email: true } } },
  });
  if (!target) throw memberNotFound();
  if (target.role.key === "OWNER") throw new AppError("LAST_OWNER", "Le rôle du propriétaire de l'organisation ne peut pas être modifié.", 409);
  if (target.role.key === roleKey) return { id: target.id, userId: target.user.id, name: target.user.name, email: target.user.email, role: roleKey, joinedAt: target.createdAt };

  const role = await db.role.findUniqueOrThrow({ where: { key: roleKey } });
  await db.$transaction(async (tx) => {
    const changed = await tx.organizationMember.updateMany({ where: { id: target.id, organizationId: membership.organizationId }, data: { roleId: role.id } });
    if (changed.count !== 1) throw memberNotFound();
    await recordActivity(tx, {
      action: "member.role_changed",
      organizationId: membership.organizationId,
      actorUserId: membership.userId,
      resourceType: "member",
      resourceId: target.id,
      metadata: { from: target.role.key, to: roleKey },
    });
  });
  return { id: target.id, userId: target.user.id, name: target.user.name, email: target.user.email, role: roleKey, joinedAt: target.createdAt };
}

/** Retire un membre. Le propriétaire ne peut pas être retiré, un administrateur ne retire que des membres, et personne ne se retire lui-même ici. */
export async function removeMember(membership: Membership, memberId: string): Promise<void> {
  await requirePermission(membership, "members.remove");
  assertOrganizationActive(membership);

  const db = getDb();
  const target = await db.organizationMember.findFirst({
    where: { id: memberId, organizationId: membership.organizationId },
    select: { id: true, userId: true, role: { select: { key: true } } },
  });
  if (!target) throw memberNotFound();

  if (target.userId === membership.userId) throw new AppError("FORBIDDEN", "Vous ne pouvez pas vous retirer vous-même de l'organisation.", 403);
  if (target.role.key === "OWNER") throw new AppError("LAST_OWNER", "Le propriétaire ne peut pas être retiré de l'organisation.", 409);
  if (target.role.key === "ADMIN" && membership.roleKey !== "OWNER") throw errors.forbidden();

  await db.$transaction(async (tx) => {
    const removed = await tx.organizationMember.deleteMany({ where: { id: target.id, organizationId: membership.organizationId } });
    if (removed.count !== 1) throw memberNotFound();
    // Les documents qu'on avait partagés avec elle ne lui sont plus accessibles : on retire ces partages (les documents, eux, restent).
    await tx.documentShare.deleteMany({ where: { organizationId: membership.organizationId, recipientId: target.userId } });
    await tx.folderShare.deleteMany({ where: { organizationId: membership.organizationId, recipientId: target.userId } });
    // La personne retirée ne garde pas cette organisation comme organisation active.
    await tx.session.updateMany({ where: { userId: target.userId, activeOrganizationId: membership.organizationId }, data: { activeOrganizationId: null } });
    await recordActivity(tx, {
      action: "member.removed",
      organizationId: membership.organizationId,
      actorUserId: membership.userId,
      resourceType: "member",
      resourceId: target.id,
      metadata: { role: target.role.key },
    });
  });
}
