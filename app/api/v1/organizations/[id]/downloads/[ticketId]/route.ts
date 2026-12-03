import { sessionRoute, stream } from "@/server/http/define-route";
import { downloadTicketParamsSchema } from "@/server/modules/documents/schemas";
import { openZip } from "@/server/modules/documents/zip.service";
import { requireMembership } from "@/server/modules/permissions/authorization.service";
import { contentDispositionFor } from "@/server/modules/storage/s3-storage";

/**
 * GET /api/v1/organizations/:id/downloads/:ticketId : l'archive ZIP, en flux. Le billet (voir `POST /items/zip`) est consommé : il ne sert qu'une
 * fois, pour la personne qui l'a demandé, et la visibilité des fichiers est revérifiée à cet instant. Le navigateur télécharge ce flux lui-même :
 * ouvrez simplement cette adresse (ou un lien), pas de `fetch`.
 */
export const GET = sessionRoute({
  params: downloadTicketParamsSchema,
  limits: ({ auth }) => [{ name: "zip-stream", key: auth.user.id, limit: 30, windowSeconds: 600 }],
  handler: async ({ auth, params }) => {
    const { stream: body, filename } = await openZip(await requireMembership(auth, params.id), params.ticketId);
    return stream(
      new Response(body, {
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": contentDispositionFor(filename),
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      }),
    );
  },
});
