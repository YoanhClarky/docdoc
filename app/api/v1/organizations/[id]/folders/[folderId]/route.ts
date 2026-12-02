import { ok, sessionRoute } from "@/server/http/define-route";
import { deleteFolder, updateFolder } from "@/server/modules/documents/folder.service";
import { folderParamsSchema, updateFolderSchema } from "@/server/modules/documents/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/** PATCH /api/v1/organizations/:id/folders/:folderId : renomme et/ou déplace un dossier (jamais dans lui-même ni dans un de ses sous-dossiers). */
export const PATCH = sessionRoute({
  params: folderParamsSchema,
  body: updateFolderSchema,
  requireVerifiedEmail: true,
  handler: async ({ auth, params, body }) => ok({ folder: await updateFolder(await requireMembership(auth, params.id), params.folderId, body) }),
});

/** DELETE /api/v1/organizations/:id/folders/:folderId : supprime un dossier VIDE. Un dossier qui contient quelque chose est refusé (409). */
export const DELETE = sessionRoute({
  params: folderParamsSchema,
  requireVerifiedEmail: true,
  handler: async ({ auth, params }) => {
    await deleteFolder(await requireMembership(auth, params.id), params.folderId);
    return ok({ deleted: true });
  },
});
