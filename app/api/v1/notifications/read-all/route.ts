import { ok, sessionRoute } from "@/server/http/define-route";
import { markAllNotificationsRead } from "@/server/modules/notifications/notification.service";

/** POST /api/v1/notifications/read-all : marque toutes MES notifications comme lues. */
export const POST = sessionRoute({
  limits: ({ auth }) => [{ name: "read-notifications", key: auth.user.id, limit: 300, windowSeconds: 600 }],
  handler: async ({ auth }) => ok({ marked: await markAllNotificationsRead(auth.user.id) }),
});
