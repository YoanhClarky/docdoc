import { ok, sessionRoute } from "@/server/http/define-route";
import { errors } from "@/server/lib/errors";
import { organizationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";
import { getSubscriptionSummary } from "@/server/modules/plans/subscription.service";

/**
 * GET /api/v1/organizations/:id/subscription/summary : l'état de l'abonnement et sa date de fin, pour TOUS les membres (aucune permission
 * particulière : être membre suffit). Ni l'offre, ni les limites, ni l'historique : voir `/subscription` et `/subscription/history`.
 */
export const GET = sessionRoute({
  params: organizationParamsSchema,
  handler: async ({ auth, params }) => {
    const membership = await requireMembership(auth, params.id);
    const summary = await getSubscriptionSummary(membership.organizationId);
    if (!summary) throw errors.notFound();
    return ok({ summary });
  },
});
