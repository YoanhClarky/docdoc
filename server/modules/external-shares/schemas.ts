import { z } from "zod";

import { cleanName } from "@/server/lib/text";

/**
 * Ce que l'API des partages entre organisations accepte. Objets stricts : le client choisit la ressource (par l'adresse), le destinataire, la durée et
 * un mot ; jamais l'organisation qui partage, l'état, ni les droits accordés (toujours la lecture seule).
 */
export const MAX_EXTERNAL_SHARE_DAYS = 90;

const id = (label: string) => z.uuid(`Identifiant de ${label} invalide`);

export const externalShareParamsSchema = z.strictObject({ id: id("organisation"), shareId: id("partage") });
export const externalShareDocumentParamsSchema = z.strictObject({ id: id("organisation"), shareId: id("partage"), documentId: id("document") });

/** L'identifiant (slug) de l'organisation destinataire : lettres, chiffres et tirets, en minuscules. */
const organizationSlug = z
  .string()
  .transform((value) => value.trim().toLowerCase())
  .pipe(
    z
      .string()
      .min(2, "Indiquez l'identifiant de l'organisation destinataire")
      .max(80, "Identifiant trop long")
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Identifiant d'organisation invalide (lettres, chiffres et tirets)"),
  );

export const createExternalShareSchema = z.strictObject({
  recipientSlug: organizationSlug,
  /** La date de fin est OBLIGATOIRE : de 1 à 90 jours. */
  expiresInDays: z.number("La durée doit être un nombre de jours").int("La durée doit être un nombre entier de jours").min(1, "Au moins 1 jour").max(MAX_EXTERNAL_SHARE_DAYS, `${MAX_EXTERNAL_SHARE_DAYS} jours au plus`),
  message: z.string().transform(cleanName).pipe(z.string().max(300, "Le message ne peut pas dépasser 300 caractères")).optional(),
});

export const respondExternalShareSchema = z
  .strictObject({
    accept: z.boolean("accept doit valoir true ou false"),
    /** Qui, dans l'organisation, voit ce qui est accepté : les administrateurs seulement (défaut) ou tous les membres. Seulement avec `accept: true`. */
    audience: z.enum(["ADMINS", "ALL_MEMBERS"], { error: "audience : ADMINS ou ALL_MEMBERS" }).optional(),
  })
  .refine((value) => value.accept || value.audience === undefined, { message: "audience n'a de sens que pour une acceptation", path: ["audience"] });

export const listExternalSharesQuerySchema = z.strictObject({
  direction: z.enum(["sent", "received"], { error: "direction : sent ou received" }).default("received"),
});

export const externalContentQuerySchema = z.strictObject({ folderId: id("dossier").optional() });
