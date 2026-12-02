import { ok, sessionRoute } from "@/server/http/define-route";
import { completeUpload } from "@/server/modules/documents/document.service";
import { completeUploadSchema } from "@/server/modules/documents/schemas";
import { organizationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/**
 * POST /api/v1/organizations/:id/documents/upload/complete : étape 2. Le serveur lit la taille et le type RÉELS de l'objet sur S3 ; s'ils ne
 * correspondent pas à ce qui était annoncé, l'objet est effacé et l'envoi refusé. Sinon le document devient disponible et la place
 * réservée devient de la place utilisée. Répéter l'appel est sans danger.
 */
export const POST = sessionRoute({
  params: organizationParamsSchema,
  body: completeUploadSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "complete-upload", key: auth.user.id, limit: 600, windowSeconds: 3600 }],
  handler: async ({ auth, params, body }) => ok({ document: await completeUpload(await requireMembership(auth, params.id), body.documentId) }),
});
