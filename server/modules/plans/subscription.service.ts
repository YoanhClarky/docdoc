import { DEFAULT_PLAN, PLANS, PLAN_CONFIG_VERSION } from "@/server/config/plans";
import { getDb, type Db, type Tx } from "@/server/db/client";
import type { Prisma } from "@/server/generated/prisma/client";

import { getEntitlements } from "./entitlements.service";

/**
 * Abonnements. Pour l'instant : l'attribution automatique du plan Starter à la création d'une
 * organisation, et la lecture. Les autres plans sont attribués à la main par le SUPER_ADMIN (module 8).
 * Aucun paiement n'existe dans DocDoc.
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

/** Attribue Starter à une organisation qui vient d'être créée, dans la transaction de sa création. */
export async function assignDefaultPlan(tx: Tx, organizationId: string, now = new Date()): Promise<void> {
  const plan = await tx.plan.findUniqueOrThrow({ where: { code: DEFAULT_PLAN } });
  const definition = PLANS[DEFAULT_PLAN];
  const subscription = await tx.subscription.create({
    data: {
      organizationId,
      planId: plan.id,
      status: "ACTIVE",
      startsAt: now,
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

export interface PublicPlan {
  code: string;
  name: string;
  priceMonthlyCents: number | null;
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
      priceMonthlyCents: plan.priceMonthlyCents,
      currency: plan.currency,
      storageLimitBytes: plan.storageLimitBytes,
      maxUsers: plan.maxUsers,
      features: plan.features,
    }));
}

export interface SubscriptionView {
  plan: { code: string; name: string };
  status: "ACTIVE" | "EXPIRED" | "SUSPENDED" | "CANCELLED";
  startsAt: Date;
  endsAt: Date | null;
  renewsAt: Date | null;
  storageLimitBytes: bigint;
  maxUsers: number;
  features: string[];
  /** Places occupées (membres + invitations en attente), pour que le frontend affiche « 3 sur 5 ». */
  seats: { members: number; pendingInvitations: number; limit: number };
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
    seats: { members, pendingInvitations, limit: entitlements.maxUsers },
    overLimits: { users: members > entitlements.maxUsers },
  };
}
