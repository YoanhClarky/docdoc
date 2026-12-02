import { ok, sessionRoute } from "@/server/http/define-route";
import { downloadDocument } from "@/server/modules/documents/document.service";
import { documentParamsSchema } from "@/server/modules/documents/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/**
 * GET /api/v1/organizations/:id/documents/:documentId/download : vérifie le droit puis renvoie une adresse S3 signée de très courte
 * durée (DOWNLOAD_URL_TTL_SECONDS) qui force l'enregistrement du fichier. À redemander à chaque téléchargement ; ne la gardez pas.
 */
export const GET = sessionRoute({
  params: documentParamsSchema,
  limits: ({ auth }) => [{ name: "download-document", key: auth.user.id, limit: 600, windowSeconds: 600 }],
  handler: async ({ auth, params }) => ok({ download: await downloadDocument(await requireMembership(auth, params.id), params.documentId) }),
});
