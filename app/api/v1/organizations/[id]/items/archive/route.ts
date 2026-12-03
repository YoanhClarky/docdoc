import { ok, sessionRoute } from "@/server/http/define-route";
import { archiveDocuments } from "@/server/modules/documents/archive.service";
import { documentSelectionSchema } from "@/server/modules/documents/schemas";
import { organizationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/**
 * POST /api/v1/organizations/:id/items/archive : met des fichiers dans l'archive : ils quittent le stockage de l'offre (qui retrouve sa place) et occupent l'espace d'archive, acheté à part. Refusé sans abonnement d'archive actif ou si l'archive est pleine.
 * TOUT OU RIEN : si un seul fichier est refusé, rien ne change. Réservé à `documents.archive` (propriétaire et administrateurs). Corps : `documentIds`.
 */
export const POST = sessionRoute({
  params: organizationParamsSchema,
  body: documentSelectionSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "bulk-items", key: auth.user.id, limit: 120, windowSeconds: 600 }],
  handler: async ({ auth, params, body }) => ok({ archived: await archiveDocuments(await requireMembership(auth, params.id), body.documentIds) }),
});
