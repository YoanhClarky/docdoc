import { ok, publicRoute } from "@/server/http/define-route";
import { readSessionToken } from "@/server/http/session-cookie";
import { completeTwoFactorLogin } from "@/server/modules/auth/auth.service";
import { twoFactorVerifySchema } from "@/server/modules/auth/schemas";

/** POST /api/v1/auth/2fa/verify : seconde étape de la connexion (code TOTP ou code de secours). Ouvre la session. */
export const POST = publicRoute({
  body: twoFactorVerifySchema,
  ipLimits: [{ name: "2fa-verify-ip", limit: 20, windowSeconds: 900 }],
  limits: ({ body }) => [{ name: "2fa-verify-challenge", key: body.challengeToken.slice(0, 16), limit: 10, windowSeconds: 900 }],
  handler: async ({ body, ip, userAgent, request }) => {
    const result = await completeTwoFactorLogin(body, { ip, userAgent, previousSessionToken: readSessionToken(request) });
    if (result.kind !== "session") throw new Error("état de connexion inattendu");
    return ok({ user: result.user }, { cookies: [{ type: "set-session", token: result.token, expiresAt: result.session.expiresAt }] });
  },
});
