import { ok, sessionRoute } from "@/server/http/define-route";
import { getOrganizationDetail, putArchive, requireSuperAdmin } from "@/server/modules/admin/admin.service";
import { adminOrganizationParamsSchema, archiveBodySchema } from "@/server/modules/admin/schemas";

/**
 * PUT /api/v1/admin/organizations/:id/archive : attribue ou modifie l'abonnement d'archive (un palier, ou une taille libre en octets) : un stockage séparé
 * de celui de l'offre. Réduire ou annuler ne supprime rien : les documents archivés restent téléchargeables, seul le nouvel archivage est bloqué.
 */
export const PUT = sessionRoute({
  params: adminOrganizationParamsSchema,
  body: archiveBodySchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "admin", key: auth.user.id, limit: 600, windowSeconds: 600 }],
  handler: async ({ auth, ip, params, body }) => {
    requireSuperAdmin(auth);
    await putArchive(auth, ip, params.id, body);
    return ok({ organization: await getOrganizationDetail(params.id) });
  },
});
