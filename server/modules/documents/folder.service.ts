import { MAX_FOLDERS_PER_ORGANIZATION, MAX_FOLDER_DEPTH } from "@/server/config/storage";
import { getDb, type Db, type Tx } from "@/server/db/client";
import { AppError, errors } from "@/server/lib/errors";
import { recordActivity } from "@/server/modules/audit/activity.service";
import { assertOrganizationActive, requirePermission, type Membership } from "@/server/modules/permissions/authorization.service";

/**
 * Dossiers logiques. Ce sont des lignes de la base, pas des préfixes S3 : renommer ou déplacer un dossier ne touche
 * jamais à S3, et un dossier ne peut jamais « sortir » de son organisation (chaque lecture filtre sur l'organisation
 * de l'utilisateur, et le parent est vérifié dans cette même organisation).
 */
export interface FolderView {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const selectFolder = { id: true, name: true, parentId: true, createdAt: true, updatedAt: true } as const;

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "P2002";
}

const nameTaken = () => new AppError("NAME_ALREADY_USED", "Un dossier porte déjà ce nom à cet endroit.", 409);

/** Le dossier de CETTE organisation, ou 404. Un dossier d'une autre organisation répond exactement comme un dossier inexistant. */
export async function requireFolder(db: Db | Tx, organizationId: string, folderId: string): Promise<{ id: string; parentId: string | null; name: string }> {
  const folder = await db.folder.findFirst({ where: { id: folderId, organizationId }, select: { id: true, parentId: true, name: true } });
  if (!folder) throw errors.folderNotFound();
  return folder;
}

export type FolderTree = Map<string, { id: string; parentId: string | null; name: string }>;

/** Tous les dossiers de l'organisation, en mémoire (2 000 au plus) : le calcul de profondeur et de descendance y est trivial. */
export async function loadTree(db: Db | Tx, organizationId: string): Promise<FolderTree> {
  const rows = await db.folder.findMany({ where: { organizationId }, select: { id: true, parentId: true, name: true } });
  return new Map(rows.map((row) => [row.id, row]));
}

/** Les noms des dossiers de la racine jusqu'à celui-ci, lui compris (vide pour la racine). */
export function pathNames(tree: FolderTree, folderId: string | null): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  let cursor = folderId;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const folder = tree.get(cursor);
    if (!folder) break;
    names.unshift(folder.name);
    cursor = folder.parentId;
  }
  return names;
}

/** Ces dossiers et tous leurs sous-dossiers (identifiants), du parent aux enfants. */
export function subtreeIds(tree: FolderTree, rootIds: string[]): string[] {
  const children = new Map<string, string[]>();
  for (const folder of tree.values()) if (folder.parentId) children.set(folder.parentId, [...(children.get(folder.parentId) ?? []), folder.id]);
  const result: string[] = [];
  const seen = new Set<string>();
  const queue = [...rootIds];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (seen.has(id) || !tree.has(id)) continue;
    seen.add(id);
    result.push(id);
    queue.push(...(children.get(id) ?? []));
  }
  return result;
}

/** Le nombre de dossiers entre ce dossier et la racine, lui compris (un dossier à la racine : 1). */
export function depthOf(tree: FolderTree, folderId: string | null): number {
  let depth = 0;
  let cursor = folderId;
  const seen = new Set<string>();
  while (cursor) {
    if (seen.has(cursor)) throw new AppError("INTERNAL_SERVER_ERROR", "Arborescence de dossiers corrompue.", 500);
    seen.add(cursor);
    depth++;
    cursor = tree.get(cursor)?.parentId ?? null;
  }
  return depth;
}

/** La hauteur du sous-arbre d'un dossier : 1 s'il n'a pas d'enfant. */
export function heightOf(tree: FolderTree, folderId: string): number {
  const children = new Map<string, string[]>();
  for (const folder of tree.values()) {
    if (folder.parentId) children.set(folder.parentId, [...(children.get(folder.parentId) ?? []), folder.id]);
  }
  const walk = (id: string): number => 1 + Math.max(0, ...(children.get(id) ?? []).map(walk));
  return walk(folderId);
}

export function isDescendant(tree: FolderTree, candidateId: string, ancestorId: string): boolean {
  let cursor: string | null = candidateId;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    if (cursor === ancestorId) return true;
    seen.add(cursor);
    cursor = tree.get(cursor)?.parentId ?? null;
  }
  return false;
}

export interface ListedFolder extends FolderView {
  /** Avec combien de personnes ce dossier est partagé directement (jamais lesquelles : seuls les administrateurs le savent). */
  shareCount: number;
  /** Vrai si ce dossier, ou un dossier qui le contient, est partagé AVEC la personne qui demande (elle en voit donc le contenu). */
  sharedWithMe: boolean;
}

/**
 * Tous les dossiers de l'organisation, visibles de tous les membres (ce sont la structure de l'organisation) : leurs noms, jamais le contenu des
 * fichiers qu'on ne voit pas. `shareCount` et `sharedWithMe` permettent à l'écran de montrer qu'un dossier est partagé, pour que personne n'y
 * dépose un fichier privé sans le savoir.
 */
export async function listFolders(membership: Membership): Promise<ListedFolder[]> {
  await requirePermission(membership, "documents.read");
  const db = getDb();
  const organizationId = membership.organizationId;
  const rows = await db.folder.findMany({ where: { organizationId }, orderBy: [{ name: "asc" }, { id: "asc" }], select: selectFolder });
  const counts = await db.folderShare.groupBy({ by: ["folderId"], where: { organizationId }, _count: { _all: true } });
  const mine = await db.folderShare.findMany({ where: { organizationId, recipientId: membership.userId }, select: { folderId: true } });
  const tree: FolderTree = new Map(rows.map((row) => [row.id, { id: row.id, parentId: row.parentId, name: row.name }]));
  const reachable = new Set(subtreeIds(tree, mine.map((share) => share.folderId)));
  const countOf = new Map(counts.map((entry) => [entry.folderId, entry._count._all]));
  return rows.map((row) => ({ ...row, shareCount: countOf.get(row.id) ?? 0, sharedWithMe: reachable.has(row.id) }));
}

export async function createFolder(membership: Membership, input: { name: string; parentId?: string | null }): Promise<FolderView> {
  await requirePermission(membership, "folders.manage");
  assertOrganizationActive(membership);
  const db = getDb();
  const parentId = input.parentId ?? null;

  try {
    return await db.$transaction(async (tx) => {
      if (parentId) await requireFolder(tx, membership.organizationId, parentId);
      const tree = await loadTree(tx, membership.organizationId);
      if (tree.size >= MAX_FOLDERS_PER_ORGANIZATION) {
        throw new AppError("INVALID_REQUEST", `Une organisation ne peut pas avoir plus de ${MAX_FOLDERS_PER_ORGANIZATION} dossiers.`, 400);
      }
      if (depthOf(tree, parentId) + 1 > MAX_FOLDER_DEPTH) {
        throw new AppError("INVALID_REQUEST", `Les dossiers ne peuvent pas être imbriqués sur plus de ${MAX_FOLDER_DEPTH} niveaux.`, 400);
      }
      const folder = await tx.folder.create({ data: { organizationId: membership.organizationId, parentId, name: input.name, createdById: membership.userId }, select: selectFolder });
      await recordActivity(tx, { action: "folder.created", organizationId: membership.organizationId, actorUserId: membership.userId, resourceType: "folder", resourceId: folder.id, metadata: { name: folder.name } });
      return folder;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw nameTaken();
    throw error;
  }
}

export async function updateFolder(membership: Membership, folderId: string, input: { name?: string; parentId?: string | null }): Promise<FolderView> {
  await requirePermission(membership, "folders.manage");
  assertOrganizationActive(membership);
  const db = getDb();

  try {
    return await db.$transaction(async (tx) => {
      const current = await requireFolder(tx, membership.organizationId, folderId);
      const moving = input.parentId !== undefined && input.parentId !== current.parentId;

      if (moving) {
        const newParentId = input.parentId ?? null;
        if (newParentId) await requireFolder(tx, membership.organizationId, newParentId);
        const tree = await loadTree(tx, membership.organizationId);
        if (newParentId && isDescendant(tree, newParentId, folderId)) {
          throw new AppError("INVALID_REQUEST", "Un dossier ne peut pas être déplacé dans lui-même ni dans l'un de ses sous-dossiers.", 400);
        }
        if (depthOf(tree, newParentId) + heightOf(tree, folderId) > MAX_FOLDER_DEPTH) {
          throw new AppError("INVALID_REQUEST", `Les dossiers ne peuvent pas être imbriqués sur plus de ${MAX_FOLDER_DEPTH} niveaux.`, 400);
        }
      }

      const folder = await tx.folder.update({
        where: { id: folderId },
        data: { ...(input.name !== undefined && { name: input.name }), ...(moving && { parentId: input.parentId ?? null }) },
        select: selectFolder,
      });
      if (input.name !== undefined && input.name !== current.name) {
        await recordActivity(tx, { action: "folder.renamed", organizationId: membership.organizationId, actorUserId: membership.userId, resourceType: "folder", resourceId: folderId, metadata: { from: current.name, to: input.name } });
      }
      if (moving) {
        await recordActivity(tx, { action: "folder.moved", organizationId: membership.organizationId, actorUserId: membership.userId, resourceType: "folder", resourceId: folderId, metadata: { name: folder.name } });
      }
      return folder;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw nameTaken();
    throw error;
  }
}

/** Supprime un dossier VIDE. Les documents qu'il contient ne sont jamais supprimés avec lui : on refuse tant qu'il n'est pas vide. */
export async function deleteFolder(membership: Membership, folderId: string): Promise<void> {
  await requirePermission(membership, "folders.manage");
  assertOrganizationActive(membership);
  await getDb().$transaction(async (tx) => {
    const folder = await requireFolder(tx, membership.organizationId, folderId);
    const children = await tx.folder.count({ where: { organizationId: membership.organizationId, parentId: folderId } });
    const documents = await tx.document.count({ where: { organizationId: membership.organizationId, folderId, status: { in: ["PENDING", "AVAILABLE"] } } });
    if (children > 0 || documents > 0) {
      throw new AppError("FOLDER_NOT_EMPTY", "Ce dossier n'est pas vide : déplacez ou supprimez d'abord son contenu.", 409, { details: { folders: children, documents } });
    }
    // Les documents supprimés (en attente d'effacement sur S3) ne retiennent pas le dossier.
    await tx.document.updateMany({ where: { organizationId: membership.organizationId, folderId, status: "DELETED" }, data: { folderId: null } });
    await tx.folder.delete({ where: { id: folderId } });
    await recordActivity(tx, { action: "folder.deleted", organizationId: membership.organizationId, actorUserId: membership.userId, resourceType: "folder", resourceId: folderId, metadata: { name: folder.name } });
  });
}
