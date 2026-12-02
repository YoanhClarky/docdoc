import { ok, sessionRoute } from "@/server/http/define-route";
import { changePassword } from "@/server/modules/auth/auth.service";
import { changePasswordSchema } from "@/server/modules/auth/schemas";

/** POST /api/v1/auth/change-password : change le mot de passe, déconnecte les autres sessions et renouvelle celle-ci. */
export const POST = sessionRoute({
  body: changePasswordSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "change-password-user", key: auth.user.id, limit: 5, windowSeconds: 900 }],
  handler: async ({ auth, body, ip, userAgent }) => {
    const fresh = await changePassword(auth, body, { ip, userAgent });
    return ok({ passwordChanged: true }, { cookies: [{ type: "set-session", token: fresh.token, expiresAt: fresh.session.expiresAt }] });
  },
});
