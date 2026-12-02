import { ok, sessionRoute } from "@/server/http/define-route";
import { restoreDocument } from "@/server/modules/documents/document.service";
import { documentParamsSchema } from "@/server/modules/documents/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/** POST /api/v1/organizations/:id/documents/:documentId/restore : sort le document de l'archive et le remet dans le stockage de l'offre, s'il y a la place. */
export const POST = sessionRoute({
  params: documentParamsSchema,
  requireVerifiedEmail: true,
  handler: async ({ auth, params }) => ok({ document: await restoreDocument(await requireMembership(auth, params.id), params.documentId) }),
});
