import { ok, sessionRoute } from "@/server/http/define-route";
import { acceptInvitation } from "@/server/modules/invitations/invitation.service";
import { acceptInvitationSchema } from "@/server/modules/organizations/schemas";

/**
 * POST /api/v1/invitations/accept : accepte une invitation avec le jeton reçu par e-mail. Il faut être connecté avec
 * l'adresse invitée. Le jeton ne sert qu'une fois. Toute invitation invalide donne la même réponse (400).
 */
export const POST = sessionRoute({
  body: acceptInvitationSchema,
  requireVerifiedEmail: true,
  limits: ({ auth, ip }) => [
    { name: "accept-invitation-user", key: auth.user.id, limit: 10, windowSeconds: 900 },
    ...(ip ? [{ name: "accept-invitation-ip", key: ip, limit: 30, windowSeconds: 900 }] : []),
  ],
  handler: async ({ auth, body }) => ok({ organization: await acceptInvitation(auth, body.token) }),
});
