import { ok, sessionRoute } from "@/server/http/define-route";
import { listDocuments } from "@/server/modules/documents/document.service";
import { listDocumentsQuerySchema } from "@/server/modules/documents/schemas";
import { organizationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/**
 * GET /api/v1/organizations/:id/documents : les documents disponibles de l'organisation (jamais un envoi non finalisé).
 * Filtres : folderId (« root », un dossier, ou absent pour tous), archived (true : l'archive), q (recherche dans le nom).
 * Pagination par curseur : `meta.nextCursor` à repasser dans `cursor`.
 */
export const GET = sessionRoute({
  params: organizationParamsSchema,
  query: listDocumentsQuerySchema,
  limits: ({ auth }) => [{ name: "list-documents", key: auth.user.id, limit: 600, windowSeconds: 600 }],
  handler: async ({ auth, params, query }) => {
    const { documents, nextCursor } = await listDocuments(await requireMembership(auth, params.id), query);
    return ok({ documents }, { meta: { nextCursor } });
  },
});
