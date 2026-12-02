import { ok, sessionRoute } from "@/server/http/define-route";
import { initiateUpload } from "@/server/modules/documents/document.service";
import { initiateUploadSchema } from "@/server/modules/documents/schemas";
import { organizationParamsSchema } from "@/server/modules/organizations/schemas";
import { requireMembership } from "@/server/modules/permissions/authorization.service";

/**
 * POST /api/v1/organizations/:id/documents/upload/initiate : étape 1 d'un envoi. Le serveur vérifie le droit et l'offre, RÉSERVE la place
 * (la taille annoncée), choisit lui-même la clé S3 et renvoie une adresse signée de courte durée. Le navigateur envoie alors le fichier
 * directement à S3 (PUT, avec les en-têtes donnés, exactement `size` octets), puis appelle /upload/complete.
 */
export const POST = sessionRoute({
  params: organizationParamsSchema,
  body: initiateUploadSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "initiate-upload", key: auth.user.id, limit: 300, windowSeconds: 3600 }],
  handler: async ({ auth, params, body }) => {
    const { document, upload } = await initiateUpload(await requireMembership(auth, params.id), body);
    return ok({ document, upload }, { status: 201 });
  },
});
