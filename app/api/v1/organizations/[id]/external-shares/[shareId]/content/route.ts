import { ok, sessionRoute } from "@/server/http/define-route";
import { browseExternalShare } from "@/server/modules/external-shares/external-share.service";
import { externalContentQuerySchema, externalShareParamsSchema } from "@/server/modules/external-shares/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/**
 * GET /api/v1/organizations/:id/external-shares/:shareId/content?folderId= : ce que contient un partage REÇU, en lecture seule : les sous-dossiers et les
 * fichiers du dossier demandé (par défaut la racine du partage), ou le fichier partagé. Revérifié à chaque appel : partage accepté et valable, organisations
 * actives, personne dans l'audience. Un dossier hors du partage, ou tout partage indisponible, répond 404.
 */
export const GET = sessionRoute({
  params: externalShareParamsSchema,
  query: externalContentQuerySchema,
  limits: ({ auth }) => [{ name: "external-share-content", key: auth.user.id, limit: 600, windowSeconds: 600 }],
  handler: async ({ auth, params, query }) => ok({ content: await browseExternalShare(await requireMembership(auth, params.id), params.shareId, query.folderId) }),
});
