import { ok, publicRoute } from "@/server/http/define-route";
import { verifyEmail } from "@/server/modules/auth/auth.service";
import { verifyEmailSchema } from "@/server/modules/auth/schemas";

/** POST /api/v1/auth/verify-email : confirme l'adresse avec le code reçu par e-mail. */
export const POST = publicRoute({
  body: verifyEmailSchema,
  ipLimits: [{ name: "verify-email-ip", limit: 20, windowSeconds: 900 }],
  limits: ({ body }) => [{ name: "verify-email-address", key: body.email, limit: 10, windowSeconds: 900 }],
  handler: async ({ body, ip, userAgent }) => {
    await verifyEmail(body, { ip, userAgent });
    return ok({ verified: true });
  },
});
