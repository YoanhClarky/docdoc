import { ok, sessionRoute } from "@/server/http/define-route";
import { revokeInvitation } from "@/server/modules/invitations/invitation.service";
import { invitationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/** DELETE /api/v1/organizations/:id/invitations/:invitationId : annule (révoque) une invitation en attente. */
export const DELETE = sessionRoute({
  params: invitationParamsSchema,
  requireVerifiedEmail: true,
  handler: async ({ auth, params }) => {
    await revokeInvitation(await requireMembership(auth, params.id), params.invitationId);
    return ok({ revoked: true });
  },
});
