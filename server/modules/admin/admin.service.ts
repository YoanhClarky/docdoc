import { isFeature, type ArchiveTierCode, type Feature, type SeatPackCode, PLAN_CONFIG_VERSION, PLANS } from "@/server/config/plans";
import { getDb, type Db, type Tx } from "@/server/db/client";
import { Prisma, type PlanCode } from "@/server/generated/prisma/client";
import { AppError, errors } from "@/server/lib/errors";
import { escapeLike } from "@/server/lib/text";
import { safeMetadata } from "@/server/modules/audit/activity.service";
import type { AuthContext } from "@/server/modules/auth/session.service";
import { getEntitlements } from "@/server/modules/plans/entitlements.service";
import { cancelSeatPack, grantSeatPack, setArchiveSubscription, snapshotOf } from "@/server/modules/plans/subscription.service";

/**
 * L'administration de la plateforme (SUPER_ADMIN) : les abonnements des organisations, leurs lots d'utilisateurs et leur archive, le statut
 * des organisations, la liste des comptes et le journal d'audit.
 *
 * Règles de sécurité :
 *  - chaque route commence par `requireSuperAdmin` : rôle de plateforme lu en base à chaque requête, et double authentification active ;
 *  - AUCUNE de ces fonctions ne lit le contenu des documents, ni même leur nom : seulement des compteurs (le cahier des charges interdit au
 *    SUPER_ADMIN de consulter le contenu privé sans procédure d'accès explicitement autorisée) ;
 *  - chaque modification est écrite dans AdminAuditLog (que la base refuse de modifier ou de supprimer), dans la même transaction que la
 *    modification : pas de changement sans trace, ni de trace sans changement ;
 *  - aucun paiement n'existe dans DocDoc : ces fonctions enregistrent ce que le SUPER_ADMIN a constaté hors plateforme.
 */
export function requireSuperAdmin(auth: AuthContext): void {
  if (auth.user.platformRole !== "SUPER_ADMIN") throw errors.forbidden();
  if (!auth.user.twoFactorEnabled) throw new AppError("TWO_FACTOR_MANDATORY", "La double authentification est obligatoire pour ce compte.", 403);
}

export type AdminAction =
  | "organization.status_changed"
  | "subscription.assigned"
  | "subscription.updated"
  | "seat_pack.granted"
  | "seat_pack.cancelled"
  | "archive.set";

async function audit(tx: Db | Tx, admin: AuthContext, ip: string | null, action: AdminAction, organizationId: string, metadata: Record<string, string | number | boolean | null>): Promise<void> {
  await tx.adminAuditLog.create({
    data: { adminUserId: admin.user.id, action, targetType: "organization", targetId: organizationId, ipAddress: ip, metadata: safeMetadata(metadata) },
  });
}

const toNumber = (value: bigint | null | undefined) => (value === null || value === undefined ? null : Number(value));
const realStatus = (status: string, endsAt: Date | null, now: Date) => (status === "ACTIVE" && endsAt && endsAt <= now ? "EXPIRED" : status);

async function requireOrganization(db: Db | Tx, organizationId: string): Promise<{ id: string; name: string; status: "ACTIVE" | "SUSPENDED" }> {
  const organization = await db.organization.findUnique({ where: { id: organizationId }, select: { id: true, name: true, status: true } });
  if (!organization) throw errors.organizationNotFound();
  return organization;
}

// ------------------------------------------------------------------ tableau de bord

export interface AdminDashboard {
  organizations: { total: number; active: number; suspended: number };
  users: { total: number; verified: number; superAdmins: number };
  documents: { available: number; archived: number };
  storage: { usedBytes: number; archiveUsedBytes: number };
  plans: Array<{ code: string; name: string; organizations: number }>;
  /** Abonnements actifs qui se terminent dans les 30 jours : ceux à renouveler. */
  expiringSoon: number;
  archives: number;
}

export async function getDashboard(now = new Date()): Promise<AdminDashboard> {
  const db = getDb();
  const soon = new Date(now.getTime() + 30 * 86_400_000);
  const [orgTotal, orgSuspended, userTotal, userVerified, superAdmins, available, archived, usage, plans, expiringSoon, archives] = await Promise.all([
    db.organization.count(),
    db.organization.count({ where: { status: "SUSPENDED" } }),
    db.user.count(),
    db.user.count({ where: { emailVerifiedAt: { not: null } } }),
    db.user.count({ where: { platformRole: "SUPER_ADMIN" } }),
    db.document.count({ where: { status: "AVAILABLE", archivedAt: null } }),
    db.document.count({ where: { status: "AVAILABLE", archivedAt: { not: null } } }),
    db.storageUsage.aggregate({ _sum: { usedBytes: true, archiveUsedBytes: true } }),
    db.plan.findMany({ where: { isActive: true }, select: { code: true, name: true, _count: { select: { subscriptions: true } } } }),
    db.subscription.count({ where: { status: "ACTIVE", endsAt: { gt: now, lte: soon } } }),
    db.archiveSubscription.count({ where: { status: "ACTIVE" } }),
  ]);
  const order = ["STARTER", "BUSINESS", "PROFESSIONAL", "ENTERPRISE"];
  return {
    organizations: { total: orgTotal, active: orgTotal - orgSuspended, suspended: orgSuspended },
    users: { total: userTotal, verified: userVerified, superAdmins },
    documents: { available, archived },
    storage: { usedBytes: Number(usage._sum.usedBytes ?? BigInt(0)), archiveUsedBytes: Number(usage._sum.archiveUsedBytes ?? BigInt(0)) },
    plans: plans.sort((a, b) => order.indexOf(a.code) - order.indexOf(b.code)).map((plan) => ({ code: plan.code, name: plan.name, organizations: plan._count.subscriptions })),
    expiringSoon,
    archives,
  };
}

// ------------------------------------------------------------------ organisations

export interface AdminOrganizationRow {
  id: string;
  name: string;
  slug: string;
  contactEmail: string;
  status: "ACTIVE" | "SUSPENDED";
  createdAt: Date;
  owner: { name: string; email: string } | null;
  members: number;
  plan: { code: string; name: string } | null;
  subscriptionStatus: string | null;
  endsAt: Date | null;
  storageLimitBytes: number | null;
  storageUsedBytes: number;
  maxUsers: number | null;
  hasArchive: boolean;
}

export interface ListOrganizationsQuery {
  q?: string;
  plan?: PlanCode;
  status?: "ACTIVE" | "SUSPENDED";
  page: number;
  pageSize: number;
}

export async function listOrganizations(query: ListOrganizationsQuery, now = new Date()): Promise<{ items: AdminOrganizationRow[]; total: number; page: number; pageSize: number; totalPages: number }> {
  const db = getDb();
  const needle = query.q ? escapeLike(query.q) : null;
  const where: Prisma.OrganizationWhereInput = {
    ...(needle ? { OR: [{ name: { contains: needle, mode: "insensitive" } }, { slug: { contains: needle, mode: "insensitive" } }, { contactEmail: { contains: needle, mode: "insensitive" } }] } : {}),
    ...(query.status ? { status: query.status } : {}),
    ...(query.plan ? { subscription: { plan: { code: query.plan } } } : {}),
  };
  const total = await db.organization.count({ where });
  const rows = await db.organization.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (query.page - 1) * query.pageSize,
    take: query.pageSize,
    select: {
      id: true,
      name: true,
      slug: true,
      contactEmail: true,
      status: true,
      createdAt: true,
      subscription: { select: { status: true, endsAt: true, storageLimitBytes: true, maxUsers: true, plan: { select: { code: true, name: true } } } },
      storageUsage: { select: { usedBytes: true } },
      archiveSubscription: { select: { status: true } },
      _count: { select: { members: true } },
    },
  });
  const owners = await db.organizationMember.findMany({
    where: { organizationId: { in: rows.map((row) => row.id) }, role: { key: "OWNER" } },
    select: { organizationId: true, user: { select: { name: true, email: true } } },
  });
  const ownerOf = new Map(owners.map((owner) => [owner.organizationId, owner.user]));

  return {
    items: rows.map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      contactEmail: row.contactEmail,
      status: row.status,
      createdAt: row.createdAt,
      owner: ownerOf.get(row.id) ?? null,
      members: row._count.members,
      plan: row.subscription?.plan ?? null,
      subscriptionStatus: row.subscription ? realStatus(row.subscription.status, row.subscription.endsAt, now) : null,
      endsAt: row.subscription?.endsAt ?? null,
      storageLimitBytes: toNumber(row.subscription?.storageLimitBytes),
      storageUsedBytes: Number(row.storageUsage?.usedBytes ?? BigInt(0)),
      maxUsers: row.subscription?.maxUsers ?? null,
      hasArchive: row.archiveSubscription?.status === "ACTIVE",
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
    totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
  };
}

export interface AdminOrganizationDetail {
  organization: { id: string; name: string; slug: string; contactEmail: string; status: "ACTIVE" | "SUSPENDED"; createdAt: Date };
  owners: Array<{ name: string; email: string }>;
  counts: { members: number; pendingInvitations: number; documents: number; archivedDocuments: number };
  usage: { usedBytes: number; reservedBytes: number; archiveUsedBytes: number };
  subscription: {
    plan: { code: string; name: string };
    status: string;
    startsAt: Date;
    endsAt: Date | null;
    storageLimitBytes: number;
    maxUsers: number;
    features: string[];
    customLimits: unknown;
    adminNotes: string | null;
    planConfigVersion: number;
  } | null;
  /** Ce que l'organisation obtient réellement : utilisateurs de l'offre plus lots actifs, état de l'archive. */
  effective: { maxUsers: number; extraSeats: number; archiveActive: boolean; archiveLimitBytes: number };
  seatPacks: Array<{ id: string; packCode: string; seats: number; price: number; status: string; startsAt: Date; endsAt: Date | null; adminNotes: string | null }>;
  archive: { tierCode: string | null; status: string; storageLimitBytes: number; startsAt: Date; endsAt: Date | null; adminNotes: string | null } | null;
}

export async function getOrganizationDetail(organizationId: string, now = new Date()): Promise<AdminOrganizationDetail> {
  const db = getDb();
  const organization = await db.organization.findUnique({
    where: { id: organizationId },
    select: { id: true, name: true, slug: true, contactEmail: true, status: true, createdAt: true },
  });
  if (!organization) throw errors.organizationNotFound();

  const [owners, members, pendingInvitations, documents, archivedDocuments, usage, subscription, seatPacks, archive, entitlements] = await Promise.all([
    db.organizationMember.findMany({ where: { organizationId, role: { key: "OWNER" } }, select: { user: { select: { name: true, email: true } } } }),
    db.organizationMember.count({ where: { organizationId } }),
    db.organizationInvitation.count({ where: { organizationId, status: "PENDING", expiresAt: { gt: now } } }),
    db.document.count({ where: { organizationId, status: "AVAILABLE", archivedAt: null } }),
    db.document.count({ where: { organizationId, status: "AVAILABLE", archivedAt: { not: null } } }),
    db.storageUsage.findUnique({ where: { organizationId } }),
    db.subscription.findUnique({ where: { organizationId }, include: { plan: { select: { code: true, name: true } } } }),
    db.seatPackGrant.findMany({ where: { organizationId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
    db.archiveSubscription.findUnique({ where: { organizationId } }),
    getEntitlements(organizationId, db, now),
  ]);

  return {
    organization,
    owners: owners.map((owner) => owner.user),
    counts: { members, pendingInvitations, documents, archivedDocuments },
    usage: { usedBytes: Number(usage?.usedBytes ?? BigInt(0)), reservedBytes: Number(usage?.reservedBytes ?? BigInt(0)), archiveUsedBytes: Number(usage?.archiveUsedBytes ?? BigInt(0)) },
    subscription: subscription
      ? {
          plan: subscription.plan,
          status: realStatus(subscription.status, subscription.endsAt, now),
          startsAt: subscription.startsAt,
          endsAt: subscription.endsAt,
          storageLimitBytes: Number(subscription.storageLimitBytes),
          maxUsers: subscription.maxUsers,
          features: subscription.features,
          customLimits: subscription.customLimits,
          adminNotes: subscription.adminNotes,
          planConfigVersion: subscription.planConfigVersion,
        }
      : null,
    effective: { maxUsers: entitlements.maxUsers, extraSeats: entitlements.extraSeats, archiveActive: entitlements.archive.isActive, archiveLimitBytes: Number(entitlements.archive.storageLimitBytes) },
    seatPacks: seatPacks.map((pack) => ({ id: pack.id, packCode: pack.packCode, seats: pack.seats, price: pack.price, status: realStatus(pack.status, pack.endsAt, now), startsAt: pack.startsAt, endsAt: pack.endsAt, adminNotes: pack.adminNotes })),
    archive: archive ? { tierCode: archive.tierCode, status: realStatus(archive.status, archive.endsAt, now), storageLimitBytes: Number(archive.storageLimitBytes), startsAt: archive.startsAt, endsAt: archive.endsAt, adminNotes: archive.adminNotes } : null,
  };
}

export async function setOrganizationStatus(admin: AuthContext, ip: string | null, organizationId: string, input: { status: "ACTIVE" | "SUSPENDED"; reason?: string }): Promise<void> {
  const db = getDb();
  await db.$transaction(async (tx) => {
    const organization = await requireOrganization(tx, organizationId);
    if (organization.status === input.status) throw new AppError("INVALID_STATE", `L'organisation est déjà ${input.status === "ACTIVE" ? "active" : "suspendue"}.`, 409);
    await tx.organization.update({ where: { id: organizationId }, data: { status: input.status } });
    // Une organisation suspendue ne garde pas de session ouverte dessus.
    if (input.status === "SUSPENDED") await tx.session.updateMany({ where: { activeOrganizationId: organizationId }, data: { activeOrganizationId: null } });
    await audit(tx, admin, ip, "organization.status_changed", organizationId, { from: organization.status, to: input.status, reason: input.reason ?? null });
  });
}

// ------------------------------------------------------------------ abonnement de l'offre

export interface AssignPlanInput {
  planCode: PlanCode;
  /** Fin de l'abonnement ; null ou absent : sans date de fin. */
  endsAt?: Date | null;
  /** Limites personnalisées (octets, utilisateurs, fonctionnalités). Obligatoires pour Enterprise, facultatives pour les autres. */
  storageLimitBytes?: number;
  maxUsers?: number;
  features?: Feature[];
  notes?: string;
  reason?: string;
}

/**
 * Attribue (ou change) l'offre d'une organisation. Les limites sont COPIÉES dans l'abonnement : modifier la configuration d'une offre plus tard
 * ne change pas ce que l'organisation a obtenu. Rien n'est supprimé en cas de rétrogradation : les documents restent, les nouveaux envois et
 * les nouvelles invitations sont bloqués tant que l'organisation dépasse ses limites.
 */
export async function assignPlan(admin: AuthContext, ip: string | null, organizationId: string, input: AssignPlanInput, now = new Date()): Promise<void> {
  const db = getDb();
  await db.$transaction(async (tx) => {
    await requireOrganization(tx, organizationId);
    const plan = await tx.plan.findFirst({ where: { code: input.planCode, isActive: true } });
    if (!plan) throw new AppError("INVALID_REQUEST", "Cette offre n'existe pas.", 400);

    const definition = PLANS[input.planCode];
    const storageLimitBytes = input.storageLimitBytes !== undefined ? BigInt(input.storageLimitBytes) : (plan.storageLimitBytes ?? (definition.storageLimitBytes === null ? null : BigInt(definition.storageLimitBytes)));
    const maxUsers = input.maxUsers ?? plan.maxUsers ?? definition.maxUsers;
    if (storageLimitBytes === null || maxUsers === null || maxUsers === undefined) {
      throw new AppError("VALIDATION_ERROR", "Cette offre se fixe organisation par organisation : indiquez le stockage et le nombre d'utilisateurs.", 422, {
        details: [{ path: input.storageLimitBytes === undefined ? "storageLimitBytes" : "maxUsers", message: "Obligatoire pour cette offre" }],
      });
    }
    const features = input.features ?? plan.features.filter(isFeature);
    const custom = {
      ...(input.storageLimitBytes !== undefined ? { storageLimitBytes: input.storageLimitBytes } : {}),
      ...(input.maxUsers !== undefined ? { maxUsers: input.maxUsers } : {}),
      ...(input.features !== undefined ? { features: input.features } : {}),
    };

    const existing = await tx.subscription.findUnique({ where: { organizationId }, include: { plan: { select: { code: true } } } });
    const data = {
      planId: plan.id,
      status: "ACTIVE" as const,
      startsAt: now,
      endsAt: input.endsAt ?? null,
      storageLimitBytes,
      maxUsers,
      features,
      // Les limites personnalisées sont gardées telles quelles ; sans personnalisation, on efface celles d'une attribution précédente.
      customLimits: Object.keys(custom).length > 0 ? (custom as Prisma.InputJsonObject) : Prisma.DbNull,
      adminNotes: input.notes ?? existing?.adminNotes ?? null,
      planConfigVersion: PLAN_CONFIG_VERSION,
      assignedById: admin.user.id,
    };
    const next = existing ? await tx.subscription.update({ where: { organizationId }, data }) : await tx.subscription.create({ data: { organizationId, ...data } });
    if (!existing) await tx.storageUsage.upsert({ where: { organizationId }, create: { organizationId }, update: {} });

    await tx.subscriptionHistory.create({
      data: {
        organizationId,
        kind: "PLAN",
        previous: existing ? snapshotOf({ ...existing, planCode: existing.plan.code }) : undefined,
        next: snapshotOf({ ...next, planCode: plan.code }),
        changedById: admin.user.id,
        reason: input.reason ?? "Offre attribuée par un administrateur",
      },
    });
    await audit(tx, admin, ip, "subscription.assigned", organizationId, {
      from: existing?.plan.code ?? null,
      to: plan.code,
      storageLimitBytes: Number(storageLimitBytes),
      maxUsers,
      endsAt: input.endsAt?.toISOString() ?? null,
      reason: input.reason ?? null,
    });
  });
}

export interface UpdateSubscriptionInput {
  status?: "ACTIVE" | "SUSPENDED" | "CANCELLED";
  endsAt?: Date | null;
  storageLimitBytes?: number;
  maxUsers?: number;
  features?: Feature[];
  notes?: string;
  reason?: string;
}

/** Modifie l'abonnement actuel : statut (suspendre, réactiver, annuler), date de fin, limites personnalisées, notes internes. */
export async function updateSubscription(admin: AuthContext, ip: string | null, organizationId: string, input: UpdateSubscriptionInput): Promise<void> {
  const db = getDb();
  await db.$transaction(async (tx) => {
    await requireOrganization(tx, organizationId);
    const existing = await tx.subscription.findUnique({ where: { organizationId }, include: { plan: { select: { code: true } } } });
    if (!existing) throw new AppError("NOT_FOUND", "Cette organisation n'a pas d'abonnement.", 404);

    const customPrevious = (existing.customLimits ?? {}) as Record<string, unknown>;
    const custom = {
      ...customPrevious,
      ...(input.storageLimitBytes !== undefined ? { storageLimitBytes: input.storageLimitBytes } : {}),
      ...(input.maxUsers !== undefined ? { maxUsers: input.maxUsers } : {}),
      ...(input.features !== undefined ? { features: input.features } : {}),
    };
    const next = await tx.subscription.update({
      where: { organizationId },
      data: {
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.endsAt !== undefined ? { endsAt: input.endsAt } : {}),
        ...(input.storageLimitBytes !== undefined ? { storageLimitBytes: BigInt(input.storageLimitBytes) } : {}),
        ...(input.maxUsers !== undefined ? { maxUsers: input.maxUsers } : {}),
        ...(input.features !== undefined ? { features: input.features } : {}),
        ...(input.notes !== undefined ? { adminNotes: input.notes } : {}),
        ...(input.storageLimitBytes !== undefined || input.maxUsers !== undefined || input.features !== undefined ? { customLimits: custom as Prisma.InputJsonObject } : {}),
        assignedById: admin.user.id,
      },
    });
    await tx.subscriptionHistory.create({
      data: {
        organizationId,
        kind: "PLAN",
        previous: snapshotOf({ ...existing, planCode: existing.plan.code }),
        next: snapshotOf({ ...next, planCode: existing.plan.code }),
        changedById: admin.user.id,
        reason: input.reason ?? "Abonnement modifié par un administrateur",
      },
    });
    await audit(tx, admin, ip, "subscription.updated", organizationId, {
      status: input.status ?? null,
      endsAt: input.endsAt === undefined ? null : (input.endsAt?.toISOString() ?? "aucune"),
      storageLimitBytes: input.storageLimitBytes ?? null,
      maxUsers: input.maxUsers ?? null,
      features: input.features ? input.features.join(",") : null,
      reason: input.reason ?? null,
    });
  });
}

export async function listSubscriptionHistory(organizationId: string, limit = 100): Promise<Array<{ id: string; kind: string; previous: unknown; next: unknown; reason: string | null; changedBy: string | null; createdAt: Date }>> {
  const db = getDb();
  await requireOrganization(db, organizationId);
  const rows = await db.subscriptionHistory.findMany({ where: { organizationId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit });
  const adminIds = [...new Set(rows.map((row) => row.changedById).filter((id): id is string => id !== null))];
  const names = new Map((await db.user.findMany({ where: { id: { in: adminIds } }, select: { id: true, name: true } })).map((user) => [user.id, user.name]));
  return rows.map((row) => ({ id: row.id, kind: row.kind, previous: row.previous, next: row.next, reason: row.reason, changedBy: row.changedById ? (names.get(row.changedById) ?? null) : null, createdAt: row.createdAt }));
}

// ------------------------------------------------------------------ lots d'utilisateurs et archive

export async function addSeatPack(admin: AuthContext, ip: string | null, organizationId: string, input: { packCode: SeatPackCode; endsAt?: Date | null; notes?: string }): Promise<{ id: string; seats: number }> {
  const db = getDb();
  return db.$transaction(async (tx) => {
    await requireOrganization(tx, organizationId);
    const grant = await grantSeatPack(tx, organizationId, input.packCode, { assignedById: admin.user.id, endsAt: input.endsAt ?? null, notes: input.notes });
    await audit(tx, admin, ip, "seat_pack.granted", organizationId, { pack: input.packCode, seats: grant.seats, endsAt: input.endsAt?.toISOString() ?? null });
    return grant;
  });
}

export async function removeSeatPack(admin: AuthContext, ip: string | null, organizationId: string, grantId: string): Promise<void> {
  const db = getDb();
  await db.$transaction(async (tx) => {
    await requireOrganization(tx, organizationId);
    await cancelSeatPack(tx, organizationId, grantId, { changedById: admin.user.id });
    await audit(tx, admin, ip, "seat_pack.cancelled", organizationId, { grantId });
  });
}

export async function putArchive(
  admin: AuthContext,
  ip: string | null,
  organizationId: string,
  input: { tierCode?: ArchiveTierCode; storageLimitBytes?: number; status?: "ACTIVE" | "SUSPENDED" | "CANCELLED"; endsAt?: Date | null; notes?: string },
): Promise<void> {
  const db = getDb();
  await db.$transaction(async (tx) => {
    await requireOrganization(tx, organizationId);
    await setArchiveSubscription(tx, organizationId, {
      tierCode: input.tierCode,
      storageLimitBytes: input.storageLimitBytes !== undefined ? BigInt(input.storageLimitBytes) : undefined,
      status: input.status,
      endsAt: input.endsAt ?? null,
      assignedById: admin.user.id,
      notes: input.notes,
    });
    await audit(tx, admin, ip, "archive.set", organizationId, { tier: input.tierCode ?? null, storageLimitBytes: input.storageLimitBytes ?? null, status: input.status ?? "ACTIVE", endsAt: input.endsAt?.toISOString() ?? null });
  });
}

// ------------------------------------------------------------------ comptes et journal d'audit

export async function listUsers(query: { q?: string; page: number; pageSize: number }): Promise<{
  items: Array<{ id: string; name: string; email: string; status: string; platformRole: string; emailVerified: boolean; twoFactorEnabled: boolean; createdAt: Date; lastLoginAt: Date | null; organizations: number }>;
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}> {
  const db = getDb();
  const needle = query.q ? escapeLike(query.q) : null;
  const where: Prisma.UserWhereInput = needle ? { OR: [{ name: { contains: needle, mode: "insensitive" } }, { email: { contains: needle, mode: "insensitive" } }] } : {};
  const total = await db.user.count({ where });
  const rows = await db.user.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (query.page - 1) * query.pageSize,
    take: query.pageSize,
    select: { id: true, name: true, email: true, status: true, platformRole: true, emailVerifiedAt: true, twoFactorEnabled: true, createdAt: true, lastLoginAt: true, _count: { select: { memberships: true } } },
  });
  return {
    items: rows.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      status: row.status,
      platformRole: row.platformRole,
      emailVerified: row.emailVerifiedAt !== null,
      twoFactorEnabled: row.twoFactorEnabled,
      createdAt: row.createdAt,
      lastLoginAt: row.lastLoginAt,
      organizations: row._count.memberships,
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
    totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
  };
}

export async function listAuditLogs(query: { action?: string; page: number; pageSize: number }): Promise<{
  items: Array<{ id: string; action: string; admin: { id: string; name: string }; targetType: string | null; targetId: string | null; organizationName: string | null; metadata: unknown; createdAt: Date }>;
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}> {
  const db = getDb();
  const where: Prisma.AdminAuditLogWhereInput = query.action ? { action: query.action } : {};
  const total = await db.adminAuditLog.count({ where });
  const rows = await db.adminAuditLog.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (query.page - 1) * query.pageSize,
    take: query.pageSize,
    include: { admin: { select: { id: true, name: true } } },
  });
  const orgIds = [...new Set(rows.filter((row) => row.targetType === "organization" && row.targetId).map((row) => row.targetId as string))];
  const names = new Map((await db.organization.findMany({ where: { id: { in: orgIds } }, select: { id: true, name: true } })).map((org) => [org.id, org.name]));
  return {
    items: rows.map((row) => ({
      id: row.id,
      action: row.action,
      admin: row.admin,
      targetType: row.targetType,
      targetId: row.targetId,
      organizationName: row.targetType === "organization" && row.targetId ? (names.get(row.targetId) ?? null) : null,
      metadata: row.metadata,
      createdAt: row.createdAt,
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
    totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
  };
}

