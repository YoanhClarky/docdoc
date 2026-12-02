import { ok, sessionRoute } from "@/server/http/define-route";
import { switchOrganization } from "@/server/modules/organizations/organization.service";
import { organizationParamsSchema } from "@/server/modules/organizations/schemas";

/** POST /api/v1/organizations/:id/switch : change l'organisation active de la session (membre seulement). */
export const POST = sessionRoute({
  params: organizationParamsSchema,
  requireVerifiedEmail: true,
  handler: async ({ auth, params }) => ok({ organization: await switchOrganization(auth, params.id) }),
});
