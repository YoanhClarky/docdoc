import { ok, sessionRoute } from "@/server/http/define-route";
import { getOrganizationDetail, removeSeatPack, requireSuperAdmin } from "@/server/modules/admin/admin.service";
import { adminSeatPackParamsSchema } from "@/server/modules/admin/schemas";

/** DELETE /api/v1/admin/organizations/:id/seat-packs/:grantId : annule un lot d'utilisateurs. Les membres déjà là ne sont pas retirés : seules les nouvelles invitations sont bloquées. */
export const DELETE = sessionRoute({
  params: adminSeatPackParamsSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "admin", key: auth.user.id, limit: 600, windowSeconds: 600 }],
  handler: async ({ auth, ip, params }) => {
    requireSuperAdmin(auth);
    await removeSeatPack(auth, ip, params.id, params.grantId);
    return ok({ organization: await getOrganizationDetail(params.id) });
  },
});
