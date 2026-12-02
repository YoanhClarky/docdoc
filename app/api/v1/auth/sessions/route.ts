import { ok, sessionRoute } from "@/server/http/define-route";
import { listSessions, revokeEverySession } from "@/server/modules/auth/auth.service";

/** GET /api/v1/auth/sessions : les sessions actives de l'utilisateur (la courante est marquée). */
export const GET = sessionRoute({
  handler: async ({ auth }) => ok({ sessions: await listSessions(auth) }),
});

/** DELETE /api/v1/auth/sessions : déconnecte partout, session courante comprise. */
export const DELETE = sessionRoute({
  handler: async ({ auth, ip, userAgent }) => {
    const revoked = await revokeEverySession(auth, { ip, userAgent });
    return ok({ revoked }, { cookies: [{ type: "clear-session" }] });
  },
});
