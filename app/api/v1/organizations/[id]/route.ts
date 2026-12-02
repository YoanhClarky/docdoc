import { ok, sessionRoute } from "@/server/http/define-route";
import { getOrganization, updateOrganization } from "@/server/modules/organizations/organization.service";
import { organizationParamsSchema, updateOrganizationSchema } from "@/server/modules/organizations/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/** GET /api/v1/organizations/:id : une organisation dont on est membre. Sinon 404, comme si elle n'existait pas. */
export const GET = sessionRoute({
  params: organizationParamsSchema,
  handler: async ({ auth, params }) => ok({ organization: await getOrganization(await requireMembership(auth, params.id)) }),
});

/** PATCH /api/v1/organizations/:id : nom, contact, paramètres. Réservé aux propriétaires. Le slug ne change pas. */
export const PATCH = sessionRoute({
  params: organizationParamsSchema,
  body: updateOrganizationSchema,
  requireVerifiedEmail: true,
  handler: async ({ auth, params, body }) => ok({ organization: await updateOrganization(await requireMembership(auth, params.id), body) }),
});
