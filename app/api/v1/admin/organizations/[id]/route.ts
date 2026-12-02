import { ok, sessionRoute } from "@/server/http/define-route";
import { getOrganizationDetail, requireSuperAdmin } from "@/server/modules/admin/admin.service";
import { adminOrganizationParamsSchema } from "@/server/modules/admin/schemas";

/** GET /api/v1/admin/organizations/:id : le détail d'une organisation : abonnement, lots, archive, usage, compteurs. Pas un nom de document. */
export const GET = sessionRoute({
  params: adminOrganizationParamsSchema,
  limits: ({ auth }) => [{ name: "admin", key: auth.user.id, limit: 600, windowSeconds: 600 }],
  handler: async ({ auth, params }) => {
    requireSuperAdmin(auth);
    return ok({ organization: await getOrganizationDetail(params.id) });
  },
});
