import { ok, sessionRoute } from "@/server/http/define-route";
import { folderParamsSchema } from "@/server/modules/documents/schemas";
import { createExternalShare } from "@/server/modules/external-shares/external-share.service";
import { createExternalShareSchema } from "@/server/modules/external-shares/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/**
 * POST /api/v1/organizations/:id/folders/:folderId/external-shares : propose à une AUTRE organisation un accès en lecture seule à ce dossier (avec tout son
 * contenu). Corps : `recipientSlug` (l'identifiant de l'organisation), `expiresInDays` (1 à 90, obligatoire), `message`. Rien ne s'ouvre avant que les
 * administrateurs de l'organisation destinataire aient accepté. La réponse est la même que l'organisation existe ou non. Réservé à ceux qui gèrent les
 * partages externes, les dossiers et les documents (propriétaire, administrateurs), avec l'offre qui inclut EXTERNAL_SHARING.
 */
export const POST = sessionRoute({
  params: folderParamsSchema,
  body: createExternalShareSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "external-share-create", key: auth.user.id, limit: 30, windowSeconds: 3600 }],
  handler: async ({ auth, params, body }) => {
    const { share, created } = await createExternalShare(await requireMembership(auth, params.id), { kind: "folder", folderId: params.folderId }, body);
    return ok({ share }, { status: created ? 201 : 200, meta: { created } });
  },
});
