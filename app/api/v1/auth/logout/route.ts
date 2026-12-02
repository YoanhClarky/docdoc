import { ok, sessionRoute } from "@/server/http/define-route";
import { logout } from "@/server/modules/auth/auth.service";

/** POST /api/v1/auth/logout : révoque la session courante et efface le cookie. */
export const POST = sessionRoute({
  handler: async ({ auth, ip, userAgent }) => {
    await logout(auth, { ip, userAgent });
    return ok({ loggedOut: true }, { cookies: [{ type: "clear-session" }] });
  },
});
