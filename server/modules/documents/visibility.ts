import { getDb, type Db, type Tx } from "@/server/db/client";
import type { Prisma } from "@/server/generated/prisma/client";
import { can, type Membership } from "@/server/modules/permissions/authorization.service";

import { loadTree, subtreeIds } from "./folder.service";

/**
 * Les dossiers auxquels une personne a accès PAR PARTAGE : les dossiers partagés avec elle et tous leurs sous-dossiers (le partage d'un dossier
 * descend dans son contenu, y compris dans ce qu'on y ajoutera plus tard). Vide si aucun dossier n'est partagé avec elle (une seule requête).
 */
export async function sharedFolderIds(membership: Membership, db: Db | Tx = getDb()): Promise<string[]> {
  const direct = await db.folderShare.findMany({ where: { organizationId: membership.organizationId, recipientId: membership.userId }, select: { folderId: true } });
  if (direct.length === 0) return [];
  return subtreeIds(await loadTree(db, membership.organizationId), direct.map((share) => share.folderId));
}

/**
 * Quels documents de l'organisation une personne a le droit de voir.
 *
 *  - Ceux qui gèrent les documents (OWNER, ADMIN : permission `documents.manage`) voient TOUS ceux de l'organisation.
 *  - Un membre simple voit : les siens ; ceux qu'on a PARTAGÉS avec lui un à un ; et tout ce qui est dans un DOSSIER partagé avec lui
 *    (sous-dossiers compris). Sans cela, le partage ne servirait à rien : tout le monde verrait déjà tout.
 *
 * C'est la seule définition : la liste, le détail, le téléchargement et les opérations groupées l'ajoutent à leur condition (toujours dans un
 * `AND`, jamais en la mélangeant à un `OR` voisin). Un document hors de cette règle répond comme un document inexistant (404).
 */
export async function visibleDocumentsWhere(membership: Membership): Promise<Prisma.DocumentWhereInput> {
  if (await can(membership, "documents.manage")) return {};
  const folders = await sharedFolderIds(membership);
  return {
    OR: [{ createdById: membership.userId }, { shares: { some: { recipientId: membership.userId } } }, ...(folders.length > 0 ? [{ folderId: { in: folders } }] : [])],
  };
}
