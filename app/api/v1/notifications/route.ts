import { ok, sessionRoute } from "@/server/http/define-route";
import { listNotifications } from "@/server/modules/notifications/notification.service";
import { notificationsQuerySchema } from "@/server/modules/shares/schemas";

/**
 * GET /api/v1/notifications : mes notifications dans l'application, de la plus récente à la plus ancienne (`unread=true` : les non lues
 * seulement). `meta.unreadCount` : combien ne sont pas lues, pour la pastille de la cloche. Ne montre que les miennes, et seulement celles
 * des organisations dont je suis encore membre.
 */
export const GET = sessionRoute({
  query: notificationsQuerySchema,
  // L'écran interroge régulièrement (toutes les 30 secondes) : large marge.
  limits: ({ auth }) => [{ name: "list-notifications", key: auth.user.id, limit: 600, windowSeconds: 600 }],
  handler: async ({ auth, query }) => {
    const { notifications, page, pageSize, total, totalPages, unreadCount } = await listNotifications(auth.user.id, query);
    return ok({ notifications }, { meta: { page, pageSize, total, totalPages, unreadCount } });
  },
});
