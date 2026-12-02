import { ok, sessionRoute } from "@/server/http/define-route";
import { revokeSessionById } from "@/server/modules/auth/auth.service";
import { sessionParamsSchema } from "@/server/modules/auth/schemas";

/** DELETE /api/v1/auth/sessions/:id : révoque une session de l'utilisateur. Celle d'un autre donne un 404. */
export const DELETE = sessionRoute({
  params: sessionParamsSchema,
  handler: async ({ auth, params, ip, userAgent }) => {
    const { current } = await revokeSessionById(auth, params.id, { ip, userAgent });
    return ok({ revoked: true }, current ? { cookies: [{ type: "clear-session" }] } : {});
  },
});
