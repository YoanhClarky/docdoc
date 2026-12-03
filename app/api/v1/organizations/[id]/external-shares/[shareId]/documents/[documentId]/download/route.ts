import { ok, sessionRoute } from "@/server/http/define-route";
import { downloadExternalDocument } from "@/server/modules/external-shares/external-share.service";
import { externalShareDocumentParamsSchema } from "@/server/modules/external-shares/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/**
 * GET /api/v1/organizations/:id/external-shares/:shareId/documents/:documentId/download : une adresse signée de quelques secondes pour télécharger un
 * fichier d'un partage reçu, après contrôle (le fichier est bien DANS le partage). Écrit dans l'historique des deux organisations. Jamais de clé S3.
 */
export const GET = sessionRoute({
  params: externalShareDocumentParamsSchema,
  limits: ({ auth }) => [{ name: "external-share-download", key: auth.user.id, limit: 300, windowSeconds: 600 }],
  handler: async ({ auth, params }) => ok({ download: await downloadExternalDocument(await requireMembership(auth, params.id), params.shareId, params.documentId) }),
});
