import { ok, sessionRoute } from "@/server/http/define-route";
import { addSeatPack, getOrganizationDetail, requireSuperAdmin } from "@/server/modules/admin/admin.service";
import { adminOrganizationParamsSchema, seatPackBodySchema } from "@/server/modules/admin/schemas";

/** POST /api/v1/admin/organizations/:id/seat-packs : ajoute un lot d'utilisateurs (+5 ou +20), qui s'ajoute à ceux de l'offre tant que le lot est actif. */
export const POST = sessionRoute({
  params: adminOrganizationParamsSchema,
  body: seatPackBodySchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "admin", key: auth.user.id, limit: 600, windowSeconds: 600 }],
  handler: async ({ auth, ip, params, body }) => {
    requireSuperAdmin(auth);
    await addSeatPack(auth, ip, params.id, body);
    return ok({ organization: await getOrganizationDetail(params.id) }, { status: 201 });
  },
});
