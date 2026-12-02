import { ok, publicRoute } from "@/server/http/define-route";
import { register } from "@/server/modules/auth/auth.service";
import { registerSchema } from "@/server/modules/auth/schemas";

/**
 * POST /api/v1/auth/register : crée un compte. La réponse est la même que l'adresse soit déjà inscrite ou non
 * (202) : un code de vérification est envoyé si l'adresse peut être utilisée.
 */
export const POST = publicRoute({
  body: registerSchema,
  ipLimits: [{ name: "register-ip", limit: 10, windowSeconds: 3600 }],
  limits: ({ body }) => [{ name: "register-email", key: body.email, limit: 3, windowSeconds: 3600 }],
  handler: async ({ body, ip, userAgent }) => {
    await register(body, { ip, userAgent });
    return ok({ message: "Si cette adresse peut être utilisée, un code de vérification vient d'être envoyé par e-mail." }, { status: 202 });
  },
});
