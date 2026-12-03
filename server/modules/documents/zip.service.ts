import { MAX_CONCURRENT_ZIPS_PER_USER, MAX_ZIP_BYTES, MAX_ZIP_FILES, ZIP_TICKET_SECONDS } from "@/server/config/storage";
import { getDb } from "@/server/db/client";
import { AppError, errors } from "@/server/lib/errors";
import { recordActivity } from "@/server/modules/audit/activity.service";
import { assertOrganizationActive, requirePermission, type Membership } from "@/server/modules/permissions/authorization.service";
import { getObjectStorage } from "@/server/modules/storage/object-storage";

import { keyOf } from "./document.service";
import { isDescendant, pathNames } from "./folder.service";
import { loadSelection, type LoadedSelection, type SelectionInput } from "./selection";
import { buildEntryPaths, createZipStream, safeSegment, type ZipEntry } from "./zip";

/**
 * Le téléchargement groupé (ZIP) en deux temps, pour que le navigateur reçoive un gros fichier en flux et non par une requête JSON qu'il
 * garderait en entier en mémoire :
 *
 *  1. `createZipTicket` (POST, avec la sélection) vérifie tout et donne un BILLET : aléatoire, lié à la personne ET à l'organisation, à usage
 *     unique, valable deux minutes ;
 *  2. `openZip` (GET du billet) consomme le billet, REVÉRIFIE ce que la personne a le droit de voir à cet instant (un fichier supprimé ou une
 *     visibilité retirée entre-temps n'entre pas dans l'archive) et renvoie le flux.
 *
 * L'archive est plafonnée (nombre de fichiers, taille totale), et une même personne ne peut en recevoir que quelques-unes à la fois.
 */

interface Planned {
  entries: ZipEntry[];
  files: number;
  bytes: number;
  filename: string;
}

function plan(selection: LoadedSelection, now: Date): Planned {
  const { tree, roots } = selection;
  const items: Array<{ row: (typeof selection.direct)[number]; folders: string[] }> = selection.direct.map((row) => ({ row, folders: [] }));
  for (const row of selection.nested) {
    const root = roots.find((candidate) => candidate === row.folderId || isDescendant(tree, row.folderId!, candidate));
    if (!root) continue;
    // Le chemin dans l'archive commence au dossier choisi (lui compris), pas à la racine de l'organisation.
    items.push({ row, folders: pathNames(tree, row.folderId).slice(pathNames(tree, root).length - 1) });
  }
  const files = items.length;
  const bytes = items.reduce((sum, item) => sum + Number(item.row.sizeBytes), 0);
  if (files === 0) throw new AppError("INVALID_REQUEST", "Il n'y a aucun fichier à télécharger dans cette sélection (les dossiers vides ne sont pas inclus).", 400);
  if (files > MAX_ZIP_FILES || bytes > MAX_ZIP_BYTES) {
    throw new AppError("ARCHIVE_TOO_LARGE", "Cette sélection est trop volumineuse pour une seule archive. Téléchargez-la en plusieurs fois.", 413, { details: { files, bytes, maxFiles: MAX_ZIP_FILES, maxBytes: MAX_ZIP_BYTES } });
  }
  const paths = buildEntryPaths(items.map((item) => ({ folders: item.folders, name: item.row.name })));
  const entries: ZipEntry[] = items.map((item, index) => ({ path: paths[index]!, key: keyOf(item.row), sizeBytes: Number(item.row.sizeBytes), modifiedAt: item.row.createdAt }));
  const onlyOneFolder = roots.length === 1 && selection.direct.length === 0;
  const filename = onlyOneFolder ? `${safeSegment(tree.get(roots[0]!)!.name)}.zip` : `DocDoc-${now.toISOString().slice(0, 10)}.zip`;
  return { entries, files, bytes, filename };
}

export interface ZipTicket {
  id: string;
  expiresAt: Date;
  files: number;
  bytes: number;
  filename: string;
}

export async function createZipTicket(membership: Membership, input: SelectionInput, now = new Date()): Promise<ZipTicket> {
  await requirePermission(membership, "documents.download");
  assertOrganizationActive(membership);
  const db = getDb();
  const selection = await loadSelection(db, membership, input);
  const planned = plan(selection, now); // refuse tout de suite une sélection vide ou trop grosse, avant d'émettre un billet
  const expiresAt = new Date(now.getTime() + ZIP_TICKET_SECONDS * 1000);
  const ticket = await db.downloadTicket.create({
    data: { organizationId: membership.organizationId, userId: membership.userId, documentIds: input.documentIds, folderIds: input.folderIds, expiresAt },
    select: { id: true },
  });
  return { id: ticket.id, expiresAt, files: planned.files, bytes: planned.bytes, filename: planned.filename };
}

// Les archives en cours par personne (dates de début). Les anciennes entrées expirent d'elles-mêmes : un flux jamais lu ne bloque personne.
const active = new Map<string, number[]>();
const ACTIVE_FOR_MS = 30 * 60_000;

function acquire(userId: string, now: number): () => void {
  const running = (active.get(userId) ?? []).filter((startedAt) => now - startedAt < ACTIVE_FOR_MS);
  if (running.length >= MAX_CONCURRENT_ZIPS_PER_USER) throw errors.rateLimited(10);
  running.push(now);
  active.set(userId, running);
  return () => {
    const current = active.get(userId) ?? [];
    const index = current.indexOf(now);
    if (index >= 0) current.splice(index, 1);
    if (current.length === 0) active.delete(userId);
  };
}

/** Consomme le billet et ouvre le flux de l'archive. Un billet inconnu, déjà utilisé, expiré ou d'une autre personne répond pareil : 404. */
export async function openZip(membership: Membership, ticketId: string, now = new Date()): Promise<{ stream: ReadableStream<Uint8Array>; filename: string }> {
  await requirePermission(membership, "documents.download");
  assertOrganizationActive(membership);
  const db = getDb();
  const release = acquire(membership.userId, now.getTime());
  try {
    const claimed = await db.downloadTicket.updateMany({
      where: { id: ticketId, organizationId: membership.organizationId, userId: membership.userId, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (claimed.count === 0) throw errors.notFound();
    const ticket = await db.downloadTicket.findUniqueOrThrow({ where: { id: ticketId }, select: { documentIds: true, folderIds: true } });

    const selection = await loadSelection(db, membership, { documentIds: ticket.documentIds, folderIds: ticket.folderIds });
    const planned = plan(selection, now);
    const storage = getObjectStorage();
    await recordActivity(db, { action: "document.zip_downloaded", organizationId: membership.organizationId, actorUserId: membership.userId, resourceType: "organization", resourceId: membership.organizationId, metadata: { files: planned.files, bytes: planned.bytes } });
    const stream = createZipStream(planned.entries, storage, { maxBytes: MAX_ZIP_BYTES, onClose: release });
    return { stream, filename: planned.filename };
  } catch (error) {
    release();
    throw error;
  }
}
