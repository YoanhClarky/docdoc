import { ok, sessionRoute } from "@/server/http/define-route";
import { removeMember, updateMemberRole } from "@/server/modules/organizations/member.service";
import { memberParamsSchema, updateMemberRoleSchema } from "@/server/modules/organizations/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/** PATCH /api/v1/organizations/:id/members/:memberId : change le rôle (ADMIN ou MEMBER). Réservé aux propriétaires. */
export const PATCH = sessionRoute({
  params: memberParamsSchema,
  body: updateMemberRoleSchema,
  requireVerifiedEmail: true,
  handler: async ({ auth, params, body }) => ok({ member: await updateMemberRole(await requireMembership(auth, params.id), params.memberId, body.role) }),
});

/** DELETE /api/v1/organizations/:id/members/:memberId : retire un membre. */
export const DELETE = sessionRoute({
  params: memberParamsSchema,
  requireVerifiedEmail: true,
  handler: async ({ auth, params }) => {
    await removeMember(await requireMembership(auth, params.id), params.memberId);
    return ok({ removed: true });
  },
});
