import { ok, sessionRoute } from "@/server/http/define-route";
import { requireMembership } from "@/server/modules/permissions/authorization.service";
import { shareDocumentSchema, shareParamsSchema } from "@/server/modules/shares/schemas";
import { listShares, shareDocument } from "@/server/modules/shares/share.service";

/** GET /api/v1/organizations/:id/documents/:documentId/shares : avec qui ce document est partagé (auteur du document et gestionnaires seulement). */
export const GET = sessionRoute({
  params: shareParamsSchema,
  handler: async ({ auth, params }) => ok({ shares: await listShares(await requireMembership(auth, params.id), params.documentId) }),
});

/**
 * POST /api/v1/organizations/:id/documents/:documentId/shares : partage le document avec un ou plusieurs membres de l'organisation
 * (`recipientIds`, 20 au plus), avec un mot facultatif. Chaque NOUVEAU destinataire reçoit une notification dans l'application ; partager
 * de nouveau avec quelqu'un qui a déjà accès ne le prévient pas une seconde fois. Le destinataire peut voir et télécharger, rien d'autre.
 */
export const POST = sessionRoute({
  params: shareParamsSchema,
  body: shareDocumentSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "share-document", key: auth.user.id, limit: 120, windowSeconds: 3600 }],
  handler: async ({ auth, params, body }) => {
    const { shares, created } = await shareDocument(await requireMembership(auth, params.id), params.documentId, body);
    return ok({ shares }, { status: created > 0 ? 201 : 200, meta: { created } });
  },
});
