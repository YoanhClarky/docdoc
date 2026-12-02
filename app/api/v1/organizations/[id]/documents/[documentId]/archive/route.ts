import { ok, sessionRoute } from "@/server/http/define-route";
import { archiveDocument } from "@/server/modules/documents/document.service";
import { documentParamsSchema } from "@/server/modules/documents/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/**
 * POST /api/v1/organizations/:id/documents/:documentId/archive : met le document dans l'archive. Il quitte le stockage de l'offre (qui
 * retrouve sa place) et occupe l'espace d'archive, acheté à part. Refusé sans abonnement d'archive actif ou si l'archive est pleine.
 */
export const POST = sessionRoute({
  params: documentParamsSchema,
  requireVerifiedEmail: true,
  handler: async ({ auth, params }) => ok({ document: await archiveDocument(await requireMembership(auth, params.id), params.documentId) }),
});
