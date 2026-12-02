import { ok, sessionRoute } from "@/server/http/define-route";
import { getCurrentUser } from "@/server/modules/auth/auth.service";
import { resendInvitation } from "@/server/modules/invitations/invitation.service";
import { invitationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/** POST /api/v1/organizations/:id/invitations/:invitationId/resend : renvoie l'invitation avec un nouveau lien (l'ancien est invalidé). */
export const POST = sessionRoute({
  params: invitationParamsSchema,
  requireVerifiedEmail: true,
  handler: async ({ auth, params }) => {
    const membership = await requireMembership(auth, params.id);
    const { user } = await getCurrentUser(auth);
    return ok({ invitation: await resendInvitation(membership, params.invitationId, user.name) });
  },
});
