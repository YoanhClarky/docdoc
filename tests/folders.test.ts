import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { MAX_FOLDER_DEPTH } from "@/server/config/storage";
import { clearPermissionCache } from "@/server/modules/permissions/authorization.service";

import { testDb } from "./helpers/db";
import { addMember, createOrg, createUser, freshState, grantArchive, grantPlan, shutdown, uploadDocument, type TestUser } from "./helpers/fixtures";

beforeEach(async () => {
  await freshState();
  clearPermissionCache();
});
afterAll(shutdown);

const folders = (orgId: string) => `/api/v1/organizations/${orgId}/folders`;
const docs = (orgId: string) => `/api/v1/organizations/${orgId}/documents`;

async function setup() {
  const owner = await createUser();
  const orgId = await createOrg(owner);
  return { owner, orgId };
}

async function makeFolder(user: TestUser, orgId: string, name: string, parentId: string | null = null): Promise<string> {
  const response = await user.client.post(folders(orgId), { name, parentId });
  if (response.status !== 201) throw new Error(`création du dossier « ${name} » : ${response.status} ${JSON.stringify(response.body)}`);
  return response.body.data.folder.id as string;
}

describe("dossiers", () => {
  it("se créent à la racine ou dans un autre dossier, et se listent à plat avec leur parent", async () => {
    const { owner, orgId } = await setup();
    const root = await owner.client.post(folders(orgId), { name: "  Factures 2026 " });
    expect(root.status).toBe(201);
    expect(root.body.data.folder).toMatchObject({ name: "Factures 2026", parentId: null });
    expect(Object.keys(root.body.data.folder).sort()).toEqual(["createdAt", "id", "name", "parentId", "updatedAt"]);
    const child = await makeFolder(owner, orgId, "Mars", root.body.data.folder.id);

    const listed = (await owner.client.get(folders(orgId))).body.data.folders;
    expect(listed.map((folder: { name: string; parentId: string | null }) => [folder.name, folder.parentId])).toEqual([
      ["Factures 2026", null],
      ["Mars", root.body.data.folder.id],
    ]);
    expect(child).toBeTruthy();
    expect(await testDb().activityLog.count({ where: { organizationId: orgId, action: "folder.created" } })).toBe(2);
  });

  it("un nom est unique dans son dossier parent, sans tenir compte de la casse, mais libre ailleurs", async () => {
    const { owner, orgId } = await setup();
    const factures = await makeFolder(owner, orgId, "Factures");
    const clients = await makeFolder(owner, orgId, "Clients");

    const sameName = await owner.client.post(folders(orgId), { name: "factures" });
    expect(sameName.status).toBe(409);
    expect(sameName.body.error.code).toBe("NAME_ALREADY_USED");
    await makeFolder(owner, orgId, "2026", factures);
    await makeFolder(owner, orgId, "2026", clients); // même nom sous un autre parent : permis
    expect((await owner.client.post(folders(orgId), { name: "2026", parentId: factures })).status).toBe(409);
    await makeFolder(owner, orgId, "Factures", clients); // et sous un parent, le nom d'un dossier de la racine est libre
  });

  it("deux créations simultanées du même nom : une seule passe", async () => {
    const { owner, orgId } = await setup();
    const results = await Promise.all(Array.from({ length: 4 }, () => owner.client.post(folders(orgId), { name: "Unique" })));
    expect(results.filter((result) => result.status === 201)).toHaveLength(1);
    expect(results.filter((result) => result.status === 409)).toHaveLength(3);
    expect(await testDb().folder.count({ where: { organizationId: orgId } })).toBe(1);
  });

  it("refuse les noms invalides et toute propriété que le client ne doit pas choisir", async () => {
    const { owner, orgId } = await setup();
    for (const body of [{ name: "" }, { name: "a/b" }, { name: ".." }, { name: "x".repeat(121) }, { name: "ok", organizationId: orgId }, { name: "ok", createdById: owner.id }, { name: "ok", parentId: "pas-un-uuid" }, {}]) {
      expect((await owner.client.post(folders(orgId), body)).status, JSON.stringify(body)).toBe(422);
    }
    expect(await testDb().folder.count()).toBe(0);
  });

  it("limite la profondeur d'imbrication", async () => {
    const { owner, orgId } = await setup();
    let parent: string | null = null;
    for (let level = 1; level <= MAX_FOLDER_DEPTH; level++) parent = await makeFolder(owner, orgId, `niveau ${level}`, parent);
    const tooDeep = await owner.client.post(folders(orgId), { name: "un de trop", parentId: parent });
    expect(tooDeep.status).toBe(400);
    expect(tooDeep.body.error.message).toMatch(/niveaux/);
  });

  it("se renomment et se déplacent, jamais dans eux-mêmes ni dans leurs sous-dossiers", async () => {
    const { owner, orgId } = await setup();
    const a = await makeFolder(owner, orgId, "A");
    const b = await makeFolder(owner, orgId, "B", a);
    const c = await makeFolder(owner, orgId, "C", b);
    const other = await makeFolder(owner, orgId, "Autre");

    const renamed = await owner.client.patch(`${folders(orgId)}/${a}`, { name: "Alpha" });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.folder.name).toBe("Alpha");

    for (const target of [a, b, c]) {
      const response = await owner.client.patch(`${folders(orgId)}/${a}`, { parentId: target });
      expect(response.status, `A dans ${target}`).toBe(400);
    }
    expect((await owner.client.patch(`${folders(orgId)}/${b}`, { parentId: c })).status).toBe(400);

    const moved = await owner.client.patch(`${folders(orgId)}/${b}`, { parentId: other });
    expect(moved.status).toBe(200);
    expect(moved.body.data.folder.parentId).toBe(other);
    expect((await owner.client.patch(`${folders(orgId)}/${b}`, { parentId: null })).body.data.folder.parentId).toBeNull(); // retour à la racine
    expect((await owner.client.patch(`${folders(orgId)}/${b}`, {})).status).toBe(422);
    expect((await owner.client.patch(`${folders(orgId)}/${b}`, { name: "Alpha" })).status).toBe(409); // « Alpha » existe déjà à la racine
    const actions = (await testDb().activityLog.findMany({ where: { organizationId: orgId } })).map((entry) => entry.action);
    expect(actions).toEqual(expect.arrayContaining(["folder.renamed", "folder.moved"]));
  });

  it("déplacer un sous-arbre ne peut pas dépasser la profondeur maximale", async () => {
    const { owner, orgId } = await setup();
    let deep: string | null = null;
    for (let level = 1; level <= MAX_FOLDER_DEPTH - 1; level++) deep = await makeFolder(owner, orgId, `profond ${level}`, deep);
    const top = await makeFolder(owner, orgId, "haut");
    await makeFolder(owner, orgId, "enfant", top);
    await makeFolder(owner, orgId, "petit-enfant", (await testDb().folder.findFirstOrThrow({ where: { organizationId: orgId, name: "enfant" } })).id);
    // `haut` a 3 niveaux : sous une branche de 7 niveaux cela ferait 10.
    expect((await owner.client.patch(`${folders(orgId)}/${top}`, { parentId: deep })).status).toBe(400);
  });

  it("ne se suppriment que vides ; un dossier plein est refusé avec ce qu'il contient", async () => {
    const { owner, orgId } = await setup();
    const parent = await makeFolder(owner, orgId, "Parent");
    const child = await makeFolder(owner, orgId, "Enfant", parent);
    const document = await uploadDocument(owner, orgId, { name: "dedans.pdf", folderId: child });

    const withChild = await owner.client.delete(`${folders(orgId)}/${parent}`);
    expect(withChild.status).toBe(409);
    expect(withChild.body.error.code).toBe("FOLDER_NOT_EMPTY");
    expect(withChild.body.error.details).toEqual({ folders: 1, documents: 0 });
    const withDocument = await owner.client.delete(`${folders(orgId)}/${child}`);
    expect(withDocument.status).toBe(409);
    expect(withDocument.body.error.details).toEqual({ folders: 0, documents: 1 });

    // Un document supprimé (en attente d'effacement sur S3) ne retient pas le dossier.
    await owner.client.delete(`${docs(orgId)}/${document.id}`);
    expect((await owner.client.delete(`${folders(orgId)}/${child}`)).status).toBe(200);
    expect((await testDb().document.findUniqueOrThrow({ where: { id: document.id } })).folderId).toBeNull();
    expect((await owner.client.delete(`${folders(orgId)}/${parent}`)).status).toBe(200);
    expect((await owner.client.delete(`${folders(orgId)}/${parent}`)).status).toBe(404);
    expect((await owner.client.get(folders(orgId))).body.data.folders).toEqual([]);
  });
});

describe("documents dans les dossiers", () => {
  it("un document se dépose dans un dossier, se filtre par dossier et se déplace", async () => {
    const { owner, orgId } = await setup();
    const factures = await makeFolder(owner, orgId, "Factures");
    const inFolder = await uploadDocument(owner, orgId, { name: "facture.pdf", folderId: factures });
    const atRoot = await uploadDocument(owner, orgId, { name: "racine.pdf" });
    const names = async (query: string) => (await owner.client.get(`${docs(orgId)}${query}`)).body.data.documents.map((d: { name: string }) => d.name).sort();

    expect(await names("")).toEqual(["facture.pdf", "racine.pdf"]); // sans filtre : tous
    expect(await names("?folderId=root")).toEqual(["racine.pdf"]);
    expect(await names(`?folderId=${factures}`)).toEqual(["facture.pdf"]);

    const moved = await owner.client.patch(`${docs(orgId)}/${atRoot.id}`, { folderId: factures });
    expect(moved.status).toBe(200);
    expect(moved.body.data.document.folderId).toBe(factures);
    expect(await names(`?folderId=${factures}`)).toEqual(["facture.pdf", "racine.pdf"]);
    expect((await owner.client.patch(`${docs(orgId)}/${inFolder.id}`, { folderId: null })).body.data.document.folderId).toBeNull();
    expect(await names("?folderId=root")).toEqual(["facture.pdf"]);
    expect(await testDb().activityLog.count({ where: { organizationId: orgId, action: "document.moved" } })).toBe(2);
  });

  it("refuse le dossier d'une autre organisation, ou inexistant, à l'envoi comme au déplacement et au filtre", async () => {
    const a = await setup();
    const b = await setup();
    const foreign = await makeFolder(b.owner, b.orgId, "Chez B");
    const document = await uploadDocument(a.owner, a.orgId);

    const body = { name: "x.pdf", size: 10, contentType: "application/pdf" };
    const initiate = await a.owner.client.post(`${docs(a.orgId)}/upload/initiate`, { ...body, folderId: foreign });
    expect(initiate.status).toBe(404);
    expect(initiate.body.error.code).toBe("FOLDER_NOT_FOUND");
    expect(await testDb().storageUsage.findUniqueOrThrow({ where: { organizationId: a.orgId } })).toMatchObject({ reservedBytes: BigInt(0) });

    expect((await a.owner.client.patch(`${docs(a.orgId)}/${document.id}`, { folderId: foreign })).status).toBe(404);
    expect((await a.owner.client.get(`${docs(a.orgId)}?folderId=${foreign}`)).status).toBe(404);
    expect((await a.owner.client.get(`${docs(a.orgId)}?folderId=${crypto.randomUUID()}`)).status).toBe(404);
    expect((await testDb().document.findUniqueOrThrow({ where: { id: document.id } })).folderId).toBeNull();
  });

  it("un document archivé ne se déplace pas ; restauré, il le peut", async () => {
    const { owner, orgId } = await setup();
    await grantArchive(orgId);
    const folder = await makeFolder(owner, orgId, "Dossier");
    const document = await uploadDocument(owner, orgId);
    await owner.client.post(`${docs(orgId)}/${document.id}/archive`);
    expect((await owner.client.patch(`${docs(orgId)}/${document.id}`, { folderId: folder })).status).toBe(409);
    await owner.client.post(`${docs(orgId)}/${document.id}/restore`);
    expect((await owner.client.patch(`${docs(orgId)}/${document.id}`, { folderId: folder })).status).toBe(200);
  });
});

describe("dossiers : droits et isolation", () => {
  it("le membre voit les dossiers mais n'en crée, renomme ni supprime ; l'administrateur oui", async () => {
    const { owner, orgId } = await setup();
    await grantPlan(orgId, "BUSINESS");
    const admin = await addMember(owner, orgId, "ADMIN");
    const member = await addMember(owner, orgId, "MEMBER");
    const folder = await makeFolder(owner, orgId, "Partagé");

    expect((await member.client.get(folders(orgId))).body.data.folders).toHaveLength(1);
    expect((await member.client.post(folders(orgId), { name: "Nouveau" })).status).toBe(403);
    expect((await member.client.patch(`${folders(orgId)}/${folder}`, { name: "Renommé" })).status).toBe(403);
    expect((await member.client.delete(`${folders(orgId)}/${folder}`)).status).toBe(403);
    expect(await testDb().folder.findUniqueOrThrow({ where: { id: folder } })).toMatchObject({ name: "Partagé" });

    expect((await admin.client.post(folders(orgId), { name: "Par l'admin" })).status).toBe(201);
    expect((await admin.client.patch(`${folders(orgId)}/${folder}`, { name: "Renommé" })).status).toBe(200);
    expect((await admin.client.delete(`${folders(orgId)}/${folder}`)).status).toBe(200);
    // Le membre dépose quand même dans un dossier existant.
    const open = await makeFolder(owner, orgId, "Ouvert");
    expect((await uploadDocument(member, orgId, { folderId: open })).id).toBeTruthy();
  });

  it("une organisation ne voit, ne modifie et ne supprime jamais les dossiers d'une autre", async () => {
    const a = await setup();
    const b = await setup();
    const secret = await makeFolder(a.owner, a.orgId, "Secret");

    expect((await b.owner.client.get(folders(b.orgId))).body.data.folders).toEqual([]);
    for (const [method, body] of [["PATCH", { name: "Volé" }], ["DELETE", undefined]] as const) {
      const viaA = await b.owner.client.call(method, `${folders(a.orgId)}/${secret}`, { body });
      expect(viaA.status).toBe(404);
      expect(viaA.body.error.code).toBe("ORGANIZATION_NOT_FOUND");
      const viaB = await b.owner.client.call(method, `${folders(b.orgId)}/${secret}`, { body });
      expect(viaB.status).toBe(404);
      expect(viaB.body.error.code).toBe("FOLDER_NOT_FOUND");
    }
    expect((await b.owner.client.post(folders(b.orgId), { name: "Sous le secret", parentId: secret })).status).toBe(404); // pas de parent chez l'autre
    expect(await testDb().folder.findUniqueOrThrow({ where: { id: secret } })).toMatchObject({ name: "Secret", organizationId: a.orgId });
    expect(await testDb().folder.count({ where: { organizationId: b.orgId } })).toBe(0);
  });
});
