import { ok, publicRoute } from "@/server/http/define-route";
import { resetPassword } from "@/server/modules/auth/auth.service";
import { resetPasswordSchema } from "@/server/modules/auth/schemas";

/** POST /api/v1/auth/reset-password : choisit un nouveau mot de passe avec le code reçu. Déconnecte toutes les sessions. */
export const POST = publicRoute({
  body: resetPasswordSchema,
  ipLimits: [{ name: "reset-ip", limit: 20, windowSeconds: 900 }],
  limits: ({ body }) => [{ name: "reset-address", key: body.email, limit: 10, windowSeconds: 900 }],
  handler: async ({ body, ip, userAgent }) => {
    await resetPassword(body, { ip, userAgent });
    return ok({ passwordReset: true });
  },
});
