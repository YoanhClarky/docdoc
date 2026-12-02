import { ok, sessionRoute } from "@/server/http/define-route";
import { requireMembership } from "@/server/modules/permissions/authorization.service";
import { shareItemParamsSchema } from "@/server/modules/shares/schemas";
import { revokeShare } from "@/server/modules/shares/share.service";

/**
 * DELETE /api/v1/organizations/:id/documents/:documentId/shares/:shareId : retire un partage. Possible pour l'auteur du document, ceux qui
 * gèrent les documents, la personne qui avait partagé, et le destinataire lui-même (il se retire de sa liste). Si c'est quelqu'un d'autre
 * que le destinataire, celui-ci est prévenu.
 */
export const DELETE = sessionRoute({
  params: shareItemParamsSchema,
  requireVerifiedEmail: true,
  handler: async ({ auth, params }) => {
    await revokeShare(await requireMembership(auth, params.id), params.documentId, params.shareId);
    return ok({ revoked: true });
  },
});
