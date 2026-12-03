import { ok, sessionRoute } from "@/server/http/define-route";
import { listExternalShares } from "@/server/modules/external-shares/external-share.service";
import { listExternalSharesQuerySchema } from "@/server/modules/external-shares/schemas";
import { organizationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/**
 * GET /api/v1/organizations/:id/external-shares?direction=sent|received : les partages avec d'autres organisations. `sent` : ceux que cette organisation a
 * proposés (réservé aux administrateurs). `received` : les administrateurs voient les demandes et tout ce qui a été accepté ; un simple membre voit seulement
 * ce qui a été accepté pour tous les membres, et encore valable.
 */
export const GET = sessionRoute({
  params: organizationParamsSchema,
  query: listExternalSharesQuerySchema,
  limits: ({ auth }) => [{ name: "external-share-list", key: auth.user.id, limit: 240, windowSeconds: 600 }],
  handler: async ({ auth, params, query }) => ok({ shares: await listExternalShares(await requireMembership(auth, params.id), query.direction) }),
});
