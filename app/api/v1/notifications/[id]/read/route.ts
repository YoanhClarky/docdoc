import { ok, sessionRoute } from "@/server/http/define-route";
import { markNotificationRead } from "@/server/modules/notifications/notification.service";
import { notificationParamsSchema } from "@/server/modules/shares/schemas";

/** POST /api/v1/notifications/:id/read : marque UNE de mes notifications comme lue. Celle d'un autre utilisateur répond 404, comme une inexistante. */
export const POST = sessionRoute({
  params: notificationParamsSchema,
  limits: ({ auth }) => [{ name: "read-notifications", key: auth.user.id, limit: 300, windowSeconds: 600 }],
  handler: async ({ auth, params }) => {
    await markNotificationRead(auth.user.id, params.id);
    return ok({ read: true });
  },
});
