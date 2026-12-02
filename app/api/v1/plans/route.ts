import { ok, publicRoute } from "@/server/http/define-route";
import { getCatalogue } from "@/server/modules/plans/subscription.service";

/**
 * GET /api/v1/plans : le catalogue public. Les offres, les lots d'utilisateurs et les paliers d'archive, avec leurs prix en
 * francs CFA. Les paiements se font hors plateforme : un administrateur de DocDoc attribue ce qui a été payé.
 */
export const GET = publicRoute({
  ipLimits: [{ name: "plans-ip", limit: 60, windowSeconds: 60 }],
  handler: async () => ok({ ...(await getCatalogue()) }),
});
