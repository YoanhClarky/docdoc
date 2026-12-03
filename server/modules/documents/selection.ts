import { MAX_BULK_DOCUMENTS } from "@/server/config/storage";
import type { Db, Tx } from "@/server/db/client";
import { AppError, errors } from "@/server/lib/errors";
import type { Membership } from "@/server/modules/permissions/authorization.service";

import { selectDocument, type DocumentRow } from "./document.service";
import { isDescendant, loadTree, subtreeIds, type FolderTree } from "./folder.service";
import { visibleDocumentsWhere } from "./visibility";

/**
 * Ce que l'utilisateur a coché (fichiers et dossiers), résolu en base et prêt à servir à toutes les opérations groupées
 * (déplacer, copier, supprimer, archive ZIP).
 *
 * Règles de sécurité :
 *  - chaque identifiant est cherché DANS l'organisation de l'utilisateur ; un seul identifiant inconnu, d'une autre organisation ou qu'il n'a pas
 *    le droit de voir fait échouer TOUTE l'opération avec la même réponse qu'un identifiant inexistant (on ne révèle pas lequel) ;
 *  - un fichier n'est jamais atteint sans passer par la règle de visibilité (privé tant qu'il n'est pas partagé), y compris quand il est
 *    dans un dossier choisi : choisir un dossier ne donne pas accès aux fichiers des autres membres ;
 *  - un fichier ou un dossier déjà couvert par un dossier choisi n'est pas compté deux fois.
 */
export interface LoadedSelection {
  tree: FolderTree;
  /** Les dossiers choisis, sans ceux déjà couverts par un autre dossier choisi. */
  roots: string[];
  /** Tous les dossiers concernés : les dossiers choisis et leurs sous-dossiers, du parent aux enfants. */
  folderIds: string[];
  /** Les fichiers choisis directement (sans ceux qui sont dans un dossier choisi). */
  direct: DocumentRow[];
  /** Les fichiers qui sont dans les dossiers choisis (ceux que la personne a le droit de voir, ou tous si `everything`). */
  nested: DocumentRow[];
}

export interface SelectionInput {
  documentIds: string[];
  folderIds: string[];
}

export function tooLarge(): AppError {
  return new AppError("INVALID_REQUEST", `Cette sélection contient trop de fichiers : ${MAX_BULK_DOCUMENTS} au plus par opération.`, 400, { details: { maxDocuments: MAX_BULK_DOCUMENTS } });
}

export async function loadSelection(
  db: Db | Tx,
  membership: Membership,
  input: SelectionInput,
  options: { /** Les fichiers des dossiers : ceux que la personne voit (défaut), ou TOUS (suppression d'un dossier par un gestionnaire). */ nested?: "visible" | "everything" } = {},
): Promise<LoadedSelection> {
  const organizationId = membership.organizationId;
  const tree = await loadTree(db, organizationId);
  for (const folderId of input.folderIds) if (!tree.has(folderId)) throw errors.folderNotFound();

  const roots = input.folderIds.filter((id) => !input.folderIds.some((other) => other !== id && isDescendant(tree, id, other)));
  const folderIds = subtreeIds(tree, roots);
  const visible = await visibleDocumentsWhere(membership);

  const chosen = input.documentIds.length === 0 ? [] : await db.document.findMany({ where: { id: { in: input.documentIds }, organizationId, status: "AVAILABLE", AND: [visible] }, select: selectDocument });
  if (chosen.length !== input.documentIds.length) throw errors.documentNotFound();
  const covered = new Set(folderIds);
  const direct = chosen.filter((row) => !(row.folderId && covered.has(row.folderId)));

  const nested =
    folderIds.length === 0
      ? []
      : await db.document.findMany({
          where: {
            organizationId,
            folderId: { in: folderIds },
            status: options.nested === "everything" ? { in: ["AVAILABLE", "PENDING"] } : "AVAILABLE",
            ...(options.nested === "everything" ? {} : { AND: [visible] }),
          },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: selectDocument,
        });

  if (direct.length + nested.length > MAX_BULK_DOCUMENTS) throw tooLarge();
  return { tree, roots, folderIds, direct, nested };
}
