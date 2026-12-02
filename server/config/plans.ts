/**
 * Les offres officielles de DocDoc. Configuration centralisée et versionnée : tout ce qui dépend du
 * plan d'une organisation passe par `entitlements.service.ts`, jamais par un « if plan === ... »
 * dans le code métier.
 *
 * Aucun paiement n'est géré par DocDoc : un SUPER_ADMIN attribue le plan après avoir constaté le
 * paiement hors plateforme. Les prix ci-dessous ne servent qu'à l'affichage.
 *
 * Quand ce fichier change, augmentez PLAN_CONFIG_VERSION. Les abonnements déjà accordés gardent leurs
 * limites (copiées dans Subscription) : modifier une offre ne change pas, tout seul, ce que les
 * organisations ont obtenu.
 */
import type { PlanCode } from "@/server/generated/prisma/client";

export const PLAN_CONFIG_VERSION = 1;

export const FEATURES = [
  "BASIC_SHARING",
  "TEMPORARY_LINKS",
  "PROTECTED_SHARING",
  "ACTIVITY_HISTORY",
  "ADVANCED_ACCESS_CONTROL",
  "STATISTICS",
  "TEAM_MANAGEMENT",
] as const;
export type Feature = (typeof FEATURES)[number];

export function isFeature(value: string): value is Feature {
  return (FEATURES as readonly string[]).includes(value);
}

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

export interface PlanDefinition {
  name: string;
  /** En centimes d'euro par mois ; null : sur devis. */
  priceMonthlyCents: number | null;
  /** En octets ; null : fixé organisation par organisation. */
  storageLimitBytes: number | null;
  /** null : fixé organisation par organisation. */
  maxUsers: number | null;
  features: readonly Feature[];
}

// « 500 Mo », « 20 Go », « 100 Go » du cahier des charges sont comptés en Mio et Gio (1 Go = 1024 Mo).
export const PLANS: Record<PlanCode, PlanDefinition> = {
  STARTER: {
    name: "Starter",
    priceMonthlyCents: 0,
    storageLimitBytes: 500 * MIB,
    maxUsers: 2,
    features: ["BASIC_SHARING", "TEMPORARY_LINKS"],
  },
  BUSINESS: {
    name: "Business",
    priceMonthlyCents: 500,
    storageLimitBytes: 20 * GIB,
    maxUsers: 5,
    features: ["BASIC_SHARING", "TEMPORARY_LINKS", "PROTECTED_SHARING", "ACTIVITY_HISTORY"],
  },
  PROFESSIONAL: {
    name: "Professional",
    priceMonthlyCents: 1200,
    storageLimitBytes: 100 * GIB,
    maxUsers: 15,
    features: ["BASIC_SHARING", "TEMPORARY_LINKS", "PROTECTED_SHARING", "ACTIVITY_HISTORY", "ADVANCED_ACCESS_CONTROL", "STATISTICS"],
  },
  ENTERPRISE: {
    name: "Enterprise",
    priceMonthlyCents: null,
    storageLimitBytes: null,
    maxUsers: null,
    // Par défaut tout est possible ; le SUPER_ADMIN peut retirer ou ajouter des fonctionnalités organisation par organisation.
    features: FEATURES,
  },
};

/** Le plan donné automatiquement à toute nouvelle organisation. */
export const DEFAULT_PLAN: PlanCode = "STARTER";
