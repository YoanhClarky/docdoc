import { ok, sessionRoute } from "@/server/http/define-route";
import { deleteItems } from "@/server/modules/documents/items.service";
import { selectionSchema } from "@/server/modules/documents/schemas";
import { organizationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/**
 * POST /api/v1/organizations/:id/items/delete : supprime des fichiers et des dossiers AVEC leur contenu (POST et non DELETE : la sélection est dans le
 * corps). Un dossier exige `folders.manage` et `documents.manage` (il contient peut-être les fichiers d'autres personnes). Les fichiers sont
 * supprimés « logiquement » : leur place est rendue tout de suite, l'effacement sur S3 vient après la période de conservation.
 */
export const POST = sessionRoute({
  params: organizationParamsSchema,
  body: selectionSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "bulk-items", key: auth.user.id, limit: 120, windowSeconds: 600 }],
  handler: async ({ auth, params, body }) => ok({ deleted: await deleteItems(await requireMembership(auth, params.id), body) }),
});
