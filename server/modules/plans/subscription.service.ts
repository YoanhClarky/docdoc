import {
  ARCHIVE_TIERS,
  BILLING_PERIOD,
  CURRENCY,
  DEFAULT_PLAN,
  DEFAULT_PLAN_DURATION_MONTHS,
  PLANS,
  PLAN_CONFIG_VERSION,
  SEAT_PACKS,
  SEAT_PACK_CODES,
  SUBSCRIPTION_WARNING_DAYS,
  ARCHIVE_TIER_CODES,
  type ArchiveTierCode,
  type SeatPackCode,
} from "@/server/config/plans";
import { getDb, type Db, type Tx } from "@/server/db/client";
import type { Prisma } from "@/server/generated/prisma/client";
import { addMonths } from "@/server/lib/dates";
import { AppError } from "@/server/lib/errors";

import { getEntitlements } from "./entitlements.service";

/**
 * Abonnements : l'attribution automatique du plan Starter à la création d'une organisation, la lecture, et les
 * fonctions que le SUPER_ADMIN appellera (module 9) pour attribuer un lot d'utilisateurs ou un abonnement
 * d'archive. Aucun paiement n'existe dans DocDoc : on enregistre ce que le SUPER_ADMIN a constaté.
 */

/** Ce qu'on garde dans l'historique d'un abonnement : les limites, jamais de donnée personnelle. */
export function snapshotOf(subscription: { status: string; storageLimitBytes: bigint; maxUsers: number; features: string[]; startsAt: Date; endsAt: Date | null; planCode: string }): Prisma.InputJsonObject {
  return {
    plan: subscription.planCode,
    status: subscription.status,
    storageLimitBytes: subscription.storageLimitBytes.toString(),
    maxUsers: subscription.maxUsers,
    features: [...subscription.features],
    startsAt: subscription.startsAt.toISOString(),
    endsAt: subscription.endsAt?.toISOString() ?? null,
  };
}

/**
 * Attribue Starter à une organisation qui vient d'être créée, dans la transaction de sa création. L'abonnement se termine un mois plus tard
 * (`DEFAULT_PLAN_DURATION_MONTHS`) : ensuite l'organisation est « expirée » (rien n'est supprimé) jusqu'à ce qu'un SUPER_ADMIN attribue une offre.
 * `options.withoutEndDate` : pour les comptes fictifs de développement, qui ne doivent pas expirer.
 */
export async function assignDefaultPlan(tx: Tx, organizationId: string, now = new Date(), options: { withoutEndDate?: boolean } = {}): Promise<void> {
  const plan = await tx.plan.findUniqueOrThrow({ where: { code: DEFAULT_PLAN } });
  const definition = PLANS[DEFAULT_PLAN];
  const subscription = await tx.subscription.create({
    data: {
      organizationId,
      planId: plan.id,
      status: "ACTIVE",
      startsAt: now,
      endsAt: options.withoutEndDate ? null : addMonths(now, DEFAULT_PLAN_DURATION_MONTHS),
      storageLimitBytes: plan.storageLimitBytes ?? BigInt(definition.storageLimitBytes ?? 0),
      maxUsers: plan.maxUsers ?? definition.maxUsers ?? 0,
      features: plan.features,
      planConfigVersion: PLAN_CONFIG_VERSION,
      assignedById: null,
    },
  });
  await tx.subscriptionHistory.create({
    data: {
      organizationId,
      previous: undefined,
      next: snapshotOf({ ...subscription, planCode: plan.code }),
      changedById: null,
      reason: "Attribution automatique à la création de l'organisation",
    },
  });
  await tx.storageUsage.create({ data: { organizationId } });
}

// ------------------------------------------------------------------ lots d'utilisateurs

export interface SeatPackAssignment {
  assignedById: string | null;
  /** Fin du lot ; absent : il reste actif jusqu'à ce que le SUPER_ADMIN l'annule. */
  endsAt?: Date | null;
  notes?: string;
  now?: Date;
}

/** Ajoute un lot d'utilisateurs à une organisation. Le nombre de places et le prix sont copiés de la configuration d'aujourd'hui. */
export async function grantSeatPack(db: Db | Tx, organizationId: string, packCode: SeatPackCode, assignment: SeatPackAssignment): Promise<{ id: string; seats: number }> {
  const pack = SEAT_PACKS[packCode];
  const now = assignment.now ?? new Date();
  const grant = await db.seatPackGrant.create({
    data: {
      organizationId,
      packCode,
      seats: pack.seats,
      price: pack.price,
      status: "ACTIVE",
      startsAt: now,
      endsAt: assignment.endsAt ?? null,
      assignedById: assignment.assignedById,
      adminNotes: assignment.notes,
    },
  });
  await db.subscriptionHistory.create({
    data: {
      organizationId,
      kind: "SEATS",
      previous: undefined,
      next: { pack: packCode, seats: pack.seats, price: pack.price, currency: CURRENCY, status: "ACTIVE", endsAt: assignment.endsAt?.toISOString() ?? null },
      changedById: assignment.assignedById,
      reason: `Lot d'utilisateurs ajouté : ${pack.name}`,
    },
  });
  return { id: grant.id, seats: grant.seats };
}

/** Annule un lot d'utilisateurs de CETTE organisation. Les membres déjà présents ne sont pas retirés : seules les nouvelles invitations sont bloquées. */
export async function cancelSeatPack(db: Db | Tx, organizationId: string, grantId: string, options: { changedById: string | null; now?: Date }): Promise<void> {
  const now = options.now ?? new Date();
  const result = await db.seatPackGrant.updateMany({ where: { id: grantId, organizationId, status: "ACTIVE" }, data: { status: "CANCELLED", endsAt: now } });
  if (result.count === 0) throw new AppError("NOT_FOUND", "Ce lot d'utilisateurs n'existe pas ou n'est plus actif.", 404);
  await db.subscriptionHistory.create({
    data: { organizationId, kind: "SEATS", previous: { grantId, status: "ACTIVE" }, next: { grantId, status: "CANCELLED" }, changedById: options.changedById, reason: "Lot d'utilisateurs annulé" },
  });
}

// ------------------------------------------------------------------ archive

export interface ArchiveAssignment {
  /** Un palier du catalogue (ARCHIVE_500MB...). Sans palier, `storageLimitBytes` fixe une taille libre. */
  tierCode?: ArchiveTierCode;
  storageLimitBytes?: bigint;
  status?: "ACTIVE" | "EXPIRED" | "SUSPENDED" | "CANCELLED";
  endsAt?: Date | null;
  assignedById: string | null;
  notes?: string;
  now?: Date;
}

/**
 * Attribue ou modifie l'abonnement d'archive d'une organisation. Réduire la taille sous ce qui est déjà archivé ne supprime
 * rien : les documents restent téléchargeables, seul le nouvel archivage est bloqué.
 */
export async function setArchiveSubscription(db: Db | Tx, organizationId: string, assignment: ArchiveAssignment): Promise<void> {
  const tier = assignment.tierCode ? ARCHIVE_TIERS[assignment.tierCode] : undefined;
  const storageLimitBytes = assignment.storageLimitBytes ?? (tier ? BigInt(tier.storageLimitBytes) : undefined);
  if (storageLimitBytes === undefined || storageLimitBytes < BigInt(0)) throw new AppError("INVALID_REQUEST", "Indiquez un palier d'archive ou une taille.", 400);

  const now = assignment.now ?? new Date();
  const existing = await db.archiveSubscription.findUnique({ where: { organizationId } });
  const next = {
    tierCode: assignment.tierCode ?? null,
    status: assignment.status ?? "ACTIVE",
    storageLimitBytes,
    startsAt: existing?.startsAt ?? now,
    endsAt: assignment.endsAt ?? null,
    assignedById: assignment.assignedById,
    adminNotes: assignment.notes ?? existing?.adminNotes ?? null,
  } as const;
  const row = await db.archiveSubscription.upsert({ where: { organizationId }, create: { organizationId, ...next }, update: next });
  await db.subscriptionHistory.create({
    data: {
      organizationId,
      kind: "ARCHIVE",
      previous: existing ? { tier: existing.tierCode, status: existing.status, storageLimitBytes: existing.storageLimitBytes.toString(), endsAt: existing.endsAt?.toISOString() ?? null } : undefined,
      next: { tier: row.tierCode, status: row.status, storageLimitBytes: row.storageLimitBytes.toString(), endsAt: row.endsAt?.toISOString() ?? null },
      changedById: assignment.assignedById,
      reason: existing ? "Abonnement d'archive modifié" : "Abonnement d'archive attribué",
    },
  });
}

// ------------------------------------------------------------------ catalogue public

export interface PublicPlan {
  code: string;
  name: string;
  /** En francs CFA, null : sur devis. */
  price: number | null;
  currency: string;
  storageLimitBytes: bigint | null;
  maxUsers: number | null;
  features: string[];
}

export async function listPlans(db: Db = getDb()): Promise<PublicPlan[]> {
  const order = ["STARTER", "BUSINESS", "PROFESSIONAL", "ENTERPRISE"];
  const plans = await db.plan.findMany({ where: { isActive: true } });
  return plans
    .sort((a, b) => order.indexOf(a.code) - order.indexOf(b.code))
    .map((plan) => ({
      code: plan.code,
      name: plan.name,
      price: plan.price,
      currency: plan.currency,
      storageLimitBytes: plan.storageLimitBytes,
      maxUsers: plan.maxUsers,
      features: plan.features,
    }));
}

export interface PublicCatalogue {
  plans: PublicPlan[];
  /** Les lots d'utilisateurs, qui s'ajoutent à ceux de l'offre. Au-delà : sur devis. */
  seatPacks: Array<{ code: string; name: string; seats: number; price: number; currency: string }>;
  /** Les paliers d'abonnement d'archive (espace de stockage séparé). `price: null` : pas encore défini. D'autres paliers viendront. */
  archiveTiers: Array<{ code: string; name: string; storageLimitBytes: number; price: number | null; currency: string }>;
  /** La période que couvre chaque prix. */
  billingPeriod: typeof BILLING_PERIOD;
}

export async function getCatalogue(db: Db = getDb()): Promise<PublicCatalogue> {
  return {
    plans: await listPlans(db),
    seatPacks: SEAT_PACK_CODES.map((code) => ({ code, name: SEAT_PACKS[code].name, seats: SEAT_PACKS[code].seats, price: SEAT_PACKS[code].price, currency: CURRENCY })),
    archiveTiers: ARCHIVE_TIER_CODES.map((code) => ({ code, name: ARCHIVE_TIERS[code].name, storageLimitBytes: ARCHIVE_TIERS[code].storageLimitBytes, price: ARCHIVE_TIERS[code].price, currency: CURRENCY })),
    billingPeriod: BILLING_PERIOD,
  };
}

// ------------------------------------------------------------------ ce que voit l'organisation

export interface SubscriptionView {
  plan: { code: string; name: string };
  status: "ACTIVE" | "EXPIRED" | "SUSPENDED" | "CANCELLED";
  startsAt: Date;
  endsAt: Date | null;
  renewsAt: Date | null;
  storageLimitBytes: bigint;
  /** Les utilisateurs de l'offre plus ceux des lots actifs. */
  maxUsers: number;
  features: string[];
  /** Places occupées (membres + invitations en attente), pour que le frontend affiche « 3 sur 5 ». */
  seats: { members: number; pendingInvitations: number; limit: number; planSeats: number; extraSeats: number };
  /** L'abonnement d'archive (stockage séparé), ou null si l'organisation n'en a jamais eu. */
  archive: { status: string; tierCode: string | null; storageLimitBytes: bigint; endsAt: Date | null } | null;
  /** Vrai si l'organisation dépasse ses limites (après une rétrogradation) : nouvelles invitations bloquées, documents conservés. */
  overLimits: { users: boolean };
}

/** Ce que voit une organisation de son abonnement. Les notes administratives ne sont jamais montrées. */
export async function getSubscriptionView(organizationId: string, db: Db = getDb(), now = new Date()): Promise<SubscriptionView | null> {
  const subscription = await db.subscription.findUnique({
    where: { organizationId },
    select: { startsAt: true, endsAt: true, renewsAt: true, plan: { select: { code: true, name: true } } },
  });
  if (!subscription) return null;
  const entitlements = await getEntitlements(organizationId, db, now);
  const [members, pendingInvitations] = await Promise.all([
    db.organizationMember.count({ where: { organizationId } }),
    db.organizationInvitation.count({ where: { organizationId, status: "PENDING", expiresAt: { gt: now } } }),
  ]);
  return {
    plan: subscription.plan,
    status: entitlements.status,
    startsAt: subscription.startsAt,
    endsAt: subscription.endsAt,
    renewsAt: subscription.renewsAt,
    storageLimitBytes: entitlements.storageLimitBytes,
    maxUsers: entitlements.maxUsers,
    features: [...entitlements.features],
    seats: { members, pendingInvitations, limit: entitlements.maxUsers, planSeats: entitlements.baseUsers, extraSeats: entitlements.extraSeats },
    archive:
      entitlements.archive.status === "NONE"
        ? null
        : { status: entitlements.archive.status, tierCode: entitlements.archive.tierCode, storageLimitBytes: entitlements.archive.storageLimitBytes, endsAt: entitlements.archive.endsAt },
    overLimits: { users: members > entitlements.maxUsers },
  };
}

// ------------------------------------------------------------------ ce que voit un simple membre

/**
 * Ce que TOUS les membres voient de l'abonnement : son état et sa date de fin, rien d'autre (ni l'offre, ni les limites, ni l'historique,
 * réservés au propriétaire et aux administrateurs). Assez pour comprendre pourquoi un envoi est refusé et pour prévenir l'équipe à temps.
 */
export interface SubscriptionSummary {
  status: "ACTIVE" | "EXPIRED" | "SUSPENDED" | "CANCELLED";
  endsAt: Date | null;
  /** Jours restants, arrondis au jour supérieur ; null sans date de fin ; 0 une fois la date passée. */
  daysRemaining: number | null;
  /** Vrai si l'abonnement est actif et se termine dans `SUBSCRIPTION_WARNING_DAYS` jours ou moins. */
  expiringSoon: boolean;
}

export async function getSubscriptionSummary(organizationId: string, db: Db = getDb(), now = new Date()): Promise<SubscriptionSummary | null> {
  const entitlements = await getEntitlements(organizationId, db, now);
  if (entitlements.planCode === "NONE") return null;
  const endsAt = entitlements.endsAt;
  const daysRemaining = endsAt ? Math.max(0, Math.ceil((endsAt.getTime() - now.getTime()) / 86_400_000)) : null;
  return { status: entitlements.status, endsAt, daysRemaining, expiringSoon: entitlements.status === "ACTIVE" && daysRemaining !== null && daysRemaining <= SUBSCRIPTION_WARNING_DAYS };
}

// ------------------------------------------------------------------ l'historique, pour le propriétaire et les administrateurs

export interface OrganizationHistoryItem {
  id: string;
  kind: "PLAN" | "SEATS" | "ARCHIVE";
  createdAt: Date;
  /** AUTOMATIC : attribuée à la création de l'organisation ; PLATFORM : décidée par DocDoc. Jamais le nom de la personne ni son motif (internes). */
  source: "AUTOMATIC" | "PLATFORM";
  previous: Record<string, string | number | null> | null;
  next: Record<string, string | number | null>;
}

const asObject = (value: unknown): Record<string, unknown> | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const asText = (value: unknown): string | null => (typeof value === "string" ? value : null);
const asSize = (value: unknown): number | null => (typeof value === "string" || typeof value === "number" ? Number(value) : null);
const asCount = (value: unknown): number | null => (typeof value === "number" ? value : null);

/** Ne garde de chaque instantané que ce que l'organisation peut voir, avec des noms lisibles au lieu des codes. */
function publicSnapshot(kind: OrganizationHistoryItem["kind"], raw: unknown): Record<string, string | number | null> | null {
  const value = asObject(raw);
  if (!value) return null;
  if (kind === "PLAN") {
    const code = asText(value["plan"]);
    return {
      plan: code && code in PLANS ? PLANS[code as keyof typeof PLANS].name : code,
      status: asText(value["status"]),
      storageLimitBytes: asSize(value["storageLimitBytes"]),
      maxUsers: asCount(value["maxUsers"]),
      endsAt: asText(value["endsAt"]),
    };
  }
  if (kind === "SEATS") {
    const code = asText(value["pack"]);
    return { pack: code && code in SEAT_PACKS ? SEAT_PACKS[code as SeatPackCode].name : code, seats: asCount(value["seats"]), status: asText(value["status"]) };
  }
  const tier = asText(value["tier"]);
  return {
    tier: tier && tier in ARCHIVE_TIERS ? ARCHIVE_TIERS[tier as ArchiveTierCode].name : tier,
    status: asText(value["status"]),
    storageLimitBytes: asSize(value["storageLimitBytes"]),
    endsAt: asText(value["endsAt"]),
  };
}

export async function listOrganizationHistory(organizationId: string, db: Db = getDb(), limit = 50): Promise<OrganizationHistoryItem[]> {
  const rows = await db.subscriptionHistory.findMany({ where: { organizationId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit });
  return rows.map((row) => {
    const kind: OrganizationHistoryItem["kind"] = row.kind === "SEATS" || row.kind === "ARCHIVE" ? row.kind : "PLAN";
    return {
      id: row.id,
      kind,
      createdAt: row.createdAt,
      source: row.changedById === null ? ("AUTOMATIC" as const) : ("PLATFORM" as const),
      previous: publicSnapshot(kind, row.previous),
      next: publicSnapshot(kind, row.next) ?? {},
    };
  });
}
