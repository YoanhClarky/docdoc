import { ok, sessionRoute } from "@/server/http/define-route";
import { listActivity, listActivityQuerySchema } from "@/server/modules/audit/activity-list.service";
import { organizationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/**
 * GET /api/v1/organizations/:id/activity : l'historique des opérations de l'organisation (envois, téléchargements, renommages, déplacements, copies,
 * partages, suppressions, équipe), du plus récent au plus ancien. Filtres : `category` (all, files, folders, sharing, team), `actorId`, `from`, `to` ;
 * pagination `page`, `pageSize`. Réservé à ceux qui ont `activity.read` (propriétaire, administrateurs).
 */
export const GET = sessionRoute({
  params: organizationParamsSchema,
  query: listActivityQuerySchema,
  limits: ({ auth }) => [{ name: "activity", key: auth.user.id, limit: 240, windowSeconds: 600 }],
  handler: async ({ auth, params, query }) => {
    const { items, page, pageSize, total, totalPages } = await listActivity(await requireMembership(auth, params.id), query);
    return ok({ activity: items }, { meta: { page, pageSize, total, totalPages } });
  },
});
