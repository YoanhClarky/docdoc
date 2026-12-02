import { ok, sessionRoute } from "@/server/http/define-route";
import { getDashboard, requireSuperAdmin } from "@/server/modules/admin/admin.service";

/** GET /api/v1/admin/dashboard : les chiffres de la plateforme (organisations, comptes, documents, stockage, répartition des offres). SUPER_ADMIN seulement. */
export const GET = sessionRoute({
  limits: ({ auth }) => [{ name: "admin", key: auth.user.id, limit: 600, windowSeconds: 600 }],
  handler: async ({ auth }) => {
    requireSuperAdmin(auth);
    return ok({ dashboard: await getDashboard() });
  },
});
