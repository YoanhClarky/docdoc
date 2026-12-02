import { ok, sessionRoute } from "@/server/http/define-route";
import { requireSuperAdmin, setOrganizationStatus } from "@/server/modules/admin/admin.service";
import { adminOrganizationParamsSchema, organizationStatusBodySchema } from "@/server/modules/admin/schemas";

/** PATCH /api/v1/admin/organizations/:id/status : suspend ou réactive une organisation. Une organisation suspendue ne peut plus rien modifier ni télécharger. */
export const PATCH = sessionRoute({
  params: adminOrganizationParamsSchema,
  body: organizationStatusBodySchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "admin", key: auth.user.id, limit: 600, windowSeconds: 600 }],
  handler: async ({ auth, ip, params, body }) => {
    requireSuperAdmin(auth);
    await setOrganizationStatus(auth, ip, params.id, body);
    return ok({ status: body.status });
  },
});
