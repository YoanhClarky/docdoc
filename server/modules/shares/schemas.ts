import { z } from "zod";

import { cleanName } from "@/server/lib/text";

import { MAX_RECIPIENTS_PER_SHARE } from "./share.service";

/**
 * Ce que l'API des partages et des notifications accepte. Objets stricts : le client choisit les destinataires et un mot, jamais
 * l'organisation, l'auteur du partage ni les droits accordés.
 */
const id = (label: string) => z.uuid(`Identifiant de ${label} invalide`);

export const shareParamsSchema = z.strictObject({ id: id("organisation"), documentId: id("document") });
export const shareItemParamsSchema = z.strictObject({ id: id("organisation"), documentId: id("document"), shareId: id("partage") });

export const folderShareItemParamsSchema = z.strictObject({ id: id("organisation"), folderId: id("dossier"), shareId: id("partage") });

export const shareDocumentSchema = z.strictObject({
  recipientIds: z.array(id("destinataire")).min(1, "Choisissez au moins un destinataire").max(MAX_RECIPIENTS_PER_SHARE, `${MAX_RECIPIENTS_PER_SHARE} destinataires au plus à la fois`),
  /** Un mot facultatif, montré dans la notification. */
  message: z.string().transform(cleanName).pipe(z.string().max(300, "Le message ne peut pas dépasser 300 caractères")).optional(),
});

const page = z.coerce.number("page doit être un nombre").int("page doit être un entier").min(1, "page : 1 au minimum").max(100_000, "page trop grande").default(1);

export const sharedWithMeQuerySchema = z.strictObject({
  q: z.string().transform(cleanName).pipe(z.string().max(100, "Recherche trop longue")).optional(),
  sort: z.enum(["date", "name", "size"], { error: "sort : date, name, size" }).default("date"),
  order: z.enum(["asc", "desc"], { error: "order : asc ou desc" }).default("desc"),
  page,
  pageSize: z.coerce.number("pageSize doit être un nombre").int("pageSize doit être un entier").min(1, "pageSize : 1 au minimum").max(100, "pageSize : 100 au maximum").default(25),
});

export const notificationsQuerySchema = z.strictObject({
  unread: z
    .enum(["true", "false"], { error: "unread doit valoir true ou false" })
    .transform((value) => value === "true")
    .optional(),
  page,
  pageSize: z.coerce.number("pageSize doit être un nombre").int("pageSize doit être un entier").min(1, "pageSize : 1 au minimum").max(50, "pageSize : 50 au maximum").default(10),
});

export const notificationParamsSchema = z.strictObject({ id: id("notification") });

/** Partager un dossier : les mêmes champs que pour un document (destinataires et un mot facultatif). */
export const shareFolderSchema = shareDocumentSchema;
