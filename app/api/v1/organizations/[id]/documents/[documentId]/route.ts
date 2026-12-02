import { ok, sessionRoute } from "@/server/http/define-route";
import { deleteDocument, getDocument, updateDocument } from "@/server/modules/documents/document.service";
import { documentParamsSchema, updateDocumentSchema } from "@/server/modules/documents/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/** GET /api/v1/organizations/:id/documents/:documentId : les métadonnées d'un document (jamais sa clé S3). */
export const GET = sessionRoute({
  params: documentParamsSchema,
  handler: async ({ auth, params }) => ok({ document: await getDocument(await requireMembership(auth, params.id), params.documentId) }),
});

/** PATCH /api/v1/organizations/:id/documents/:documentId : renomme et/ou déplace dans un dossier. Auteur du document ou gestionnaire seulement. */
export const PATCH = sessionRoute({
  params: documentParamsSchema,
  body: updateDocumentSchema,
  requireVerifiedEmail: true,
  handler: async ({ auth, params, body }) => ok({ document: await updateDocument(await requireMembership(auth, params.id), params.documentId, body) }),
});

/**
 * DELETE /api/v1/organizations/:id/documents/:documentId : suppression logique, la place est rendue tout de suite ; le fichier S3 est
 * effacé après le délai de conservation. Auteur du document ou gestionnaire seulement.
 */
export const DELETE = sessionRoute({
  params: documentParamsSchema,
  requireVerifiedEmail: true,
  handler: async ({ auth, params }) => {
    await deleteDocument(await requireMembership(auth, params.id), params.documentId);
    return ok({ deleted: true });
  },
});
