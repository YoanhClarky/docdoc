import { isFeature, type Feature } from "@/server/config/plans";
import { getDb, type Db, type Tx } from "@/server/db/client";
import { AppError } from "@/server/lib/errors";

/**
 * Ce à quoi une organisation a droit, calculé à partir de son abonnement. C'est le SEUL endroit où
 * le code métier apprend ce qu'un plan permet : on demande « cette fonctionnalité est-elle activée ? »
 * ou « combien de places reste-t-il ? », on ne teste jamais `plan === "BUSINESS"`.
 *
 * Les limites lues ici sont celles copiées dans Subscription (donc celles que le SUPER_ADMIN a
 * accordées, personnalisations comprises), pas celles de la configuration de l'offre.
 *
 * Trois sources, trois questions séparées :
 *  - l'offre : stockage actif, utilisateurs de base, fonctionnalités ;
 *  - les lots d'utilisateurs : des places en plus, tant que le lot est actif ;
 *  - l'abonnement d'archive : un espace de stockage à part, qui ne compte pas dans le stockage de l'offre.
 */
type RealStatus = "ACTIVE" | "EXPIRED" | "SUSPENDED" | "CANCELLED";

export interface ArchiveEntitlement {
  /** NONE : l'organisation n'a jamais acheté d'archive. */
  status: RealStatus | "NONE";
  isActive: boolean;
  storageLimitBytes: bigint;
  tierCode: string | null;
  endsAt: Date | null;
}

export interface Entitlements {
  planCode: string;
  /** Le statut réel : un abonnement ACTIVE dont la date de fin est passée est EXPIRED, sans attendre qu'un traitement le note. */
  status: RealStatus;
  isActive: boolean;
  storageLimitBytes: bigint;
  /** Les utilisateurs de l'offre PLUS ceux des lots actifs : la limite qui compte. */
  maxUsers: number;
  /** Les utilisateurs de l'offre seule. */
  baseUsers: number;
  /** Les utilisateurs apportés par les lots actifs. */
  extraSeats: number;
  features: ReadonlySet<Feature>;
  endsAt: Date | null;
  archive: ArchiveEntitlement;
}

const NO_ARCHIVE: ArchiveEntitlement = { status: "NONE", isActive: false, storageLimitBytes: BigInt(0), tierCode: null, endsAt: null };

const realStatus = (status: RealStatus, endsAt: Date | null, now: Date): RealStatus => (status === "ACTIVE" && endsAt && endsAt <= now ? "EXPIRED" : status);

export async function getEntitlements(organizationId: string, db: Db | Tx = getDb(), now = new Date()): Promise<Entitlements> {
  // Les requêtes se suivent au lieu de partir ensemble : `db` peut être une transaction, qui n'a qu'une connexion, et le pilote
  // pg dépréciera (puis refusera, en version 9) deux requêtes lancées en même temps sur la même connexion.
  const subscription = await db.subscription.findUnique({
    where: { organizationId },
    select: { status: true, endsAt: true, storageLimitBytes: true, maxUsers: true, features: true, plan: { select: { code: true } } },
  });
  const packs = await db.seatPackGrant.aggregate({
    where: { organizationId, status: "ACTIVE", startsAt: { lte: now }, OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
    _sum: { seats: true },
  });
  const archive = await db.archiveSubscription.findUnique({ where: { organizationId }, select: { status: true, endsAt: true, storageLimitBytes: true, tierCode: true } });

  // Une organisation sans abonnement est un état anormal (Starter est attribué à la création) : elle n'a droit à rien.
  if (!subscription) {
    return { planCode: "NONE", status: "CANCELLED", isActive: false, storageLimitBytes: BigInt(0), maxUsers: 0, baseUsers: 0, extraSeats: 0, features: new Set(), endsAt: null, archive: NO_ARCHIVE };
  }

  const status = realStatus(subscription.status, subscription.endsAt, now);
  const extraSeats = packs._sum.seats ?? 0;
  const archiveStatus = archive ? realStatus(archive.status, archive.endsAt, now) : null;
  return {
    planCode: subscription.plan.code,
    status,
    isActive: status === "ACTIVE",
    storageLimitBytes: subscription.storageLimitBytes,
    maxUsers: subscription.maxUsers + extraSeats,
    baseUsers: subscription.maxUsers,
    extraSeats,
    features: new Set(subscription.features.filter(isFeature)),
    endsAt: subscription.endsAt,
    archive: archive && archiveStatus
      ? { status: archiveStatus, isActive: archiveStatus === "ACTIVE", storageLimitBytes: archive.storageLimitBytes, tierCode: archive.tierCode, endsAt: archive.endsAt }
      : NO_ARCHIVE,
  };
}

/** Une fonctionnalité de l'offre n'est utilisable que si l'abonnement est actif ET qu'elle y est incluse. */
export function hasFeature(entitlements: Entitlements, feature: Feature): boolean {
  return entitlements.isActive && entitlements.features.has(feature);
}

export function assertFeature(entitlements: Entitlements, feature: Feature): void {
  if (!entitlements.isActive) throw subscriptionInactive();
  if (!entitlements.features.has(feature)) {
    throw new AppError("FEATURE_NOT_AVAILABLE", "Cette fonctionnalité n'est pas incluse dans l'offre de votre organisation.", 403, { details: { feature } });
  }
}

export function subscriptionInactive(): AppError {
  return new AppError("SUBSCRIPTION_INACTIVE", "L'abonnement de cette organisation n'est pas actif.", 403);
}

/**
 * Les places occupées : membres + invitations en attente et non expirées. Une invitation réserve une place,
 * sinon on pourrait inviter plus de personnes que l'offre n'en permet et décevoir celles qui acceptent trop tard.
 */
export async function countSeatsUsed(organizationId: string, db: Db | Tx, now = new Date(), options: { excludeInvitationId?: string } = {}): Promise<{ members: number; pendingInvitations: number; total: number }> {
  // En séquence : `db` peut être une transaction (une seule connexion).
  const members = await db.organizationMember.count({ where: { organizationId } });
  const pendingInvitations = await db.organizationInvitation.count({
    where: { organizationId, status: "PENDING", expiresAt: { gt: now }, ...(options.excludeInvitationId ? { id: { not: options.excludeInvitationId } } : {}) },
  });
  return { members, pendingInvitations, total: members + pendingInvitations };
}

/** Lève SUBSCRIPTION_LIMIT_REACHED s'il ne reste aucune place. Les documents existants ne sont jamais touchés : seules les nouvelles invitations sont bloquées. */
export function assertSeatAvailable(entitlements: Entitlements, used: { total: number; members: number; pendingInvitations: number }): void {
  if (!entitlements.isActive) throw subscriptionInactive();
  if (used.total >= entitlements.maxUsers) {
    throw new AppError("SUBSCRIPTION_LIMIT_REACHED", "Le nombre maximal d'utilisateurs de votre offre est atteint.", 403, {
      details: { limit: entitlements.maxUsers, members: used.members, pendingInvitations: used.pendingInvitations },
    });
  }
}
