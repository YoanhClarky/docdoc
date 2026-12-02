import { ok, publicRoute } from "@/server/http/define-route";
import { listPlans } from "@/server/modules/plans/subscription.service";

/** GET /api/v1/plans : les offres (public). Les paiements se font hors plateforme : un administrateur de DocDoc attribue le plan. */
export const GET = publicRoute({
  ipLimits: [{ name: "plans-ip", limit: 60, windowSeconds: 60 }],
  handler: async () => ok({ plans: await listPlans() }),
});
