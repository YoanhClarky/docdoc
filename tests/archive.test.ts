import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { clearPermissionCache } from "@/server/modules/permissions/authorization.service";
import { purgeDeletedDocuments } from "@/server/modules/documents/maintenance.service";
import { checkUsageConsistency } from "@/server/modules/storage/quota.service";

import { ApiClient } from "./helpers/api-client";
import { testDb } from "./helpers/db";
import { MIB, addMember, createOrg, createUser, freshState, grantArchive, grantPlan, memoryStorage, shutdown, uploadDocument, type TestUser } from "./helpers/fixtures";

beforeEach(async () => {
  await freshState();
  clearPermissionCache();
});
afterAll(shutdown);

const docs = (orgId: string) => `/api/v1/organizations/${orgId}/documents`;
const usageApi = async (owner: TestUser, orgId: string) => (await owner.client.get(`/api/v1/organizations/${orgId}/usage`)).body.data.usage;
const BIN = "application/octet-stream";

async function setup() {
  const owner = await createUser();
  const orgId = await createOrg(owner);
  return { owner, orgId };
}

async function usageOf(orgId: string) {
  return testDb().storageUsage.findUniqueOrThrow({ where: { organizationId: orgId } });
}

async function expectConsistent(orgId: string) {
  const check = await checkUsageConsistency(orgId, testDb());
  expect(check.stored).toEqual(check.actual);
}

describe("archive : un stockage à part", () => {
  it("sans abonnement d'archive, archiver est refusé avec une raison claire et rien ne change", async () => {
    const { owner, orgId } = await setup();
    const document = await uploadDocument(owner, orgId, { size: 5 * MIB, contentType: BIN });
    const response = await owner.client.post(`${docs(orgId)}/${document.id}/archive`);
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("ARCHIVE_NOT_AVAILABLE");
    expect(response.body.error.details).toEqual({ archiveStatus: "NONE" });
    expect((await owner.client.get(`${docs(orgId)}/${document.id}`)).body.data.document.archived).toBe(false);
    expect(await usageOf(orgId)).toMatchObject({ usedBytes: BigInt(5 * MIB), archiveUsedBytes: BigInt(0) });
    await expectConsistent(orgId);
  });

  it("archiver fait quitter le stockage de l'offre (qui retrouve sa place) et occupe l'espace d'archive", async () => {
    const { owner, orgId } = await setup();
    await grantArchive(orgId);
    const document = await uploadDocument(owner, orgId, { size: 60 * MIB, contentType: BIN });
    expect((await usageApi(owner, orgId)).storage).toMatchObject({ usedBytes: 60 * MIB, availableBytes: 40 * MIB });

    const response = await owner.client.post(`${docs(orgId)}/${document.id}/archive`);
    expect(response.status).toBe(200);
    expect(response.body.data.document).toMatchObject({ id: document.id, archived: true });
    expect(response.body.data.document.archivedAt).toEqual(expect.any(String));

    expect(await usageApi(owner, orgId)).toEqual({
      storage: { limitBytes: 100 * MIB, usedBytes: 0, reservedBytes: 0, availableBytes: 100 * MIB },
      archive: { status: "ACTIVE", limitBytes: 500 * MIB, usedBytes: 60 * MIB, availableBytes: 440 * MIB },
      documents: { available: 0, archived: 1 },
    });
    expect((await owner.client.get(docs(orgId))).body.data.documents).toEqual([]); // la liste normale ne montre pas l'archive
    expect((await owner.client.get(`${docs(orgId)}?archived=true`)).body.data.documents.map((d: { id: string }) => d.id)).toEqual([document.id]);
    expect(await testDb().activityLog.count({ where: { organizationId: orgId, action: "document.archived" } })).toBe(1);

    // La place libérée dans l'offre est réellement utilisable : 100 Mo de plus, alors que 160 Mo existent en tout.
    await uploadDocument(owner, orgId, { size: 100 * MIB, contentType: BIN });
    expect((await usageApi(owner, orgId)).storage.usedBytes).toBe(100 * MIB);
    await expectConsistent(orgId);
  });

  it("l'archive n'ajoute RIEN au stockage de l'offre : acheter 500 Mo d'archive ne permet pas plus de 100 Mo de documents actifs", async () => {
    const { owner, orgId } = await setup();
    await grantArchive(orgId);
    await uploadDocument(owner, orgId, { size: 100 * MIB, contentType: BIN });
    const response = await owner.client.post(`${docs(orgId)}/upload/initiate`, { name: "de-trop.bin", size: 1, contentType: BIN });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("STORAGE_QUOTA_EXCEEDED");
  });

  it("une archive pleine refuse avec ses chiffres, et le document reste actif (tout est annulé)", async () => {
    const { owner, orgId } = await setup();
    await grantArchive(orgId, { storageLimitBytes: BigInt(50 * MIB) });
    const first = await uploadDocument(owner, orgId, { name: "un.bin", size: 30 * MIB, contentType: BIN });
    const second = await uploadDocument(owner, orgId, { name: "deux.bin", size: 30 * MIB, contentType: BIN });
    expect((await owner.client.post(`${docs(orgId)}/${first.id}/archive`)).status).toBe(200);

    const refused = await owner.client.post(`${docs(orgId)}/${second.id}/archive`);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("ARCHIVE_QUOTA_EXCEEDED");
    expect(refused.body.error.details).toEqual({ limitBytes: 50 * MIB, usedBytes: 30 * MIB, availableBytes: 20 * MIB, requestedBytes: 30 * MIB });
    expect((await testDb().document.findUniqueOrThrow({ where: { id: second.id } })).archivedAt).toBeNull(); // la ligne n'a pas été marquée
    expect(await usageOf(orgId)).toMatchObject({ usedBytes: BigInt(30 * MIB), archiveUsedBytes: BigInt(30 * MIB) });
    await expectConsistent(orgId);
  });

  it("un document archivé se télécharge mais ne se renomme ni ne se déplace, et ne s'archive pas deux fois", async () => {
    const { owner, orgId } = await setup();
    await grantArchive(orgId);
    const document = await uploadDocument(owner, orgId, { name: "ancien.pdf" });
    await owner.client.post(`${docs(orgId)}/${document.id}/archive`);

    expect((await owner.client.get(`${docs(orgId)}/${document.id}/download`)).status).toBe(200);
    expect((await owner.client.get(`${docs(orgId)}/${document.id}`)).body.data.document.archived).toBe(true);
    const rename = await owner.client.patch(`${docs(orgId)}/${document.id}`, { name: "nouveau.pdf" });
    expect(rename.status).toBe(409);
    expect(rename.body.error.code).toBe("INVALID_STATE");
    const again = await owner.client.post(`${docs(orgId)}/${document.id}/archive`);
    expect(again.status).toBe(409);
    expect(again.body.error.message).toMatch(/déjà archivé/);
    const notArchived = await uploadDocument(owner, orgId, { name: "actif.pdf" });
    const restore = await owner.client.post(`${docs(orgId)}/${notArchived.id}/restore`);
    expect(restore.status).toBe(409);
    expect(restore.body.error.message).toMatch(/pas archivé/);
  });

  it("restaurer remet le document dans l'offre s'il y a la place ; sinon il reste archivé et rien ne change", async () => {
    const { owner, orgId } = await setup();
    await grantArchive(orgId);
    const archived = await uploadDocument(owner, orgId, { name: "archive.bin", size: 60 * MIB, contentType: BIN });
    await owner.client.post(`${docs(orgId)}/${archived.id}/archive`);
    const active = await uploadDocument(owner, orgId, { name: "actif.bin", size: 70 * MIB, contentType: BIN });

    const refused = await owner.client.post(`${docs(orgId)}/${archived.id}/restore`);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("STORAGE_QUOTA_EXCEEDED");
    expect((await testDb().document.findUniqueOrThrow({ where: { id: archived.id } })).archivedAt).not.toBeNull();
    expect(await usageOf(orgId)).toMatchObject({ usedBytes: BigInt(70 * MIB), archiveUsedBytes: BigInt(60 * MIB) });

    await owner.client.delete(`${docs(orgId)}/${active.id}`);
    const restored = await owner.client.post(`${docs(orgId)}/${archived.id}/restore`);
    expect(restored.status).toBe(200);
    expect(restored.body.data.document).toMatchObject({ archived: false, archivedAt: null });
    expect(await usageOf(orgId)).toMatchObject({ usedBytes: BigInt(60 * MIB), archiveUsedBytes: BigInt(0) });
    expect((await owner.client.patch(`${docs(orgId)}/${archived.id}`, { name: "de-retour.bin" })).status).toBe(200); // modifiable de nouveau
    await expectConsistent(orgId);
  });

  it("restaurer est refusé tant que l'offre n'est pas active", async () => {
    const { owner, orgId } = await setup();
    await grantArchive(orgId);
    const document = await uploadDocument(owner, orgId, { size: 5 * MIB, contentType: BIN });
    expect((await owner.client.post(`${docs(orgId)}/${document.id}/archive`)).status).toBe(200); // archiver ne demande pas l'offre
    await grantPlan(orgId, "STARTER", { status: "EXPIRED" });
    const restore = await owner.client.post(`${docs(orgId)}/${document.id}/restore`);
    expect(restore.status).toBe(403);
    expect(restore.body.error.code).toBe("SUBSCRIPTION_INACTIVE");
    expect((await owner.client.get(`${docs(orgId)}/${document.id}/download`)).status).toBe(200);
  });

  it("archive expirée, suspendue ou réduite : plus de nouvel archivage, mais les documents archivés restent là, téléchargeables et supprimables", async () => {
    const { owner, orgId } = await setup();
    await grantArchive(orgId);
    const kept = await uploadDocument(owner, orgId, { name: "garde.bin", size: 30 * MIB, contentType: BIN });
    const next = await uploadDocument(owner, orgId, { name: "suivant.bin", size: 1 * MIB, contentType: BIN });
    await owner.client.post(`${docs(orgId)}/${kept.id}/archive`);

    for (const change of [{ status: "SUSPENDED" as const }, { status: "EXPIRED" as const }, { endsAt: new Date(Date.now() - 1000) }, { storageLimitBytes: BigInt(10 * MIB) }]) {
      await grantArchive(orgId, { tierCode: undefined, storageLimitBytes: BigInt(500 * MIB), ...change });
      const refused = await owner.client.post(`${docs(orgId)}/${next.id}/archive`);
      expect(refused.status, JSON.stringify(change, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value))).toBe(403);
      expect(["ARCHIVE_NOT_AVAILABLE", "ARCHIVE_QUOTA_EXCEEDED"]).toContain(refused.body.error.code);
      expect((await owner.client.get(`${docs(orgId)}/${kept.id}/download`)).status).toBe(200);
      expect((await owner.client.get(`${docs(orgId)}?archived=true`)).body.data.documents).toHaveLength(1);
    }

    expect((await owner.client.delete(`${docs(orgId)}/${kept.id}`)).status).toBe(200);
    expect(await usageOf(orgId)).toMatchObject({ archiveUsedBytes: BigInt(0), usedBytes: BigInt(1 * MIB) });
    await expectConsistent(orgId);
  });

  it("supprimer un document archivé rend la place de l'archive, pas celle de l'offre", async () => {
    const { owner, orgId } = await setup();
    await grantArchive(orgId);
    const active = await uploadDocument(owner, orgId, { name: "actif.bin", size: 20 * MIB, contentType: BIN });
    const archived = await uploadDocument(owner, orgId, { name: "archive.bin", size: 40 * MIB, contentType: BIN });
    await owner.client.post(`${docs(orgId)}/${archived.id}/archive`);
    expect(await usageOf(orgId)).toMatchObject({ usedBytes: BigInt(20 * MIB), archiveUsedBytes: BigInt(40 * MIB) });

    await owner.client.delete(`${docs(orgId)}/${archived.id}`);
    expect(await usageOf(orgId)).toMatchObject({ usedBytes: BigInt(20 * MIB), archiveUsedBytes: BigInt(0) });
    // Le fichier S3 d'un document archivé supprimé est effacé comme les autres, après la conservation.
    expect(await purgeDeletedDocuments(new Date(Date.now() + 8 * 86_400_000))).toEqual({ purged: 1, failed: 0 });
    expect(memoryStorage().objects.has(`tenants/${orgId}/files/${archived.id}`)).toBe(false);
    expect(memoryStorage().objects.has(`tenants/${orgId}/files/${active.id}`)).toBe(true);
    await expectConsistent(orgId);
  });

  it("des archivages simultanés ne dépassent jamais l'archive : 5 documents de 20 Mo, 50 Mo d'archive, deux passent", async () => {
    const { owner, orgId } = await setup();
    await grantPlan(orgId, "BUSINESS");
    await grantArchive(orgId, { storageLimitBytes: BigInt(50 * MIB) });
    const documents = [];
    for (let i = 0; i < 5; i++) documents.push(await uploadDocument(owner, orgId, { name: `d${i}.bin`, size: 20 * MIB, contentType: BIN }));

    const results = await Promise.all(documents.map((document) => owner.client.post(`${docs(orgId)}/${document.id}/archive`)));
    expect(results.filter((result) => result.status === 200)).toHaveLength(2);
    const refused = results.filter((result) => result.status === 403);
    expect(refused).toHaveLength(3);
    for (const result of refused) expect(result.body.error.code).toBe("ARCHIVE_QUOTA_EXCEEDED");
    expect(await usageOf(orgId)).toMatchObject({ archiveUsedBytes: BigInt(40 * MIB), usedBytes: BigInt(60 * MIB) });
    expect(await testDb().document.count({ where: { organizationId: orgId, archivedAt: { not: null } } })).toBe(2);
    await expectConsistent(orgId);
  });

  it("archive et restauration du même document en parallèle laissent des compteurs justes", async () => {
    const { owner, orgId } = await setup();
    await grantArchive(orgId);
    const document = await uploadDocument(owner, orgId, { size: 10 * MIB, contentType: BIN });
    for (let round = 0; round < 3; round++) {
      await Promise.all([owner.client.post(`${docs(orgId)}/${document.id}/archive`), owner.client.post(`${docs(orgId)}/${document.id}/restore`), owner.client.post(`${docs(orgId)}/${document.id}/archive`)]);
      await expectConsistent(orgId);
    }
  });

  it("l'administrateur archive, le membre non ; un document d'une autre organisation ne s'archive pas", async () => {
    const { owner, orgId } = await setup();
    await grantPlan(orgId, "BUSINESS");
    await grantArchive(orgId);
    const admin = await addMember(owner, orgId, "ADMIN");
    const member = await addMember(owner, orgId, "MEMBER");
    const document = await uploadDocument(member, orgId);

    expect((await member.client.post(`${docs(orgId)}/${document.id}/archive`)).status).toBe(403); // même son propre document
    expect((await admin.client.post(`${docs(orgId)}/${document.id}/archive`)).status).toBe(200);
    expect((await member.client.post(`${docs(orgId)}/${document.id}/restore`)).status).toBe(403);
    expect((await admin.client.post(`${docs(orgId)}/${document.id}/restore`)).status).toBe(200);

    const other = await setup();
    await grantArchive(other.orgId);
    expect((await other.owner.client.post(`${docs(other.orgId)}/${document.id}/archive`)).status).toBe(404);
  });
});

describe("archiver et restaurer plusieurs fichiers d'un coup (tout ou rien)", () => {
  const items = (orgId: string, action: "archive" | "restore") => `/api/v1/organizations/${orgId}/items/${action}`;
  const UNKNOWN = "00000000-0000-4000-8000-0000000000aa";
  const archivedAtOf = async (id: string) => (await testDb().document.findUniqueOrThrow({ where: { id } })).archivedAt;

  it("archive plusieurs fichiers en une fois : la place passe de l'offre à l'archive, une ligne d'historique par fichier, les doublons comptent une fois", async () => {
    const { owner, orgId } = await setup();
    await grantArchive(orgId);
    const a = await uploadDocument(owner, orgId, { name: "a.bin", size: 10 * MIB, contentType: BIN });
    const b = await uploadDocument(owner, orgId, { name: "b.bin", size: 20 * MIB, contentType: BIN });
    await uploadDocument(owner, orgId, { name: "c.bin", size: 5 * MIB, contentType: BIN });

    const response = await owner.client.post(items(orgId, "archive"), { documentIds: [a.id, b.id, a.id] });
    expect(response.status).toBe(200);
    expect(response.body.data.archived).toEqual({ documents: 2, bytes: 30 * MIB });
    expect(await usageApi(owner, orgId)).toEqual({
      storage: { limitBytes: 100 * MIB, usedBytes: 5 * MIB, reservedBytes: 0, availableBytes: 95 * MIB },
      archive: { status: "ACTIVE", limitBytes: 500 * MIB, usedBytes: 30 * MIB, availableBytes: 470 * MIB },
      documents: { available: 1, archived: 2 },
    });
    expect((await owner.client.get(`${docs(orgId)}?archived=true`)).body.data.documents.map((d: { id: string }) => d.id).sort()).toEqual([a.id, b.id].sort());
    expect(await testDb().activityLog.count({ where: { organizationId: orgId, action: "document.archived" } })).toBe(2);
    await expectConsistent(orgId);
  });

  it("tout ou rien : si l'archive n'a pas la place pour le TOTAL, aucun fichier n'est archivé ; un lot plus petit passe ensuite", async () => {
    const { owner, orgId } = await setup();
    await grantArchive(orgId, { storageLimitBytes: BigInt(50 * MIB) });
    const first = await uploadDocument(owner, orgId, { name: "un.bin", size: 30 * MIB, contentType: BIN });
    const second = await uploadDocument(owner, orgId, { name: "deux.bin", size: 30 * MIB, contentType: BIN });
    const third = await uploadDocument(owner, orgId, { name: "trois.bin", size: 10 * MIB, contentType: BIN });

    const refused = await owner.client.post(items(orgId, "archive"), { documentIds: [first.id, second.id] });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("ARCHIVE_QUOTA_EXCEEDED");
    expect(refused.body.error.details).toEqual({ limitBytes: 50 * MIB, usedBytes: 0, availableBytes: 50 * MIB, requestedBytes: 60 * MIB });
    expect(await archivedAtOf(first.id)).toBeNull();
    expect(await archivedAtOf(second.id)).toBeNull();
    expect(await usageOf(orgId)).toMatchObject({ usedBytes: BigInt(70 * MIB), archiveUsedBytes: BigInt(0) });
    expect(await testDb().activityLog.count({ where: { organizationId: orgId, action: "document.archived" } })).toBe(0);

    expect((await owner.client.post(items(orgId, "archive"), { documentIds: [first.id, third.id] })).status).toBe(200); // 40 Mo : ça tient
    await expectConsistent(orgId);
  });

  it("sans abonnement d'archive actif, le lot est refusé avec la raison, et rien ne change", async () => {
    const { owner, orgId } = await setup();
    const document = await uploadDocument(owner, orgId, { size: 5 * MIB, contentType: BIN });
    const refused = await owner.client.post(items(orgId, "archive"), { documentIds: [document.id] });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("ARCHIVE_NOT_AVAILABLE");
    expect(await archivedAtOf(document.id)).toBeNull();
    await expectConsistent(orgId);
  });

  it("un fichier déjà archivé, inconnu ou d'une autre organisation annule tout le lot", async () => {
    const { owner, orgId } = await setup();
    await grantArchive(orgId);
    const a = await uploadDocument(owner, orgId, { name: "a.bin", size: 5 * MIB, contentType: BIN });
    const b = await uploadDocument(owner, orgId, { name: "b.bin", size: 5 * MIB, contentType: BIN });
    expect((await owner.client.post(items(orgId, "archive"), { documentIds: [a.id] })).status).toBe(200);

    const already = await owner.client.post(items(orgId, "archive"), { documentIds: [a.id, b.id] });
    expect(already.status).toBe(409);
    expect(already.body.error.code).toBe("INVALID_STATE");
    expect(await archivedAtOf(b.id)).toBeNull();

    const unknown = await owner.client.post(items(orgId, "archive"), { documentIds: [b.id, UNKNOWN] });
    expect(unknown.status).toBe(404);
    expect(await archivedAtOf(b.id)).toBeNull();

    const other = await setup();
    await grantArchive(other.orgId);
    const foreign = await uploadDocument(other.owner, other.orgId, { name: "autre.bin", size: 5 * MIB, contentType: BIN });
    const crossing = await owner.client.post(items(orgId, "archive"), { documentIds: [b.id, foreign.id] });
    expect(crossing.status).toBe(404);
    expect(crossing.body.error.code).toBe("DOCUMENT_NOT_FOUND");
    expect(await archivedAtOf(b.id)).toBeNull();
    expect(await archivedAtOf(foreign.id)).toBeNull();
    await expectConsistent(orgId);
    await expectConsistent(other.orgId);
  });

  it("restaurer plusieurs fichiers : tout ou rien selon la place de l'OFFRE, et un fichier non archivé annule le lot", async () => {
    const { owner, orgId } = await setup();
    await grantArchive(orgId);
    const a = await uploadDocument(owner, orgId, { name: "a.bin", size: 60 * MIB, contentType: BIN });
    const b = await uploadDocument(owner, orgId, { name: "b.bin", size: 30 * MIB, contentType: BIN });
    expect((await owner.client.post(items(orgId, "archive"), { documentIds: [a.id, b.id] })).status).toBe(200);
    const live = await uploadDocument(owner, orgId, { name: "actif.bin", size: 50 * MIB, contentType: BIN });

    const refused = await owner.client.post(items(orgId, "restore"), { documentIds: [a.id, b.id] }); // 50 + 90 > 100
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("STORAGE_QUOTA_EXCEEDED");
    expect(await archivedAtOf(a.id)).not.toBeNull();
    expect(await archivedAtOf(b.id)).not.toBeNull();
    expect(await usageOf(orgId)).toMatchObject({ usedBytes: BigInt(50 * MIB), archiveUsedBytes: BigInt(90 * MIB) });

    const notArchived = await owner.client.post(items(orgId, "restore"), { documentIds: [b.id, live.id] });
    expect(notArchived.status).toBe(409);
    expect(await archivedAtOf(b.id)).not.toBeNull();

    const restored = await owner.client.post(items(orgId, "restore"), { documentIds: [b.id] }); // 50 + 30 = 80 : ça tient
    expect(restored.status).toBe(200);
    expect(restored.body.data.restored).toEqual({ documents: 1, bytes: 30 * MIB });
    expect(await archivedAtOf(b.id)).toBeNull();
    expect(await testDb().activityLog.count({ where: { organizationId: orgId, action: "document.restored" } })).toBe(1);
    await expectConsistent(orgId);
  });

  it("l'administrateur le fait, le membre non (même pour ses fichiers) ; les corps invalides sont refusés ; session obligatoire", async () => {
    const { owner, orgId } = await setup();
    await grantPlan(orgId, "BUSINESS");
    await grantArchive(orgId);
    const admin = await addMember(owner, orgId, "ADMIN");
    const member = await addMember(owner, orgId, "MEMBER");
    const document = await uploadDocument(member, orgId);

    expect((await member.client.post(items(orgId, "archive"), { documentIds: [document.id] })).status).toBe(403);
    expect(await archivedAtOf(document.id)).toBeNull();
    expect((await admin.client.post(items(orgId, "archive"), { documentIds: [document.id] })).status).toBe(200);
    expect((await member.client.post(items(orgId, "restore"), { documentIds: [document.id] })).status).toBe(403);
    expect((await admin.client.post(items(orgId, "restore"), { documentIds: [document.id] })).status).toBe(200);

    const tooMany = Array.from({ length: 201 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
    for (const body of [{}, { documentIds: [] }, { documentIds: ["pas-un-uuid"] }, { documentIds: [document.id], extra: 1 }, { documentIds: [document.id], folderIds: [] }, { documentIds: tooMany }]) {
      expect((await owner.client.post(items(orgId, "archive"), body)).status, JSON.stringify(body).slice(0, 60)).toBe(422);
    }
    const anonymous = new ApiClient("198.51.100.77");
    expect((await anonymous.post(items(orgId, "archive"), { documentIds: [document.id] })).status).toBe(401);
  });
});
