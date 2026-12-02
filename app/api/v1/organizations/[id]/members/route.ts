import { ok, sessionRoute } from "@/server/http/define-route";
import { listMembers } from "@/server/modules/organizations/member.service";
import { organizationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/** GET /api/v1/organizations/:id/members : les membres. Les adresses e-mail ne sont visibles que des OWNER et ADMIN. */
export const GET = sessionRoute({
  params: organizationParamsSchema,
  handler: async ({ auth, params }) => ok({ members: await listMembers(await requireMembership(auth, params.id)) }),
});
