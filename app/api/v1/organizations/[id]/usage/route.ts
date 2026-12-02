import { ok, sessionRoute } from "@/server/http/define-route";
import { organizationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership, requirePermission } from "@/server/modules/permissions/authorization.service";
import { getUsageView } from "@/server/modules/storage/quota.service";

/**
 * GET /api/v1/organizations/:id/usage : le stockage de l'offre (limite, utilisé, réservé par les envois en cours, disponible), l'archive
 * (espace séparé) et le nombre de documents.
 */
export const GET = sessionRoute({
  params: organizationParamsSchema,
  handler: async ({ auth, params }) => {
    const membership = await requireMembership(auth, params.id);
    await requirePermission(membership, "subscription.read");
    return ok({ usage: await getUsageView(membership.organizationId) });
  },
});
