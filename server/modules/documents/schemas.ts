import { z } from "zod";

import { DOCUMENT_KINDS } from "@/lib/document-kinds";
import { MAX_DOCUMENT_BYTES, MAX_SELECTION_DOCUMENTS, MAX_SELECTION_FOLDERS } from "@/server/config/storage";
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

export const SORT_FIELDS = ["date", "name", "size"] as const;
export const MAX_PAGE_SIZE = 100;

/** Une date et heure ISO 8601 (« 2026-12-02T00:00:00.000Z »), avec ou sans décalage horaire. */
const instant = (label: string) => z.iso.datetime({ offset: true, error: `${label} doit être une date ISO 8601` });

export const listDocumentsQuerySchema = z
  .strictObject({
    /** « root » : la racine seulement ; un identifiant : ce dossier ; absent : tous les dossiers. */
    folderId: z.union([z.literal("root"), id("dossier")]).optional(),
    /** true : les documents de l'archive ; false (défaut) : ceux du stockage de l'offre. */
    archived: z
      .enum(["true", "false"], { error: "archived doit valoir true ou false" })
      .transform((value) => value === "true")
      .optional(),
    /** Recherche dans le nom (sans tenir compte de la casse). */
    q: z.string().transform(cleanName).pipe(z.string().max(100, "Recherche trop longue")).optional(),
    /** Filtre par type de fichier : pdf, image, video, audio, spreadsheet, document, text, archive, other. */
    kind: z.enum(DOCUMENT_KINDS, { error: `kind : ${DOCUMENT_KINDS.join(", ")}` }).optional(),
    /** Filtre par auteur de l'envoi. Un identifiant qui n'est pas celui d'un membre de l'organisation ne renvoie simplement rien. */
    uploadedBy: id("utilisateur").optional(),
    /** Documents ajoutés à partir de cet instant (inclus) et jusqu'à celui-ci (inclus). */
    from: instant("from").optional(),
    to: instant("to").optional(),
    sort: z.enum(SORT_FIELDS, { error: `sort : ${SORT_FIELDS.join(", ")}` }).default("date"),
    order: z.enum(["asc", "desc"], { error: "order : asc ou desc" }).default("desc"),
    /** Numéro de la page, à partir de 1. */
    page: z.coerce.number("page doit être un nombre").int("page doit être un entier").min(1, "page : 1 au minimum").max(100_000, "page trop grande").default(1),
    pageSize: z.coerce.number("pageSize doit être un nombre").int("pageSize doit être un entier").min(1, "pageSize : 1 au minimum").max(MAX_PAGE_SIZE, `pageSize : ${MAX_PAGE_SIZE} au maximum`).default(25),
  })
  .refine((query) => !query.from || !query.to || new Date(query.from) <= new Date(query.to), { message: "from doit précéder to", path: ["from"] });

export const updateDocumentSchema = z
  .strictObject({ name: documentNameSchema.optional(), folderId: id("dossier").nullable().optional() })
  .refine((value) => Object.keys(value).length > 0, "Aucune modification demandée");

export const createFolderSchema = z.strictObject({ name: folderNameSchema, parentId: id("dossier").nullish() });

export const updateFolderSchema = z
  .strictObject({ name: folderNameSchema.optional(), parentId: id("dossier").nullable().optional() })
  .refine((value) => Object.keys(value).length > 0, "Aucune modification demandée");

// ------------------------------------------------------------------ opérations groupées

const idList = (label: string, max: number) =>
  z
    .array(id(label), { error: `Une liste d'identifiants de ${label} est attendue` })
    .max(max, `${max} ${label}s au plus par opération`)
    .default([])
    .transform((list) => [...new Set(list)]);

const selectionShape = { documentIds: idList("document", MAX_SELECTION_DOCUMENTS), folderIds: idList("dossier", MAX_SELECTION_FOLDERS) };
const notEmpty = (value: { documentIds: string[]; folderIds: string[] }) => value.documentIds.length + value.folderIds.length > 0;
const EMPTY_SELECTION = "Choisissez au moins un fichier ou un dossier";

/** Ce qui est coché : des fichiers et des dossiers (un dossier désigne tout son contenu). */
export const selectionSchema = z.strictObject(selectionShape).refine(notEmpty, EMPTY_SELECTION);

/** Archiver ou restaurer des fichiers : des fichiers seulement (un dossier ne s'archive pas). */
export const documentSelectionSchema = z
  .strictObject({ documentIds: selectionShape.documentIds })
  .refine((value) => value.documentIds.length > 0, "Choisissez au moins un fichier");

/** Déplacer ou copier une sélection vers un dossier (null : la racine). */
export const transferItemsSchema = z.strictObject({ ...selectionShape, targetFolderId: id("dossier").nullable() }).refine(notEmpty, EMPTY_SELECTION);

export const downloadTicketParamsSchema = z.strictObject({ id: id("organisation"), ticketId: id("téléchargement") });
