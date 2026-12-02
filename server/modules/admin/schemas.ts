import { z } from "zod";

import { ARCHIVE_TIER_CODES, FEATURES, PLANS, SEAT_PACK_CODES } from "@/server/config/plans";
import { cleanName } from "@/server/lib/text";

/**
 * Ce que l'API d'administration accepte. Objets stricts : une propriété inconnue est refusée. Les tailles sont en OCTETS (nombres entiers).
 * `endsAt: null` retire la date de fin ; absent, la date actuelle ne change pas.
 */
const id = (label: string) => z.uuid(`Identifiant de ${label} invalide`);
const PLAN_CODES = Object.keys(PLANS) as [keyof typeof PLANS, ...Array<keyof typeof PLANS>];

const bytes = z.number("Une taille en octets est attendue").int("Un nombre entier est attendu").min(0, "La taille ne peut pas être négative").max(Number.MAX_SAFE_INTEGER, "Taille trop grande");
const users = z.number("Un nombre d'utilisateurs est attendu").int("Un nombre entier est attendu").min(1, "Au moins 1 utilisateur").max(100_000, "100 000 utilisateurs au plus");
const features = z
  .array(z.enum(FEATURES, { error: `Fonctionnalité inconnue (${FEATURES.join(", ")})` }))
  .max(FEATURES.length)
  .transform((list) => [...new Set(list)]);
const endsAt = z.iso
  .datetime({ offset: true, error: "La date de fin doit être une date ISO 8601" })
  .nullable()
  .transform((value) => (value === null ? null : new Date(value)));
const notes = z.string().transform(cleanName).pipe(z.string().max(1000, "Notes : 1 000 caractères au plus"));
const reason = z.string().transform(cleanName).pipe(z.string().max(300, "Motif : 300 caractères au plus"));
const page = z.coerce.number("page doit être un nombre").int("page doit être un entier").min(1, "page : 1 au minimum").max(100_000, "page trop grande").default(1);
const pageSize = z.coerce.number("pageSize doit être un nombre").int("pageSize doit être un entier").min(1, "pageSize : 1 au minimum").max(100, "pageSize : 100 au maximum").default(25);

export const adminOrganizationParamsSchema = z.strictObject({ id: id("organisation") });
export const adminSeatPackParamsSchema = z.strictObject({ id: id("organisation"), grantId: id("lot") });

export const listAdminOrganizationsQuerySchema = z.strictObject({
  q: z.string().transform(cleanName).pipe(z.string().max(100, "Recherche trop longue")).optional(),
  plan: z.enum(PLAN_CODES, { error: `plan : ${PLAN_CODES.join(", ")}` }).optional(),
  status: z.enum(["ACTIVE", "SUSPENDED"], { error: "status : ACTIVE ou SUSPENDED" }).optional(),
  page,
  pageSize,
});

export const listAdminUsersQuerySchema = z.strictObject({ q: z.string().transform(cleanName).pipe(z.string().max(100, "Recherche trop longue")).optional(), page, pageSize });
export const listAuditLogsQuerySchema = z.strictObject({ action: z.string().trim().min(1).max(64).optional(), page, pageSize });

export const organizationStatusBodySchema = z.strictObject({ status: z.enum(["ACTIVE", "SUSPENDED"], { error: "status : ACTIVE ou SUSPENDED" }), reason: reason.optional() });

export const assignPlanBodySchema = z.strictObject({
  planCode: z.enum(PLAN_CODES, { error: `planCode : ${PLAN_CODES.join(", ")}` }),
  endsAt: endsAt.optional(),
  storageLimitBytes: bytes.optional(),
  maxUsers: users.optional(),
  features: features.optional(),
  notes: notes.optional(),
  reason: reason.optional(),
});

export const updateSubscriptionBodySchema = z
  .strictObject({
    status: z.enum(["ACTIVE", "SUSPENDED", "CANCELLED"], { error: "status : ACTIVE, SUSPENDED ou CANCELLED" }).optional(),
    endsAt: endsAt.optional(),
    storageLimitBytes: bytes.optional(),
    maxUsers: users.optional(),
    features: features.optional(),
    notes: notes.optional(),
    reason: reason.optional(),
  })
  .refine((value) => Object.keys(value).filter((key) => key !== "reason").length > 0, "Aucune modification demandée");

export const seatPackBodySchema = z.strictObject({ packCode: z.enum(SEAT_PACK_CODES, { error: `packCode : ${SEAT_PACK_CODES.join(", ")}` }), endsAt: endsAt.optional(), notes: notes.optional() });

export const archiveBodySchema = z
  .strictObject({
    tierCode: z.enum(ARCHIVE_TIER_CODES, { error: `tierCode : ${ARCHIVE_TIER_CODES.join(", ")}` }).optional(),
    storageLimitBytes: bytes.optional(),
    status: z.enum(["ACTIVE", "SUSPENDED", "CANCELLED"], { error: "status : ACTIVE, SUSPENDED ou CANCELLED" }).optional(),
    endsAt: endsAt.optional(),
    notes: notes.optional(),
  })
  .refine((value) => value.tierCode !== undefined || value.storageLimitBytes !== undefined, "Indiquez un palier d'archive ou une taille");
