import { ok, sessionRoute } from "@/server/http/define-route";
import { organizationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership, requirePermission } from "@/server/modules/permissions/authorization.service";
import { listOrganizationHistory } from "@/server/modules/plans/subscription.service";

/**
 * GET /api/v1/organizations/:id/subscription/history : les changements de l'abonnement (offre, lots d'utilisateurs, archive), du plus récent au
 * plus ancien, pour le propriétaire et les administrateurs. Jamais le motif ni la personne qui a fait le changement : ils restent internes.
 */
export const GET = sessionRoute({
  params: organizationParamsSchema,
  handler: async ({ auth, params }) => {
    const membership = await requireMembership(auth, params.id);
    await requirePermission(membership, "subscription.read");
    return ok({ history: await listOrganizationHistory(membership.organizationId) });
  },
});
