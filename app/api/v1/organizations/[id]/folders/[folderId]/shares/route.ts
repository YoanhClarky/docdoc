import { ok, sessionRoute } from "@/server/http/define-route";
import { folderParamsSchema } from "@/server/modules/documents/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";
import { listFolderShares, shareFolder } from "@/server/modules/shares/folder-share.service";
import { shareFolderSchema } from "@/server/modules/shares/schemas";

/** GET /api/v1/organizations/:id/folders/:folderId/shares : les personnes avec qui ce dossier est partagé (propriétaire et administrateurs). */
export const GET = sessionRoute({
  params: folderParamsSchema,
  handler: async ({ auth, params }) => ok({ shares: await listFolderShares(await requireMembership(auth, params.id), params.folderId) }),
});

/**
 * POST /api/v1/organizations/:id/folders/:folderId/shares : partage un DOSSIER entier avec un ou plusieurs membres de l'organisation (`recipientIds`,
 * `message` facultatif). Ils voient et téléchargent tout ce qu'il contient, sous-dossiers compris, y compris les fichiers ajoutés plus tard. Réservé à
 * ceux qui gèrent les dossiers et les documents des autres (propriétaire, administrateurs). Chaque nouveau destinataire est notifié.
 */
export const POST = sessionRoute({
  params: folderParamsSchema,
  body: shareFolderSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "share-folder", key: auth.user.id, limit: 120, windowSeconds: 3600 }],
  handler: async ({ auth, params, body }) => {
    const { shares, created } = await shareFolder(await requireMembership(auth, params.id), params.folderId, body);
    return ok({ shares }, { status: 201, meta: { created } });
  },
});
