import type { Prisma } from "@/server/generated/prisma/client";
import { can, type Membership } from "@/server/modules/permissions/authorization.service";

/**
 * Quels documents de l'organisation une personne a le droit de voir.
 *
 *  - Ceux qui gèrent les documents (OWNER, ADMIN : permission `documents.manage`) voient TOUS ceux de l'organisation.
 *  - Un membre simple voit les siens et ceux qu'on a PARTAGÉS avec lui. Sans cela, le partage ne servirait à rien : tout le monde
 *    verrait déjà tout.
 *
 * C'est la seule définition : la liste, le détail et le téléchargement l'ajoutent à leur condition (toujours dans un `AND`, jamais
 * en la mélangeant à un `OR` voisin). Un document hors de cette règle répond comme un document inexistant (404).
 */
export async function visibleDocumentsWhere(membership: Membership): Promise<Prisma.DocumentWhereInput> {
  if (await can(membership, "documents.manage")) return {};
  return { OR: [{ createdById: membership.userId }, { shares: { some: { recipientId: membership.userId } } }] };
}
