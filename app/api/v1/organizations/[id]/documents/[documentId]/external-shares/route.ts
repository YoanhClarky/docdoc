import { ok, sessionRoute } from "@/server/http/define-route";
import { documentParamsSchema } from "@/server/modules/documents/schemas";
import { createExternalShare } from "@/server/modules/external-shares/external-share.service";
import { createExternalShareSchema } from "@/server/modules/external-shares/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/** POST /api/v1/organizations/:id/documents/:documentId/external-shares : comme pour un dossier, pour UN fichier. Voir `folders/:folderId/external-shares`. */
export const POST = sessionRoute({
  params: documentParamsSchema,
  body: createExternalShareSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "external-share-create", key: auth.user.id, limit: 30, windowSeconds: 3600 }],
  handler: async ({ auth, params, body }) => {
    const { share, created } = await createExternalShare(await requireMembership(auth, params.id), { kind: "document", documentId: params.documentId }, body);
    return ok({ share }, { status: created ? 201 : 200, meta: { created } });
  },
});
