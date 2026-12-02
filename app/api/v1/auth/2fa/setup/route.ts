import { ok, sessionRoute } from "@/server/http/define-route";
import { beginTwoFactorSetup } from "@/server/modules/auth/auth.service";
import { twoFactorSetupSchema } from "@/server/modules/auth/schemas";

/**
 * POST /api/v1/auth/2fa/setup : étape 1 de l'activation. Exige le mot de passe, renvoie le secret et l'adresse
 * otpauth:// (pour un code QR). Rien n'est actif tant que POST /auth/2fa/enable n'a pas reçu un premier code valide.
 */
export const POST = sessionRoute({
  body: twoFactorSetupSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "2fa-setup-user", key: auth.user.id, limit: 5, windowSeconds: 900 }],
  handler: async ({ auth, body }) => ok(await beginTwoFactorSetup(auth, body.password)),
});
