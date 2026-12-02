import type { PermissionKey, RoleKey } from "@/server/config/permissions";
import { getDb, type Db, type Tx } from "@/server/db/client";
import { AppError, errors } from "@/server/lib/errors";
import type { AuthContext } from "@/server/modules/auth/session.service";

/**
 * LE point d'entrée de l'isolation multi-tenant.
 *
 * Toute opération sur une organisation commence par `requireMembership` : l'identifiant d'organisation
 * qui arrive du client (dans l'adresse) ne sert qu'à CHOISIR parmi les organisations dont l'utilisateur
 * est membre. Si l'utilisateur n'en est pas membre, la réponse est un 404 « organisation introuvable »,
 * strictement identique à celle d'une organisation qui n'existe pas : on ne confirme jamais l'existence
 * d'une organisation à quelqu'un qui n'y a pas accès.
 *
 * Les services qui suivent reçoivent le résultat (un `Membership`), jamais un identifiant brut, et
 * filtrent chaque requête sur `membership.organizationId`.
 */
export interface Membership {
  memberId: string;
  organizationId: string;
  userId: string;
  roleId: string;
  roleKey: RoleKey;
  organization: { id: string; name: string; slug: string; status: "ACTIVE" | "SUSPENDED" };
}

export async function requireMembership(auth: AuthContext, organizationId: string, db: Db | Tx = getDb()): Promise<Membership> {
  const member = await db.organizationMember.findUnique({
    where: { organizationId_userId: { organizationId, userId: auth.user.id } },
    select: {
      id: true,
      role: { select: { id: true, key: true } },
      organization: { select: { id: true, name: true, slug: true, status: true } },
    },
  });
  if (!member) throw errors.organizationNotFound();
  return {
    memberId: member.id,
    organizationId: member.organization.id,
    userId: auth.user.id,
    roleId: member.role.id,
    roleKey: member.role.key as RoleKey,
    organization: member.organization,
  };
}

// Les permissions d'un rôle viennent de la base (RolePermission). Les rôles système ne changent qu'à un déploiement :
// on garde la réponse une minute pour ne pas relire la table à chaque requête.
const CACHE_MS = 60_000;
const permissionCache = new Map<string, { at: number; permissions: Set<string> }>();

export async function permissionsOfRole(roleId: string, db: Db | Tx = getDb()): Promise<Set<string>> {
  const cached = permissionCache.get(roleId);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.permissions;
  const rows = await db.rolePermission.findMany({ where: { roleId }, select: { permission: { select: { key: true } } } });
  const permissions = new Set(rows.map((row) => row.permission.key));
  permissionCache.set(roleId, { at: Date.now(), permissions });
  return permissions;
}

export function clearPermissionCache(): void {
  permissionCache.clear();
}

export async function can(membership: Membership, permission: PermissionKey): Promise<boolean> {
  return (await permissionsOfRole(membership.roleId)).has(permission);
}

/** Refuse (403) si le rôle de l'utilisateur n'a pas cette permission. Politique par défaut : refuser. */
export async function requirePermission(membership: Membership, permission: PermissionKey): Promise<void> {
  if (!(await can(membership, permission))) throw errors.forbidden();
}

/** Les modifications sont interdites dans une organisation suspendue (la lecture reste possible, pour afficher pourquoi). */
export function assertOrganizationActive(membership: Membership): void {
  if (membership.organization.status !== "ACTIVE") {
    throw new AppError("ORGANIZATION_SUSPENDED", "Cette organisation est suspendue. Contactez le support.", 403);
  }
}
