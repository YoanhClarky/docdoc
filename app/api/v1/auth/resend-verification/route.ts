import { ok, publicRoute } from "@/server/http/define-route";
import { resendVerification } from "@/server/modules/auth/auth.service";
import { resendVerificationSchema } from "@/server/modules/auth/schemas";

/** POST /api/v1/auth/resend-verification : renvoie un code (une réponse identique que l'adresse existe ou non). */
export const POST = publicRoute({
  body: resendVerificationSchema,
  ipLimits: [{ name: "resend-ip", limit: 10, windowSeconds: 3600 }],
  limits: ({ body }) => [{ name: "resend-address", key: body.email, limit: 5, windowSeconds: 3600 }],
  handler: async ({ body }) => {
    await resendVerification(body);
    return ok({ message: "Si cette adresse attend une vérification, un nouveau code vient d'être envoyé." }, { status: 202 });
  },
});
