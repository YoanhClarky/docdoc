import { ok, sessionRoute } from "@/server/http/define-route";
import { assignPlan, getOrganizationDetail, requireSuperAdmin, updateSubscription } from "@/server/modules/admin/admin.service";
import { adminOrganizationParamsSchema, assignPlanBodySchema, updateSubscriptionBodySchema } from "@/server/modules/admin/schemas";

/**
 * POST /api/v1/admin/organizations/:id/subscription : attribue (ou change) l'offre après avoir constaté le paiement hors plateforme. Les limites
 * de l'offre sont copiées ; `storageLimitBytes`, `maxUsers` et `features` les personnalisent (obligatoires pour Enterprise). Rien n'est supprimé
 * en cas de rétrogradation.
 */
export const POST = sessionRoute({
  params: adminOrganizationParamsSchema,
  body: assignPlanBodySchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "admin", key: auth.user.id, limit: 600, windowSeconds: 600 }],
  handler: async ({ auth, ip, params, body }) => {
    requireSuperAdmin(auth);
    await assignPlan(auth, ip, params.id, body);
    return ok({ organization: await getOrganizationDetail(params.id) }, { status: 201 });
  },
});

/** PATCH /api/v1/admin/organizations/:id/subscription : statut (suspendre, réactiver, annuler), date de fin, limites personnalisées, notes internes. */
export const PATCH = sessionRoute({
  params: adminOrganizationParamsSchema,
  body: updateSubscriptionBodySchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "admin", key: auth.user.id, limit: 600, windowSeconds: 600 }],
  handler: async ({ auth, ip, params, body }) => {
    requireSuperAdmin(auth);
    await updateSubscription(auth, ip, params.id, body);
    return ok({ organization: await getOrganizationDetail(params.id) });
  },
});
