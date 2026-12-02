import { ok, sessionRoute } from "@/server/http/define-route";
import { listOrganizations, requireSuperAdmin } from "@/server/modules/admin/admin.service";
import { listAdminOrganizationsQuerySchema } from "@/server/modules/admin/schemas";

/** GET /api/v1/admin/organizations : toutes les organisations (recherche `q`, filtres `plan` et `status`, pagination). Jamais le contenu des documents. */
export const GET = sessionRoute({
  query: listAdminOrganizationsQuerySchema,
  limits: ({ auth }) => [{ name: "admin", key: auth.user.id, limit: 600, windowSeconds: 600 }],
  handler: async ({ auth, query }) => {
    requireSuperAdmin(auth);
    const { items, page, pageSize, total, totalPages } = await listOrganizations(query);
    return ok({ organizations: items }, { meta: { page, pageSize, total, totalPages } });
  },
});
