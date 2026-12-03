import { ok, sessionRoute } from "@/server/http/define-route";
import { organizationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";
import { listFoldersSharedWithMe } from "@/server/modules/shares/folder-share.service";

/** GET /api/v1/organizations/:id/shared-folders-with-me : les dossiers que d'autres ont partagés avec la personne (leurs sous-dossiers en héritent). */
export const GET = sessionRoute({
  params: organizationParamsSchema,
  handler: async ({ auth, params }) => ok({ folders: await listFoldersSharedWithMe(await requireMembership(auth, params.id)) }),
});
