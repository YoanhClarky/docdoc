import { z } from "zod";

import { INVITABLE_ROLES } from "@/server/config/permissions";
import { cleanName } from "@/server/lib/text";
import { emailSchema } from "@/server/modules/auth/schemas";

/**
 * Ce que l'API des organisations accepte. Tous les objets sont stricts : une propriété inconnue
 * (`role` à la création d'une organisation, `tenantId`, `plan`, `storageLimit`, `permissions`,
 * `ownerId`...) est REFUSÉE. Le rôle d'un membre ne se change que par la route prévue pour cela, et
 * jamais vers OWNER.
 */
export const organizationNameSchema = z
  .string()
  .transform(cleanName)
  .pipe(z.string().min(2, "Le nom doit faire au moins 2 caractères").max(120, "Le nom ne peut pas dépasser 120 caractères"));

// Les « paramètres » d'une organisation : des clés courtes avec des valeurs simples, en nombre limité.
export const settingsSchema = z
  .record(z.string().min(1).max(50).regex(/^[A-Za-z][A-Za-z0-9_.-]*$/, "Nom de paramètre invalide"), z.union([z.string().max(200), z.number().finite(), z.boolean()]))
  .refine((settings) => Object.keys(settings).length <= 20, "20 paramètres au maximum");

export const organizationParamsSchema = z.strictObject({ id: z.uuid("Identifiant d'organisation invalide") });
export const memberParamsSchema = z.strictObject({ id: z.uuid("Identifiant d'organisation invalide"), memberId: z.uuid("Identifiant de membre invalide") });
export const invitationParamsSchema = z.strictObject({ id: z.uuid("Identifiant d'organisation invalide"), invitationId: z.uuid("Identifiant d'invitation invalide") });

export const createOrganizationSchema = z.strictObject({ name: organizationNameSchema, contactEmail: emailSchema.optional() });

export const updateOrganizationSchema = z
  .strictObject({ name: organizationNameSchema.optional(), contactEmail: emailSchema.optional(), settings: settingsSchema.optional() })
  .refine((value) => Object.keys(value).length > 0, "Aucune modification demandée");

export const updateMemberRoleSchema = z.strictObject({ role: z.enum(INVITABLE_ROLES, { error: "Rôle invalide : ADMIN ou MEMBER" }) });

export const createInvitationSchema = z.strictObject({ email: emailSchema, role: z.enum(INVITABLE_ROLES, { error: "Rôle invalide : ADMIN ou MEMBER" }) });
export const acceptInvitationSchema = z.strictObject({ token: z.string().trim().min(20, "Jeton invalide").max(100, "Jeton invalide") });
export const listInvitationsQuerySchema = z.strictObject({ status: z.enum(["PENDING", "ACCEPTED", "REVOKED", "EXPIRED"]).optional() });
