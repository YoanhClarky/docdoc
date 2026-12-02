import { ok, sessionRoute } from "@/server/http/define-route";
import { enableTwoFactor } from "@/server/modules/auth/auth.service";
import { twoFactorEnableSchema } from "@/server/modules/auth/schemas";

/** POST /api/v1/auth/2fa/enable : étape 2. Un code valide active la double authentification et renvoie les codes de secours (une seule fois). */
export const POST = sessionRoute({
  body: twoFactorEnableSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "2fa-enable-user", key: auth.user.id, limit: 10, windowSeconds: 900 }],
  handler: async ({ auth, body, ip, userAgent }) => ok(await enableTwoFactor(auth, body.code, { ip, userAgent })),
});
