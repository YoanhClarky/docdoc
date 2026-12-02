import { ok, sessionRoute } from "@/server/http/define-route";
import { organizationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership, requirePermission } from "@/server/modules/permissions/authorization.service";
import { sharedWithMeQuerySchema } from "@/server/modules/shares/schemas";
import { listSharedWithMe } from "@/server/modules/shares/share.service";

/**
 * GET /api/v1/organizations/:id/shared-with-me : les documents que d'autres membres ont partagés avec moi. Recherche (`q`), tri (`sort` :
 * date, name, size ; `order`) et pagination (`page`, `pageSize`) comme la liste des documents. `items` : { share, document }.
 */
export const GET = sessionRoute({
  params: organizationParamsSchema,
  query: sharedWithMeQuerySchema,
  limits: ({ auth }) => [{ name: "list-shared", key: auth.user.id, limit: 600, windowSeconds: 600 }],
  handler: async ({ auth, params, query }) => {
    const membership = await requireMembership(auth, params.id);
    await requirePermission(membership, "documents.read");
    const { items, page, pageSize, total, totalPages } = await listSharedWithMe(membership, query);
    return ok({ items }, { meta: { page, pageSize, total, totalPages } });
  },
});
