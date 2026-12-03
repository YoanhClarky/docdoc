/**
 * Les offres officielles de DocDoc. Configuration centralisée et versionnée : tout ce qui dépend du
 * plan d'une organisation passe par `entitlements.service.ts`, jamais par un « if plan === ... »
 * dans le code métier.
 *
 * Aucun paiement n'est géré par DocDoc : un SUPER_ADMIN attribue l'offre (et les options ci-dessous) après
 * avoir constaté le paiement hors plateforme. Les prix ne servent qu'à l'affichage.
 *
 * Trois choses s'achètent, séparément :
 *  1. une OFFRE (Starter, Business, Professional, Enterprise) : stockage actif, utilisateurs, fonctionnalités ;
 *  2. des LOTS D'UTILISATEURS, qui s'ajoutent aux utilisateurs de l'offre ;
 *  3. un abonnement D'ARCHIVE, un espace de stockage à part, qui ne compte pas dans le stockage de l'offre.
 *
 * Quand ce fichier change, augmentez PLAN_CONFIG_VERSION. Les abonnements déjà accordés gardent leurs
 * limites (copiées dans Subscription) : modifier une offre ne change pas, tout seul, ce que les
 * organisations ont obtenu.
 */
import type { PlanCode } from "@/server/generated/prisma/client";

export const PLAN_CONFIG_VERSION = 2;

/** Les prix sont en francs CFA (XOF). Le franc CFA n'a pas de centimes : ce sont des nombres entiers de francs. */
export const CURRENCY = "XOF";

/**
 * La période que couvre chaque prix ci-dessous. HYPOTHÈSE à confirmer : « par mois ». DocDoc ne facture rien ;
 * si la période change, c'est ici et dans l'affichage, pas dans le code métier.
 */
export const BILLING_PERIOD = "MONTH";

/**
 * Durée, en mois, de l'offre attribuée automatiquement à la création d'une organisation : au bout d'un mois, Starter expire et un SUPER_ADMIN
 * doit attribuer (ou renouveler) une offre. Les organisations déjà créées ne sont pas touchées.
 */
export const DEFAULT_PLAN_DURATION_MONTHS = 1;

/** Un abonnement qui se termine dans ce nombre de jours (ou moins) est signalé à tous les membres de l'organisation. */
export const SUBSCRIPTION_WARNING_DAYS = 7;

export const FEATURES = [
  "BASIC_SHARING",
  "TEMPORARY_LINKS",
  "PROTECTED_SHARING",
  "ACTIVITY_HISTORY",
  "ADVANCED_ACCESS_CONTROL",
  "STATISTICS",
  "TEAM_MANAGEMENT",
  /** Partager un fichier ou un dossier avec une AUTRE organisation (lecture seule, acceptée par ses administrateurs). Offre qui envoie : Business et au-dessus. */
  "EXTERNAL_SHARING",
] as const;
export type Feature = (typeof FEATURES)[number];

export function isFeature(value: string): value is Feature {
  return (FEATURES as readonly string[]).includes(value);
}

export const MIB = 1024 ** 2;
export const GIB = 1024 ** 3;

export interface PlanDefinition {
  name: string;
  /** En francs CFA ; null : sur devis. */
  price: number | null;
  /** En octets ; null : fixé organisation par organisation. */
  storageLimitBytes: number | null;
  /** null : fixé organisation par organisation. */
  maxUsers: number | null;
  features: readonly Feature[];
}

// « 100 Mo », « 20 Go », « 100 Go » sont comptés en Mio et Gio (1 Go = 1024 Mo).
export const PLANS: Record<PlanCode, PlanDefinition> = {
  STARTER: {
    name: "Starter",
    price: 3_000,
    storageLimitBytes: 100 * MIB,
    maxUsers: 2,
    features: ["BASIC_SHARING", "TEMPORARY_LINKS"],
  },
  BUSINESS: {
    name: "Business",
    price: 15_000,
    storageLimitBytes: 20 * GIB,
    maxUsers: 5,
    features: ["BASIC_SHARING", "TEMPORARY_LINKS", "PROTECTED_SHARING", "ACTIVITY_HISTORY", "EXTERNAL_SHARING"],
  },
  PROFESSIONAL: {
    name: "Professional",
    price: 50_000,
    storageLimitBytes: 100 * GIB,
    maxUsers: 15,
    features: ["BASIC_SHARING", "TEMPORARY_LINKS", "PROTECTED_SHARING", "ACTIVITY_HISTORY", "ADVANCED_ACCESS_CONTROL", "STATISTICS", "EXTERNAL_SHARING"],
  },
  ENTERPRISE: {
    name: "Enterprise",
    price: null,
    storageLimitBytes: null,
    maxUsers: null,
    // Par défaut tout est possible ; le SUPER_ADMIN peut retirer ou ajouter des fonctionnalités organisation par organisation.
    features: FEATURES,
  },
};

/** Le plan donné automatiquement à toute nouvelle organisation. */
export const DEFAULT_PLAN: PlanCode = "STARTER";

// ------------------------------------------------------------------ lots d'utilisateurs

export const SEAT_PACK_CODES = ["SEATS_5", "SEATS_20"] as const;
export type SeatPackCode = (typeof SEAT_PACK_CODES)[number];

export interface SeatPackDefinition {
  name: string;
  /** Le nombre d'utilisateurs ajoutés à ceux de l'offre. */
  seats: number;
  /** En francs CFA. */
  price: number;
}

/** Au-delà de ces lots, c'est sur devis (offre Enterprise ou limite personnalisée accordée par le SUPER_ADMIN). */
export const SEAT_PACKS: Record<SeatPackCode, SeatPackDefinition> = {
  SEATS_5: { name: "Lot de 5 utilisateurs", seats: 5, price: 5_000 },
  SEATS_20: { name: "Lot de 20 utilisateurs", seats: 20, price: 18_000 },
};

export function isSeatPackCode(value: string): value is SeatPackCode {
  return (SEAT_PACK_CODES as readonly string[]).includes(value);
}

// ------------------------------------------------------------------ archive

/**
 * L'archive est un espace de stockage SÉPARÉ de celui de l'offre, avec son propre abonnement. Un document
 * archivé quitte le stockage de l'offre (qu'il libère) et occupe l'espace d'archive.
 *
 * Seul le premier palier est défini pour l'instant : les paliers au-dessus de 500 Mo et leurs prix ne sont pas
 * encore décidés (price: null = non défini). Le SUPER_ADMIN peut accorder une taille d'archive libre, qui n'a
 * pas besoin d'être un palier de cette liste.
 */
export const ARCHIVE_TIER_CODES = ["ARCHIVE_500MB"] as const;
export type ArchiveTierCode = (typeof ARCHIVE_TIER_CODES)[number];

export interface ArchiveTierDefinition {
  name: string;
  storageLimitBytes: number;
  /** En francs CFA ; null : pas encore défini. */
  price: number | null;
}

export const ARCHIVE_TIERS: Record<ArchiveTierCode, ArchiveTierDefinition> = {
  ARCHIVE_500MB: { name: "Archive 500 Mo", storageLimitBytes: 500 * MIB, price: null },
};

export function isArchiveTierCode(value: string): value is ArchiveTierCode {
  return (ARCHIVE_TIER_CODES as readonly string[]).includes(value);
}
