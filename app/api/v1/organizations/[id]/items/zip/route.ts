import { ok, sessionRoute } from "@/server/http/define-route";
import { selectionSchema } from "@/server/modules/documents/schemas";
import { createZipTicket } from "@/server/modules/documents/zip.service";
import { organizationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/**
 * POST /api/v1/organizations/:id/items/zip : prépare le téléchargement groupé (ZIP) de fichiers et de dossiers. Renvoie un billet à usage unique
 * (deux minutes) et l'adresse à ouvrir : `GET /downloads/:ticketId`, que le navigateur télécharge en flux. Refuse tout de suite une sélection vide,
 * ou trop grosse (500 fichiers, 2 Gio).
 */
export const POST = sessionRoute({
  params: organizationParamsSchema,
  body: selectionSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "zip-ticket", key: auth.user.id, limit: 20, windowSeconds: 600 }],
  handler: async ({ auth, params, body }) => {
    const ticket = await createZipTicket(await requireMembership(auth, params.id), body);
    return ok({ download: { url: `/api/v1/organizations/${params.id}/downloads/${ticket.id}`, expiresAt: ticket.expiresAt, files: ticket.files, bytes: ticket.bytes, filename: ticket.filename } }, { status: 201 });
  },
});
