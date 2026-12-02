import { ok, sessionRoute } from "@/server/http/define-route";
import { listUsers, requireSuperAdmin } from "@/server/modules/admin/admin.service";
import { listAdminUsersQuerySchema } from "@/server/modules/admin/schemas";

/** GET /api/v1/admin/users : les comptes (recherche `q`, pagination). Jamais de mot de passe, de secret ni de jeton. */
export const GET = sessionRoute({
  query: listAdminUsersQuerySchema,
  limits: ({ auth }) => [{ name: "admin", key: auth.user.id, limit: 600, windowSeconds: 600 }],
  handler: async ({ auth, query }) => {
    requireSuperAdmin(auth);
    const { items, page, pageSize, total, totalPages } = await listUsers(query);
    return ok({ users: items }, { meta: { page, pageSize, total, totalPages } });
  },
});
