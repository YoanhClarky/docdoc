import { ok, sessionRoute } from "@/server/http/define-route";
import { revokeExternalShare } from "@/server/modules/external-shares/external-share.service";
import { externalShareParamsSchema } from "@/server/modules/external-shares/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/**
 * DELETE /api/v1/organizations/:id/external-shares/:shareId : met fin au partage, tout de suite. Côté expéditeur c'est le retirer ; côté destinataire, le
 * quitter. L'autre organisation est prévenue ; l'accès disparaît à la requête suivante.
 */
export const DELETE = sessionRoute({
  params: externalShareParamsSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "external-share-revoke", key: auth.user.id, limit: 120, windowSeconds: 3600 }],
  handler: async ({ auth, params }) => {
    await revokeExternalShare(await requireMembership(auth, params.id), params.shareId);
    return ok({ revoked: true });
  },
});
