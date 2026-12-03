import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { clearPermissionCache } from "@/server/modules/permissions/authorization.service";

import { ApiClient } from "./helpers/api-client";
import { addMember, createOrg, createUser, freshState, grantPlan, shutdown, uploadDocument, type TestUser } from "./helpers/fixtures";

beforeEach(async () => {
  await freshState();
  clearPermissionCache();
});
afterAll(shutdown);

const org = (orgId: string, rest = "") => `/api/v1/organizations/${orgId}${rest}`;
const history = (user: TestUser, orgId: string, query = "") => user.client.get(org(orgId, `/activity${query}`));

async function setup() {
  const owner = await createUser({ name: "Olivia Owner" });
  const orgId = await createOrg(owner);
  await grantPlan(orgId, "BUSINESS");
  const admin = await addMember(owner, orgId, "ADMIN", { name: "Alex Admin" });
  const member = await addMember(owner, orgId, "MEMBER", { name: "Marie Membre" });
  return { owner, admin, member, orgId };
}

describe("historique des opérations", () => {
  it("le propriétaire et les administrateurs voient qui a fait quoi, du plus récent au plus ancien ; un simple membre est refusé", async () => {
    const { owner, admin, member, orgId } = await setup();
    const folder = await member.client.post(org(orgId, "/folders"), { name: "Essai" });
    expect(folder.status).toBe(403); // un membre ne crée pas de dossier
    const document = await uploadDocument(member, orgId, { name: "rapport.pdf" });
    await member.client.patch(org(orgId, `/documents/${document.id}`), { name: "rapport-final.pdf" });
    await admin.client.post(org(orgId, "/folders"), { name: "Projets" });

    for (const viewer of [owner, admin]) {
      const response = await history(viewer, orgId);
      expect(response.status).toBe(200);
      const items = response.body.data.activity as Array<{ action: string; actor: { name: string } | null; metadata: Record<string, unknown>; createdAt: string }>;
      expect(items.map((item) => item.action).slice(0, 3)).toEqual(["folder.created", "document.renamed", "document.uploaded"]);
      expect(items[0]).toMatchObject({ actor: { name: "Alex Admin" }, metadata: { name: "Projets" } });
      expect(items[1]).toMatchObject({ actor: { name: "Marie Membre" }, metadata: { from: "rapport.pdf", to: "rapport-final.pdf" } });
      const dates = items.map((item) => Date.parse(item.createdAt));
      expect(dates).toEqual([...dates].sort((a, b) => b - a));
    }
    const refused = await history(member, orgId);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("FORBIDDEN");
  });

  it("filtre par catégorie et par personne, et pagine", async () => {
    const { owner, admin, member, orgId } = await setup();
    const document = await uploadDocument(member, orgId, { name: "a.pdf" });
    await admin.client.post(org(orgId, "/folders"), { name: "Dossier" });
    await owner.client.post(org(orgId, `/documents/${document.id}/shares`), { recipientIds: [admin.id] });

    const actions = async (query: string) => ((await history(owner, orgId, query)).body.data.activity as Array<{ action: string }>).map((item) => item.action);
    expect(await actions("?category=folders")).toEqual(["folder.created"]);
    expect(await actions("?category=sharing")).toEqual(["document.shared"]);
    expect(await actions("?category=files")).toEqual(["document.uploaded"]);
    expect((await actions("?category=team")).every((action) => /^(member|invitation|organization)\./.test(action))).toBe(true);
    expect(await actions(`?category=folders&actorId=${admin.id}`)).toEqual(["folder.created"]);
    expect(await actions(`?category=files&actorId=${admin.id}`)).toEqual([]);

    const page = await history(owner, orgId, "?pageSize=2&page=2");
    expect(page.body.meta).toMatchObject({ page: 2, pageSize: 2 });
    expect(page.body.meta.total).toBeGreaterThan(4);
    expect(page.body.data.activity).toHaveLength(2);
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect((await actions(`?from=${encodeURIComponent(future)}`))).toEqual([]);
  });

  it("n'expose jamais l'historique d'une autre organisation, ni clé S3, ni adresse IP", async () => {
    const { owner, orgId } = await setup();
    const stranger = await createUser({ name: "Étienne Étranger" });
    const otherOrg = await createOrg(stranger, "Ailleurs");
    await uploadDocument(stranger, otherOrg, { name: "secret-etranger.pdf" });
    await uploadDocument(owner, orgId, { name: "mien.pdf" });

    const mine = await history(owner, orgId, "?pageSize=100");
    const serialized = JSON.stringify(mine.body);
    expect(serialized).toContain("mien.pdf");
    expect(serialized).not.toMatch(/secret-etranger|tenants\/|storageKey|ipAddress|"ip"/);
    const crossing = await history(owner, otherOrg);
    expect(crossing.status).toBe(404); // l'organisation d'un autre répond comme une organisation inexistante
    expect((await history(stranger, orgId)).status).toBe(404);
    expect((await new ApiClient("198.51.100.44").get(org(orgId, "/activity"))).status).toBe(401);
  });

  it("valide strictement la requête", async () => {
    const { owner, orgId } = await setup();
    for (const query of ["?category=autre", "?page=0", "?pageSize=101", "?actorId=pas-un-uuid", "?from=hier", "?x=1", `?from=${encodeURIComponent("2026-12-05T00:00:00Z")}&to=${encodeURIComponent("2026-12-01T00:00:00Z")}`]) {
      expect((await history(owner, orgId, query)).status, query).toBe(422);
    }
  });
});
