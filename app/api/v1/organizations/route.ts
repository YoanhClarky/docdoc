import { ok, sessionRoute } from "@/server/http/define-route";
import { createOrganization, listOrganizations } from "@/server/modules/organizations/organization.service";
import { createOrganizationSchema } from "@/server/modules/organizations/schemas";

/** GET /api/v1/organizations : les organisations dont l'utilisateur est membre (et seulement celles-là). */
export const GET = sessionRoute({
  handler: async ({ auth }) => ok({ organizations: await listOrganizations(auth) }),
});

/**
 * POST /api/v1/organizations : crée une organisation. Le créateur en devient OWNER, l'abonnement Starter est
 * attribué automatiquement, et l'organisation devient celle de la session. Le corps n'accepte que le nom et
 * l'adresse de contact : ni rôle, ni plan, ni quota (422).
 */
export const POST = sessionRoute({
  body: createOrganizationSchema,
  requireVerifiedEmail: true,
  limits: ({ auth }) => [{ name: "create-organization", key: auth.user.id, limit: 10, windowSeconds: 3600 }],
  handler: async ({ auth, body, ip }) => ok({ organization: await createOrganization(auth, body, { ip }) }, { status: 201 }),
});
