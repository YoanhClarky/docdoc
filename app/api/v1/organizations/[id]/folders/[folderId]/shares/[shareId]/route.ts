import { ok, sessionRoute } from "@/server/http/define-route";
import { requireMembership } from "@/server/modules/permissions/authorization.service";
import { revokeFolderShare } from "@/server/modules/shares/folder-share.service";
import { folderShareItemParamsSchema } from "@/server/modules/shares/schemas";

/**
 * DELETE /api/v1/organizations/:id/folders/:folderId/shares/:shareId : retire le partage d'un dossier. Peuvent le faire : ceux qui gèrent les dossiers et
 * les documents, la personne qui avait partagé, et le destinataire lui-même. L'accès disparaît tout de suite ; le destinataire est prévenu si ce n'est pas lui.
 */
export const DELETE = sessionRoute({
  params: folderShareItemParamsSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "revoke-share", key: auth.user.id, limit: 240, windowSeconds: 3600 }],
  handler: async ({ auth, params }) => {
    await revokeFolderShare(await requireMembership(auth, params.id), params.folderId, params.shareId);
    return ok({ revoked: true });
  },
});
