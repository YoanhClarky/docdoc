import { ok, sessionRoute } from "@/server/http/define-route";
import { disableTwoFactor } from "@/server/modules/auth/auth.service";
import { twoFactorDisableSchema } from "@/server/modules/auth/schemas";

/** POST /api/v1/auth/2fa/disable : désactive la double authentification (mot de passe + code). Refusé pour un SUPER_ADMIN. */
export const POST = sessionRoute({
  body: twoFactorDisableSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "2fa-disable-user", key: auth.user.id, limit: 5, windowSeconds: 900 }],
  handler: async ({ auth, body, ip, userAgent }) => {
    await disableTwoFactor(auth, body, { ip, userAgent });
    return ok({ disabled: true });
  },
});
