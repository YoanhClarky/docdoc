import { z } from "zod";

import { MAX_DOCUMENT_BYTES } from "@/server/config/storage";
import { cleanName } from "@/server/lib/text";

/**
 * Ce que l'API des documents accepte. Tous les objets sont stricts : une propriété inconnue (`organizationId`, `storageKey`,
 * `status`, `sizeBytes` à la finalisation, `createdById`...) est REFUSÉE. Le client ne choisit jamais la clé S3, l'organisation,
 * l'état d'un document ni la taille finale : le serveur les déduit de ce qu'il a lui-même enregistré.
 */

/** Un nom de fichier ou de dossier : nettoyé, sans barre (c'est un nom, pas un chemin), jamais « . » ni « .. ». */
const itemName = (max: number) =>
  z
    .string()
    .transform(cleanName)
    .pipe(
      z
        .string()
        .min(1, "Le nom ne peut pas être vide")
        .max(max, `Le nom ne peut pas dépasser ${max} caractères`)
        .refine((name) => !/[\\/]/.test(name), "Le nom ne peut pas contenir de barre (/ ou \\)")
        .refine((name) => name !== "." && name !== "..", "Ce nom n'est pas valide"),
    );

export const documentNameSchema = itemName(255);
export const folderNameSchema = itemName(120);

/** « type/sous-type », sans paramètre (pas de « ; charset=... »), en minuscules. Ce que S3 recevra dans l'en-tête Content-Type. */
const contentTypeSchema = z
  .string()
  .transform((value) => value.trim().toLowerCase())
  .pipe(
    z
      .string()
      .max(127, "Type de contenu trop long")
      .regex(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/, "Type de contenu invalide (exemple : application/pdf)"),
  );

export const DEFAULT_CONTENT_TYPE = "application/octet-stream";

const id = (label: string) => z.uuid(`Identifiant de ${label} invalide`);

export const documentParamsSchema = z.strictObject({ id: id("organisation"), documentId: id("document") });
export const folderParamsSchema = z.strictObject({ id: id("organisation"), folderId: id("dossier") });

export const initiateUploadSchema = z.strictObject({
  name: documentNameSchema,
  /** La taille que le navigateur annonce, en octets. Elle réserve la place ; la taille réelle est vérifiée sur S3 à la finalisation. */
  size: z.number("La taille doit être un nombre").int("La taille doit être un nombre entier").min(1, "Le fichier est vide").max(MAX_DOCUMENT_BYTES, "Le fichier dépasse la taille maximale d'un document"),
  contentType: contentTypeSchema.default(DEFAULT_CONTENT_TYPE),
  folderId: id("dossier").nullish(),
});

export const completeUploadSchema = z.strictObject({ documentId: id("document") });

/** Le curseur de pagination est opaque pour le client ; sa forme est vérifiée par le service. */
const cursorSchema = z.string().min(1).max(120, "Curseur invalide");

export const listDocumentsQuerySchema = z.strictObject({
  /** « root » : la racine seulement ; un identifiant : ce dossier ; absent : tous les dossiers. */
  folderId: z.union([z.literal("root"), id("dossier")]).optional(),
  /** true : les documents de l'archive ; false (défaut) : ceux du stockage de l'offre. */
  archived: z
    .enum(["true", "false"], { error: "archived doit valoir true ou false" })
    .transform((value) => value === "true")
    .optional(),
  q: z.string().transform(cleanName).pipe(z.string().max(100, "Recherche trop longue")).optional(),
  cursor: cursorSchema.optional(),
  limit: z.coerce.number("limit doit être un nombre").int().min(1, "limit : 1 au minimum").max(100, "limit : 100 au maximum").default(50),
});

export const updateDocumentSchema = z
  .strictObject({ name: documentNameSchema.optional(), folderId: id("dossier").nullable().optional() })
  .refine((value) => Object.keys(value).length > 0, "Aucune modification demandée");

export const createFolderSchema = z.strictObject({ name: folderNameSchema, parentId: id("dossier").nullish() });

export const updateFolderSchema = z
  .strictObject({ name: folderNameSchema.optional(), parentId: id("dossier").nullable().optional() })
  .refine((value) => Object.keys(value).length > 0, "Aucune modification demandée");
