import { ok, sessionRoute } from "@/server/http/define-route";
import { getCurrentUser, updateProfile } from "@/server/modules/auth/auth.service";
import { updateProfileSchema } from "@/server/modules/auth/schemas";

/** GET /api/v1/auth/me : l'utilisateur connecté, ses organisations et celle qui est active. */
export const GET = sessionRoute({
  handler: async ({ auth }) => ok(await getCurrentUser(auth)),
});

/** PATCH /api/v1/auth/me : modifie le profil. Seul le nom est modifiable ; toute autre propriété est refusée (422). */
export const PATCH = sessionRoute({
  body: updateProfileSchema,
  handler: async ({ auth, body }) => ok({ user: await updateProfile(auth, body) }),
});
