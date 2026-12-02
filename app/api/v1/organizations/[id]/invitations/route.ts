import { ok, sessionRoute } from "@/server/http/define-route";
import { createInvitation, listInvitations } from "@/server/modules/invitations/invitation.service";
import { createInvitationSchema, listInvitationsQuerySchema, organizationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";
import { getCurrentUser } from "@/server/modules/auth/auth.service";

/** GET /api/v1/organizations/:id/invitations : l'historique des invitations de l'organisation. */
export const GET = sessionRoute({
  params: organizationParamsSchema,
  query: listInvitationsQuerySchema,
  handler: async ({ auth, params, query }) => ok({ invitations: await listInvitations(await requireMembership(auth, params.id), query) }),
});

/**
 * POST /api/v1/organizations/:id/invitations : invite une adresse e-mail (ADMIN ou MEMBER, jamais OWNER). Vérifie
 * le doublon et les places de l'offre. Le jeton n'est envoyé que par e-mail, jamais dans la réponse.
 */
export const POST = sessionRoute({
  params: organizationParamsSchema,
  body: createInvitationSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "create-invitation", key: auth.user.id, limit: 30, windowSeconds: 3600 }],
  handler: async ({ auth, params, body }) => {
    const membership = await requireMembership(auth, params.id);
    const { user } = await getCurrentUser(auth);
    return ok({ invitation: await createInvitation(membership, body, user.name) }, { status: 201 });
  },
});
