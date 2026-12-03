import { ok, sessionRoute } from "@/server/http/define-route";
import { restoreDocuments } from "@/server/modules/documents/archive.service";
import { documentSelectionSchema } from "@/server/modules/documents/schemas";
import { organizationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/**
 * POST /api/v1/organizations/:id/items/restore : sort des fichiers de l'archive et les remet dans le stockage de l'offre, s'il y a la place pour TOUS.
 * TOUT OU RIEN : si un seul fichier est refusé, rien ne change. Réservé à `documents.archive` (propriétaire et administrateurs). Corps : `documentIds`.
 */
export const POST = sessionRoute({
  params: organizationParamsSchema,
  body: documentSelectionSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "bulk-items", key: auth.user.id, limit: 120, windowSeconds: 600 }],
  handler: async ({ auth, params, body }) => ok({ restored: await restoreDocuments(await requireMembership(auth, params.id), body.documentIds) }),
});
