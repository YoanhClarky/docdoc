import { ok, sessionRoute } from "@/server/http/define-route";
import { copyItems } from "@/server/modules/documents/items.service";
import { transferItemsSchema } from "@/server/modules/documents/schemas";
import { organizationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/**
 * POST /api/v1/organizations/:id/items/copy : copie des fichiers et des dossiers (avec leur contenu visible) vers un dossier (`targetFolderId`,
 * null : la racine). La copie se fait chez S3. Les copies appartiennent à la personne qui copie et comptent dans le quota de l'offre (réservé d'un
 * coup : `STORAGE_QUOTA_EXCEEDED` si la place manque). Tout ou rien : si une copie échoue, la place est rendue et rien n'est créé.
 */
export const POST = sessionRoute({
  params: organizationParamsSchema,
  body: transferItemsSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "bulk-copy", key: auth.user.id, limit: 30, windowSeconds: 600 }],
  handler: async ({ auth, params, body }) => ok({ copied: await copyItems(await requireMembership(auth, params.id), body) }, { status: 201 }),
});
