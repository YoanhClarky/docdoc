import { ok, sessionRoute } from "@/server/http/define-route";
import { respondToExternalShare } from "@/server/modules/external-shares/external-share.service";
import { externalShareParamsSchema, respondExternalShareSchema } from "@/server/modules/external-shares/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/**
 * POST /api/v1/organizations/:id/external-shares/:shareId/respond : accepte ou refuse une demande reçue (`accept`), et, en acceptant, choisit qui voit le
 * partage chez soi (`audience` : ADMINS par défaut, ou ALL_MEMBERS). Réservé aux administrateurs de l'organisation destinataire. Une seule réponse
 * compte : une demande déjà traitée ou expirée donne 409.
 */
export const POST = sessionRoute({
  params: externalShareParamsSchema,
  body: respondExternalShareSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "external-share-respond", key: auth.user.id, limit: 120, windowSeconds: 3600 }],
  handler: async ({ auth, params, body }) => ok({ share: await respondToExternalShare(await requireMembership(auth, params.id), params.shareId, body) }),
});
