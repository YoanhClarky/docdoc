import { ok, sessionRoute } from "@/server/http/define-route";
import { moveItems } from "@/server/modules/documents/items.service";
import { transferItemsSchema } from "@/server/modules/documents/schemas";
import { organizationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/**
 * POST /api/v1/organizations/:id/items/move : déplace des fichiers et des dossiers vers un dossier (`targetFolderId`, null : la racine). Tout ou
 * rien : si un seul élément est refusé (droit, nom de dossier déjà pris, boucle, profondeur), rien ne bouge. Les dossiers exigent `folders.manage` ;
 * un fichier n'est déplaçable que par son auteur ou par ceux qui gèrent les documents.
 */
export const POST = sessionRoute({
  params: organizationParamsSchema,
  body: transferItemsSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "bulk-items", key: auth.user.id, limit: 120, windowSeconds: 600 }],
  handler: async ({ auth, params, body }) => ok({ moved: await moveItems(await requireMembership(auth, params.id), body) }),
});
