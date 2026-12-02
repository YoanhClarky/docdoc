import { ok, publicRoute } from "@/server/http/define-route";
import { forgotPassword } from "@/server/modules/auth/auth.service";
import { forgotPasswordSchema } from "@/server/modules/auth/schemas";

/** POST /api/v1/auth/forgot-password : envoie un code de réinitialisation. Réponse identique que l'adresse existe ou non. */
export const POST = publicRoute({
  body: forgotPasswordSchema,
  ipLimits: [{ name: "forgot-ip", limit: 10, windowSeconds: 3600 }],
  limits: ({ body }) => [{ name: "forgot-address", key: body.email, limit: 5, windowSeconds: 3600 }],
  handler: async ({ body, ip, userAgent }) => {
    await forgotPassword(body, { ip, userAgent });
    return ok({ message: "Si un compte existe pour cette adresse, un code de réinitialisation vient d'être envoyé." }, { status: 202 });
  },
});
