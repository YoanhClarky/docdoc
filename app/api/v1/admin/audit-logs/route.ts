import { ok, sessionRoute } from "@/server/http/define-route";
import { listAuditLogs, requireSuperAdmin } from "@/server/modules/admin/admin.service";
import { listAuditLogsQuerySchema } from "@/server/modules/admin/schemas";

/** GET /api/v1/admin/audit-logs : le journal d'audit de la plateforme (filtre `action`, pagination). Il est immuable : la base refuse de le modifier. */
export const GET = sessionRoute({
  query: listAuditLogsQuerySchema,
  limits: ({ auth }) => [{ name: "admin", key: auth.user.id, limit: 600, windowSeconds: 600 }],
  handler: async ({ auth, query }) => {
    requireSuperAdmin(auth);
    const { items, page, pageSize, total, totalPages } = await listAuditLogs(query);
    return ok({ logs: items }, { meta: { page, pageSize, total, totalPages } });
  },
});
