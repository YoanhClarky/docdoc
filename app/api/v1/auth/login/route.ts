import { ok, publicRoute } from "@/server/http/define-route";
import { readSessionToken } from "@/server/http/session-cookie";
import { login } from "@/server/modules/auth/auth.service";
import { loginSchema } from "@/server/modules/auth/schemas";

/**
 * POST /api/v1/auth/login : ouvre une session (cookie HttpOnly). Si le compte a la double authentification,
 * répond `twoFactorRequired` avec un défi à compléter par POST /auth/2fa/verify, sans ouvrir de session.
 */
export const POST = publicRoute({
  body: loginSchema,
  ipLimits: [{ name: "login-ip", limit: 30, windowSeconds: 900 }],
  limits: ({ body }) => [{ name: "login-email", key: body.email, limit: 15, windowSeconds: 900 }],
  handler: async ({ body, ip, userAgent, request }) => {
    const result = await login(body, { ip, userAgent, previousSessionToken: readSessionToken(request) });
    if (result.kind === "two_factor") {
      return ok({ twoFactorRequired: true, challengeToken: result.challengeToken, expiresAt: result.expiresAt });
    }
    return ok({ user: result.user }, { cookies: [{ type: "set-session", token: result.token, expiresAt: result.session.expiresAt }] });
  },
});
