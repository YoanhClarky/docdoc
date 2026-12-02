import { ok, sessionRoute } from "@/server/http/define-route";
import { listSubscriptionHistory, requireSuperAdmin } from "@/server/modules/admin/admin.service";
import { adminOrganizationParamsSchema } from "@/server/modules/admin/schemas";

/** GET /api/v1/admin/organizations/:id/subscription-history : l'historique des changements (offre, lots, archive), du plus récent au plus ancien. */
export const GET = sessionRoute({
  params: adminOrganizationParamsSchema,
  limits: ({ auth }) => [{ name: "admin", key: auth.user.id, limit: 600, windowSeconds: 600 }],
  handler: async ({ auth, params }) => {
    requireSuperAdmin(auth);
    return ok({ history: await listSubscriptionHistory(params.id) });
  },
});
