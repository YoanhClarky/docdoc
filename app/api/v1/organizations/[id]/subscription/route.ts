import { ok, sessionRoute } from "@/server/http/define-route";
import { errors } from "@/server/lib/errors";
import { organizationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership, requirePermission } from "@/server/modules/permissions/authorization.service";
import { getSubscriptionView } from "@/server/modules/plans/subscription.service";

/** GET /api/v1/organizations/:id/subscription : le plan, les limites et les places occupées. Les notes administratives ne sont jamais montrées. */
export const GET = sessionRoute({
  params: organizationParamsSchema,
  handler: async ({ auth, params }) => {
    const membership = await requireMembership(auth, params.id);
    await requirePermission(membership, "subscription.read");
    const subscription = await getSubscriptionView(membership.organizationId);
    if (!subscription) throw errors.notFound();
    return ok({ subscription });
  },
});
