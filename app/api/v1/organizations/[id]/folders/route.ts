import { ok, sessionRoute } from "@/server/http/define-route";
import { createFolder, listFolders } from "@/server/modules/documents/folder.service";
import { createFolderSchema } from "@/server/modules/documents/schemas";
import { organizationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/** GET /api/v1/organizations/:id/folders : tous les dossiers de l'organisation, à plat (le client reconstruit l'arbre avec parentId). */
export const GET = sessionRoute({
  params: organizationParamsSchema,
  handler: async ({ auth, params }) => ok({ folders: await listFolders(await requireMembership(auth, params.id)) }),
});

/** POST /api/v1/organizations/:id/folders : crée un dossier (à la racine ou dans un autre dossier). */
export const POST = sessionRoute({
  params: organizationParamsSchema,
  body: createFolderSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "create-folder", key: auth.user.id, limit: 120, windowSeconds: 3600 }],
  handler: async ({ auth, params, body }) => ok({ folder: await createFolder(await requireMembership(auth, params.id), body) }, { status: 201 }),
});
