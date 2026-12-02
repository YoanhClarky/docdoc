import { getDb } from "@/server/db/client";
import type { Prisma } from "@/server/generated/prisma/client";
import { randomToken } from "@/server/lib/crypto";
import { AppError, errors } from "@/server/lib/errors";
import { slugify } from "@/server/lib/text";
import { recordActivity } from "@/server/modules/audit/activity.service";
import type { AuthContext } from "@/server/modules/auth/session.service";
import { assertOrganizationActive, requireMembership, requirePermission, type Membership } from "@/server/modules/permissions/authorization.service";
import { assignDefaultPlan } from "@/server/modules/plans/subscription.service";

/**
 * Organisations (tenants). Créer une organisation fait de son créateur le OWNER, lui donne
 * automatiquement l'abonnement Starter et ouvre son compteur de stockage, le tout dans UNE transaction :
 * on n'obtient jamais une organisation sans propriétaire ou sans abonnement.
 */
/** Plafond d'organisations dont on peut être propriétaire : sans lui, créer des comptes gratuits en série donnerait 500 Mo chacun. */
export const MAX_OWNED_ORGANIZATIONS = 5;

export interface OrganizationView {
  id: string;
  name: string;
  slug: string;
  contactEmail: string;
  status: "ACTIVE" | "SUSPENDED";
  settings: Prisma.JsonValue;
  createdAt: Date;
  /** Le rôle de l'utilisateur qui regarde. */
  role: string;
}

const selectOrganization = { id: true, name: true, slug: true, contactEmail: true, status: true, settings: true, createdAt: true } as const;

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "P2002";
}

export async function createOrganization(
  auth: AuthContext,
  input: { name: string; contactEmail?: string },
  client: { ip: string | null },
): Promise<OrganizationView> {
  void client;
  const db = getDb();
  const baseSlug = slugify(input.name) || "organisation";

  for (let attempt = 0; attempt < 6; attempt++) {
    const slug = attempt === 0 ? baseSlug : `${baseSlug.slice(0, 55)}-${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, "x")}`;
    try {
      return await db.$transaction(async (tx) => {
        // Le plafond est vérifié sous verrou : deux créations simultanées ne peuvent pas le dépasser toutes les deux.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`org-create:${auth.user.id}`}))`; // renvoie « void » : $executeRaw, pas $queryRaw
        const owned = await tx.organizationMember.count({ where: { userId: auth.user.id, role: { key: "OWNER" } } });
        if (owned >= MAX_OWNED_ORGANIZATIONS) {
          throw new AppError("ORGANIZATION_LIMIT_REACHED", `Vous ne pouvez pas être propriétaire de plus de ${MAX_OWNED_ORGANIZATIONS} organisations.`, 403);
        }

        const ownerRole = await tx.role.findUniqueOrThrow({ where: { key: "OWNER" } });
        const organization = await tx.organization.create({
          data: { name: input.name, slug, contactEmail: input.contactEmail ?? auth.user.email, createdById: auth.user.id },
          select: selectOrganization,
        });
        await tx.organizationMember.create({ data: { organizationId: organization.id, userId: auth.user.id, roleId: ownerRole.id } });
        await assignDefaultPlan(tx, organization.id);
        await tx.session.update({ where: { id: auth.session.id }, data: { activeOrganizationId: organization.id } });
        await recordActivity(tx, { action: "organization.created", organizationId: organization.id, actorUserId: auth.user.id, resourceType: "organization", resourceId: organization.id });
        return { ...organization, role: "OWNER" };
      });
    } catch (error) {
      if (isUniqueViolation(error)) continue; // adresse (slug) déjà prise : on réessaie avec un suffixe
      throw error;
    }
  }
  throw new AppError("INTERNAL_SERVER_ERROR", "Impossible de créer l'organisation pour le moment. Réessayez.", 500);
}

export async function listOrganizations(auth: AuthContext): Promise<OrganizationView[]> {
  const memberships = await getDb().organizationMember.findMany({
    where: { userId: auth.user.id },
    orderBy: { createdAt: "asc" },
    select: { role: { select: { key: true } }, organization: { select: selectOrganization } },
  });
  return memberships.map((member) => ({ ...member.organization, role: member.role.key }));
}

/** Le détail d'une organisation dont l'utilisateur est membre (`membership` vient de requireMembership). */
export async function getOrganization(membership: Membership): Promise<OrganizationView> {
  await requirePermission(membership, "organization.read");
  const organization = await getDb().organization.findFirst({ where: { id: membership.organizationId }, select: selectOrganization });
  if (!organization) throw errors.organizationNotFound();
  return { ...organization, role: membership.roleKey };
}

export async function updateOrganization(
  membership: Membership,
  input: { name?: string; contactEmail?: string; settings?: Record<string, string | number | boolean> },
): Promise<OrganizationView> {
  await requirePermission(membership, "organization.update");
  assertOrganizationActive(membership);

  const db = getDb();
  const organization = await db.$transaction(async (tx) => {
    // Le slug ne change jamais : il apparaît dans des adresses que d'autres ont pu enregistrer.
    const updated = await tx.organization.update({
      where: { id: membership.organizationId },
      data: { ...(input.name !== undefined && { name: input.name }), ...(input.contactEmail !== undefined && { contactEmail: input.contactEmail }), ...(input.settings !== undefined && { settings: input.settings }) },
      select: selectOrganization,
    });
    await recordActivity(tx, {
      action: "organization.updated",
      organizationId: membership.organizationId,
      actorUserId: membership.userId,
      resourceType: "organization",
      resourceId: membership.organizationId,
      metadata: { fields: Object.keys(input).join(",") },
    });
    return updated;
  });
  return { ...organization, role: membership.roleKey };
}

/** Change l'organisation active de la session, après avoir vérifié que l'utilisateur en est membre. */
export async function switchOrganization(auth: AuthContext, organizationId: string): Promise<OrganizationView> {
  const db = getDb();
  const membership = await requireMembership(auth, organizationId, db);
  assertOrganizationActive(membership);
  const organization = await db.organization.findFirstOrThrow({ where: { id: membership.organizationId }, select: selectOrganization });
  await db.session.update({ where: { id: auth.session.id }, data: { activeOrganizationId: membership.organizationId } });
  await recordActivity(db, { action: "organization.switched", organizationId: membership.organizationId, actorUserId: auth.user.id });
  return { ...organization, role: membership.roleKey };
}
