import { randomUUID } from "node:crypto";

import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { MAX_PENDING_UPLOADS_PER_ORGANIZATION } from "@/server/config/storage";
import { expireStaleUploads, purgeDeletedDocuments } from "@/server/modules/documents/maintenance.service";
import { clearPermissionCache } from "@/server/modules/permissions/authorization.service";
import { setObjectStorageForTests } from "@/server/modules/storage/object-storage";
import { checkUsageConsistency } from "@/server/modules/storage/quota.service";

import { testDb } from "./helpers/db";
import { GIB, MIB, addMember, createOrg, createUser, freshState, grantPlan, lastInvitationToken, memoryStorage, shutdown, uploadDocument, type TestUser } from "./helpers/fixtures";

beforeEach(async () => {
  await freshState();
  clearPermissionCache();
});
afterAll(shutdown);

const docs = (orgId: string) => `/api/v1/organizations/${orgId}/documents`;

async function setup() {
  const owner = await createUser();
  const orgId = await createOrg(owner);
  return { owner, orgId };
}

const initiate = (user: TestUser, orgId: string, body: Record<string, unknown>) => user.client.post(`${docs(orgId)}/upload/initiate`, body);
const complete = (user: TestUser, orgId: string, documentId: string) => user.client.post(`${docs(orgId)}/upload/complete`, { documentId });

async function usageOf(orgId: string) {
  return testDb().storageUsage.findUniqueOrThrow({ where: { organizationId: orgId } });
}

/** Les compteurs enregistrés doivent toujours être égaux à ce que les documents eux-mêmes disent. */
async function expectConsistent(orgId: string) {
  const check = await checkUsageConsistency(orgId, testDb());
  expect(check.stored, JSON.stringify({ stored: String(check.stored.used), actual: String(check.actual.used) })).toEqual(check.actual);
}

describe("envoi en deux étapes", () => {
  it("initiate réserve la place, choisit la clé S3 côté serveur et ne la montre jamais", async () => {
    const { owner, orgId } = await setup();
    const response = await initiate(owner, orgId, { name: "Rapport annuel 2026.pdf", size: 5 * MIB, contentType: "application/pdf" });
    expect(response.status).toBe(201);
    const { document, upload } = response.body.data;
    expect(document).toMatchObject({ name: "Rapport annuel 2026.pdf", sizeBytes: 5 * MIB, contentType: "application/pdf", status: "PENDING", folderId: null, archived: false });
    expect(upload).toMatchObject({ method: "PUT", headers: { "Content-Type": "application/pdf" } });
    expect(upload.url).toMatch(/^https:\/\/s3\.test\/upload\//);
    expect(new Date(upload.completeBefore).getTime()).toBeGreaterThan(Date.now() + 60 * 60 * 1000);
    expect(JSON.stringify(response.body)).not.toMatch(/tenants\/|storageKey/);

    // La clé est faite d'identifiants aléatoires : jamais du nom du fichier.
    const row = await testDb().document.findUniqueOrThrow({ where: { id: document.id } });
    expect(row.storageKey).toBe(`tenants/${orgId}/files/${document.id}`);
    expect(row.storageKey).not.toMatch(/rapport|pdf/i);
    expect(memoryStorage().uploadRequests[0]).toMatchObject({ key: row.storageKey, sizeBytes: 5 * MIB, contentType: "application/pdf" });

    const usage = await usageOf(orgId);
    expect(usage).toMatchObject({ usedBytes: BigInt(0), reservedBytes: BigInt(5 * MIB) });
    // Un envoi en cours n'est pas un document disponible : absent des listes.
    expect((await owner.client.get(docs(orgId))).body.data.documents).toEqual([]);
    expect((await owner.client.get(`${docs(orgId)}/${document.id}`)).body.data.document.status).toBe("PENDING");
    await expectConsistent(orgId);
  });

  it("complete lit la taille RÉELLE sur S3 : le document devient disponible et la réservation devient de la place utilisée", async () => {
    const { owner, orgId } = await setup();
    const document = await uploadDocument(owner, orgId, { name: "contrat.pdf", size: 3 * MIB });
    expect(document).toMatchObject({ name: "contrat.pdf", sizeBytes: 3 * MIB });

    expect(await usageOf(orgId)).toMatchObject({ usedBytes: BigInt(3 * MIB), reservedBytes: BigInt(0), archiveUsedBytes: BigInt(0) });
    const listed = (await owner.client.get(docs(orgId))).body.data.documents;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: document.id, status: "AVAILABLE", createdBy: { id: owner.id } });
    expect(await testDb().documentUpload.findUniqueOrThrow({ where: { documentId: document.id } })).toMatchObject({ status: "COMPLETED" });
    expect((await testDb().activityLog.findMany({ where: { organizationId: orgId } })).map((entry) => entry.action)).toContain("document.uploaded");
    await expectConsistent(orgId);
  });

  it("répéter complete, même en parallèle, réussit une seule fois sans compter deux fois", async () => {
    const { owner, orgId } = await setup();
    // Plusieurs tours : la course entre deux finalisations ne se produit pas à chaque fois.
    for (let round = 1; round <= 6; round++) {
      const initiated = await initiate(owner, orgId, { name: `a${round}.txt`, size: 2000, contentType: "text/plain" });
      memoryStorage().clientPut(initiated.body.data.upload.url, { size: 2000, contentType: "text/plain" });
      const id = initiated.body.data.document.id as string;

      const results = await Promise.all([complete(owner, orgId, id), complete(owner, orgId, id), complete(owner, orgId, id)]);
      expect(results.map((result) => result.status), `tour ${round}`).toEqual([200, 200, 200]);
      expect((await complete(owner, orgId, id)).status).toBe(200);
    }
    expect(await usageOf(orgId)).toMatchObject({ usedBytes: BigInt(6 * 2000), reservedBytes: BigInt(0) });
    expect(await testDb().activityLog.count({ where: { organizationId: orgId, action: "document.uploaded" } })).toBe(6); // une fois par document
    await expectConsistent(orgId);
  });

  it("complete avant la fin de l'envoi : 409, et l'envoi reste possible", async () => {
    const { owner, orgId } = await setup();
    const initiated = await initiate(owner, orgId, { name: "a.txt", size: 10, contentType: "text/plain" });
    const id = initiated.body.data.document.id as string;
    const early = await complete(owner, orgId, id);
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe("UPLOAD_INVALID");
    expect((await usageOf(orgId)).reservedBytes).toBe(BigInt(10)); // la place reste retenue
    memoryStorage().clientPut(initiated.body.data.upload.url, { size: 10, contentType: "text/plain" });
    expect((await complete(owner, orgId, id)).status).toBe(200);
  });

  it("S3 (comme le faux) refuse un envoi d'une autre taille ou d'un autre type que ceux signés", async () => {
    const { owner, orgId } = await setup();
    const initiated = await initiate(owner, orgId, { name: "a.txt", size: 100, contentType: "text/plain" });
    const url = initiated.body.data.upload.url as string;
    expect(memoryStorage().clientPut(url, { size: 101, contentType: "text/plain" }).status).toBe(403);
    expect(memoryStorage().clientPut(url, { size: 100, contentType: "text/html" }).status).toBe(403);
    expect(memoryStorage().objects.size).toBe(0);
    expect(memoryStorage().clientPut(url, { size: 100, contentType: "text/plain" }).status).toBe(200);
  });

  it("ne fait pas confiance à la taille annoncée : un objet d'une autre taille est refusé, effacé, et la place rendue", async () => {
    const { owner, orgId } = await setup();
    const initiated = await initiate(owner, orgId, { name: "a.bin", size: 1000, contentType: "application/octet-stream" });
    const id = initiated.body.data.document.id as string;
    const key = `tenants/${orgId}/files/${id}`;
    memoryStorage().put(key, { sizeBytes: 99_999_999, contentType: "application/octet-stream" }); // l'objet réel n'est PAS celui annoncé

    const refused = await complete(owner, orgId, id);
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe("UPLOAD_INVALID");
    expect(memoryStorage().deleted).toContain(key);
    expect(memoryStorage().objects.has(key)).toBe(false);
    expect(await usageOf(orgId)).toMatchObject({ usedBytes: BigInt(0), reservedBytes: BigInt(0) });
    expect(await testDb().documentUpload.findUniqueOrThrow({ where: { documentId: id } })).toMatchObject({ status: "FAILED", failureReason: "size_mismatch" });
    expect((await owner.client.get(docs(orgId))).body.data.documents).toEqual([]);
    expect((await complete(owner, orgId, id)).status).toBe(404); // ce document n'existe plus
    await expectConsistent(orgId);
  });

  it("refuse aussi un objet dont le type diffère de celui annoncé", async () => {
    const { owner, orgId } = await setup();
    const initiated = await initiate(owner, orgId, { name: "a.pdf", size: 50, contentType: "application/pdf" });
    const id = initiated.body.data.document.id as string;
    memoryStorage().put(`tenants/${orgId}/files/${id}`, { sizeBytes: 50, contentType: "text/html" });
    const refused = await complete(owner, orgId, id);
    expect(refused.status).toBe(422);
    expect(await testDb().documentUpload.findUniqueOrThrow({ where: { documentId: id } })).toMatchObject({ failureReason: "type_mismatch" });
    expect((await usageOf(orgId)).reservedBytes).toBe(BigInt(0));
  });

  it("une réservation expirée n'est plus finalisable : 410, la place est rendue", async () => {
    const { owner, orgId } = await setup();
    const initiated = await initiate(owner, orgId, { name: "a.txt", size: 777, contentType: "text/plain" });
    const id = initiated.body.data.document.id as string;
    memoryStorage().clientPut(initiated.body.data.upload.url, { size: 777, contentType: "text/plain" });
    await testDb().documentUpload.update({ where: { documentId: id }, data: { expiresAt: new Date(Date.now() - 1000) } });

    const late = await complete(owner, orgId, id);
    expect(late.status).toBe(410);
    expect(late.body.error.code).toBe("UPLOAD_EXPIRED");
    expect(await usageOf(orgId)).toMatchObject({ usedBytes: BigInt(0), reservedBytes: BigInt(0) });
    expect((await owner.client.get(docs(orgId))).body.data.documents).toEqual([]);
    await expectConsistent(orgId);
  });

  it("une panne de S3 à la finalisation donne 503 sans détail et sans rien perdre : on peut réessayer", async () => {
    const { owner, orgId } = await setup();
    const initiated = await initiate(owner, orgId, { name: "a.txt", size: 10, contentType: "text/plain" });
    memoryStorage().clientPut(initiated.body.data.upload.url, { size: 10, contentType: "text/plain" });
    const id = initiated.body.data.document.id as string;

    memoryStorage().failNext = "head";
    const failed = await complete(owner, orgId, id);
    expect(failed.status).toBe(503);
    expect(failed.body.error.code).toBe("STORAGE_UNAVAILABLE");
    expect(JSON.stringify(failed.body)).not.toMatch(/S3 indisponible \(test\)/); // la cause va au journal, jamais au client
    expect((await complete(owner, orgId, id)).status).toBe(200);
  });

  it("sans stockage configuré (ni AWS_REGION ni AWS_S3_BUCKET), la demande d'envoi répond 503 et ne réserve rien", async () => {
    const { owner, orgId } = await setup();
    setObjectStorageForTests(undefined);
    const response = await initiate(owner, orgId, { name: "a.txt", size: 10, contentType: "text/plain" });
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe("STORAGE_UNAVAILABLE");
    expect(await usageOf(orgId)).toMatchObject({ reservedBytes: BigInt(0) });
    expect(await testDb().document.count()).toBe(0);
  });

  it("plafonne les envois en cours d'une organisation, pour qu'une rafale ne bloque pas tout le quota", async () => {
    const { owner, orgId } = await setup();
    for (let i = 0; i < MAX_PENDING_UPLOADS_PER_ORGANIZATION; i++) {
      expect((await initiate(owner, orgId, { name: `f${i}.txt`, size: 1, contentType: "text/plain" })).status, `envoi ${i}`).toBe(201);
    }
    const refused = await initiate(owner, orgId, { name: "de-trop.txt", size: 1, contentType: "text/plain" });
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe("TOO_MANY_PENDING_UPLOADS");
    expect((await usageOf(orgId)).reservedBytes).toBe(BigInt(MAX_PENDING_UPLOADS_PER_ORGANIZATION)); // la demande refusée n'a rien retenu
    await expectConsistent(orgId);
  });
});

describe("quota de stockage", () => {
  it("Starter : 100 Mo, pas un octet de plus", async () => {
    const { owner, orgId } = await setup();
    await uploadDocument(owner, orgId, { name: "a.bin", size: 60 * MIB, contentType: "application/octet-stream" });

    const over = await initiate(owner, orgId, { name: "b.bin", size: 50 * MIB, contentType: "application/octet-stream" });
    expect(over.status).toBe(403);
    expect(over.body.error.code).toBe("STORAGE_QUOTA_EXCEEDED");
    expect(over.body.error.details).toEqual({ limitBytes: 100 * MIB, usedBytes: 60 * MIB, reservedBytes: 0, availableBytes: 40 * MIB, requestedBytes: 50 * MIB });

    await uploadDocument(owner, orgId, { name: "c.bin", size: 40 * MIB, contentType: "application/octet-stream" }); // pile à la limite
    expect((await usageOf(orgId)).usedBytes).toBe(BigInt(100 * MIB));
    expect((await initiate(owner, orgId, { name: "d.bin", size: 1, contentType: "application/octet-stream" })).status).toBe(403);
    await expectConsistent(orgId);
  });

  it("compte aussi la place retenue par les envois en cours", async () => {
    const { owner, orgId } = await setup();
    expect((await initiate(owner, orgId, { name: "a.bin", size: 70 * MIB, contentType: "application/octet-stream" })).status).toBe(201);
    const second = await initiate(owner, orgId, { name: "b.bin", size: 40 * MIB, contentType: "application/octet-stream" });
    expect(second.status).toBe(403);
    expect(second.body.error.details).toMatchObject({ reservedBytes: 70 * MIB, availableBytes: 30 * MIB });
  });

  it("dix demandes simultanées de 30 Mo sur 100 Mo : exactement trois passent, jamais un dépassement", async () => {
    const { owner, orgId } = await setup();
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => initiate(owner, orgId, { name: `f${i}.bin`, size: 30 * MIB, contentType: "application/octet-stream" })));
    const accepted = results.filter((result) => result.status === 201);
    const refused = results.filter((result) => result.status === 403);
    expect(accepted).toHaveLength(3);
    expect(refused).toHaveLength(7);
    for (const result of refused) expect(result.body.error.code).toBe("STORAGE_QUOTA_EXCEEDED");
    expect((await usageOf(orgId)).reservedBytes).toBe(BigInt(90 * MIB));
    await expectConsistent(orgId);
  });

  it("des organisations différentes n'ont jamais le même compteur", async () => {
    const a = await setup();
    const b = await setup();
    await uploadDocument(a.owner, a.orgId, { size: 90 * MIB, contentType: "application/octet-stream" });
    await uploadDocument(b.owner, b.orgId, { size: 90 * MIB, contentType: "application/octet-stream" }); // pas gêné par l'organisation A
    expect((await usageOf(a.orgId)).usedBytes).toBe(BigInt(90 * MIB));
    expect((await usageOf(b.orgId)).usedBytes).toBe(BigInt(90 * MIB));
  });

  it("un abonnement inactif refuse les envois mais jamais les téléchargements", async () => {
    const { owner, orgId } = await setup();
    const document = await uploadDocument(owner, orgId);
    await grantPlan(orgId, "STARTER", { status: "EXPIRED" });

    const refused = await initiate(owner, orgId, { name: "b.pdf", size: 10, contentType: "application/pdf" });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("SUBSCRIPTION_INACTIVE");
    expect((await owner.client.get(`${docs(orgId)}/${document.id}/download`)).status).toBe(200); // pas de prise d'otage
    expect((await owner.client.get(docs(orgId))).body.data.documents).toHaveLength(1);
  });

  it("après une rétrogradation (limite sous l'utilisé) : plus d'envoi, mais rien n'est supprimé et tout reste accessible", async () => {
    const { owner, orgId } = await setup();
    const document = await uploadDocument(owner, orgId, { size: 80 * MIB, contentType: "application/octet-stream" });
    await testDb().subscription.update({ where: { organizationId: orgId }, data: { storageLimitBytes: BigInt(10 * MIB) } });

    expect((await initiate(owner, orgId, { name: "x.bin", size: 1, contentType: "application/octet-stream" })).status).toBe(403);
    expect((await owner.client.get(`${docs(orgId)}/${document.id}/download`)).status).toBe(200);
    expect((await owner.client.get(docs(orgId))).body.data.documents).toHaveLength(1);
    expect((await owner.client.get(`/api/v1/organizations/${orgId}/usage`)).body.data.usage.storage).toMatchObject({ limitBytes: 10 * MIB, usedBytes: 80 * MIB, availableBytes: 0 });

    expect((await owner.client.delete(`${docs(orgId)}/${document.id}`)).status).toBe(200); // supprimer libère de la place
    expect((await usageOf(orgId)).usedBytes).toBe(BigInt(0));
    expect((await initiate(owner, orgId, { name: "x.bin", size: 5 * MIB, contentType: "application/octet-stream" })).status).toBe(201);
  });

  it("une organisation suspendue ne peut ni envoyer ni télécharger, mais sa liste reste lisible", async () => {
    const { owner, orgId } = await setup();
    const document = await uploadDocument(owner, orgId);
    await testDb().organization.update({ where: { id: orgId }, data: { status: "SUSPENDED" } });

    for (const response of [
      await initiate(owner, orgId, { name: "b.pdf", size: 10, contentType: "application/pdf" }),
      await owner.client.get(`${docs(orgId)}/${document.id}/download`),
      await owner.client.delete(`${docs(orgId)}/${document.id}`),
    ]) {
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("ORGANIZATION_SUSPENDED");
    }
    expect((await owner.client.get(docs(orgId))).status).toBe(200);
  });

  it("une offre Business (20 Go) accepte des fichiers que Starter refuse", async () => {
    const { owner, orgId } = await setup();
    const tooBig = { name: "gros.bin", size: 2 * GIB, contentType: "application/octet-stream" };
    expect((await initiate(owner, orgId, tooBig)).status).toBe(403);
    await grantPlan(orgId, "BUSINESS");
    expect((await initiate(owner, orgId, tooBig)).status).toBe(201);
  });
});

describe("ce que l'API accepte", () => {
  it("refuse toute propriété que le client ne doit pas choisir (clé S3, organisation, état, taille finale...)", async () => {
    const { owner, orgId } = await setup();
    const good = { name: "a.txt", size: 10, contentType: "text/plain" };
    for (const extra of [{ storageKey: "tenants/autre/files/x" }, { organizationId: orgId }, { status: "AVAILABLE" }, { sizeBytes: 1 }, { createdById: owner.id }, { archivedAt: "2026-01-01" }]) {
      const response = await initiate(owner, orgId, { ...good, ...extra });
      expect(response.status, JSON.stringify(extra)).toBe(422);
    }
    expect(await testDb().document.count()).toBe(0);
    const initiated = await initiate(owner, orgId, good);
    const response = await owner.client.post(`${docs(orgId)}/upload/complete`, { documentId: initiated.body.data.document.id, sizeBytes: 5, storageKey: "x" });
    expect(response.status).toBe(422);
  });

  it("refuse les noms, tailles et types invalides", async () => {
    const { owner, orgId } = await setup();
    const bad: Array<Record<string, unknown>> = [
      { name: "", size: 10 },
      { name: "   ", size: 10 },
      { name: "a/b.txt", size: 10 },
      { name: "a\\b.txt", size: 10 },
      { name: "..", size: 10 },
      { name: "x".repeat(256), size: 10 },
      { name: "a.txt", size: 0 },
      { name: "a.txt", size: -5 },
      { name: "a.txt", size: 1.5 },
      { name: "a.txt", size: "100" },
      { name: "a.txt", size: 5 * GIB + 1 },
      { name: "a.txt", size: 10, contentType: "pas un type" },
      { name: "a.txt", size: 10, contentType: "text/plain; charset=utf-8" },
      { name: "a.txt", size: 10, contentType: "text/" },
      { name: "a.txt", size: 10, folderId: "pas-un-uuid" },
      { size: 10 },
      { name: 12, size: 10 },
    ];
    for (const body of bad) expect((await initiate(owner, orgId, body)).status, JSON.stringify(body)).toBe(422);
    expect(await testDb().document.count()).toBe(0);
    expect((await owner.client.get(`${docs(orgId)}/pas-un-uuid`)).status).toBe(422);
  });

  it("nettoie le nom (espaces, retours à la ligne, caractères de contrôle) et met le type en minuscules", async () => {
    const { owner, orgId } = await setup();
    const response = await initiate(owner, orgId, { name: "  bilan\n\t2026\u0000.PDF  ", size: 10, contentType: "Application/PDF" });
    expect(response.status).toBe(201);
    expect(response.body.data.document).toMatchObject({ name: "bilan 2026.PDF", contentType: "application/pdf" });
  });

  it("donne application/octet-stream quand le navigateur ne connaît pas le type", async () => {
    const { owner, orgId } = await setup();
    const response = await initiate(owner, orgId, { name: "mystere", size: 10 });
    expect(response.body.data.document.contentType).toBe("application/octet-stream");
    expect(response.body.data.upload.headers).toEqual({ "Content-Type": "application/octet-stream" });
  });

  it("garde les noms d'accents, d'émojis et d'alphabets non latins", async () => {
    const { owner, orgId } = await setup();
    const document = await uploadDocument(owner, orgId, { name: "Résumé été 日本語 🚀.txt", contentType: "text/plain" });
    expect(document.name).toBe("Résumé été 日本語 🚀.txt");
  });
});

describe("droits des rôles", () => {
  it("le membre dépose, télécharge et gère ses propres documents ; l'administrateur voit et gère tout (le partage est dans shares.test.ts)", async () => {
    const { owner, orgId } = await setup();
    await grantPlan(orgId, "BUSINESS");
    const admin = await addMember(owner, orgId, "ADMIN");
    const member = await addMember(owner, orgId, "MEMBER");

    const ownerDoc = await uploadDocument(owner, orgId, { name: "du-proprio.pdf" });
    const memberDoc = await uploadDocument(member, orgId, { name: "du-membre.pdf" });
    await uploadDocument(admin, orgId, { name: "de-ladmin.pdf" });

    // Un document est privé tant qu'il n'est pas partagé : le membre ne voit que les siens, l'administrateur voit tout.
    expect((await member.client.get(docs(orgId))).body.data.documents.map((d: { name: string }) => d.name)).toEqual(["du-membre.pdf"]);
    expect((await admin.client.get(docs(orgId))).body.data.documents).toHaveLength(3);
    expect((await member.client.get(`${docs(orgId)}/${ownerDoc.id}/download`)).status).toBe(404);

    // Les documents des autres, qu'il ne voit pas : introuvables ; une fois partagés, il les lit mais ne les modifie toujours pas.
    expect((await member.client.patch(`${docs(orgId)}/${ownerDoc.id}`, { name: "piraté.pdf" })).status).toBe(404);
    expect((await member.client.delete(`${docs(orgId)}/${ownerDoc.id}`)).status).toBe(404);
    await owner.client.post(`${docs(orgId)}/${ownerDoc.id}/shares`, { recipientIds: [member.id] });
    expect((await member.client.get(`${docs(orgId)}/${ownerDoc.id}/download`)).status).toBe(200);
    expect((await member.client.patch(`${docs(orgId)}/${ownerDoc.id}`, { name: "piraté.pdf" })).status).toBe(403);
    expect((await member.client.delete(`${docs(orgId)}/${ownerDoc.id}`)).status).toBe(403);
    expect((await testDb().document.findUniqueOrThrow({ where: { id: ownerDoc.id } })).name).toBe("du-proprio.pdf");

    // Les siens : permis.
    expect((await member.client.patch(`${docs(orgId)}/${memberDoc.id}`, { name: "renommé.pdf" })).body.data.document.name).toBe("renommé.pdf");

    // L'administrateur gère ceux du membre, et le membre ne peut pas archiver.
    expect((await admin.client.patch(`${docs(orgId)}/${memberDoc.id}`, { name: "par-ladmin.pdf" })).status).toBe(200);
    expect((await member.client.post(`${docs(orgId)}/${ownerDoc.id}/archive`)).status).toBe(403);
    expect((await admin.client.delete(`${docs(orgId)}/${memberDoc.id}`)).status).toBe(200);
  });

  it("un membre ne finalise pas l'envoi d'un autre", async () => {
    const { owner, orgId } = await setup();
    const member = await addMember(owner, orgId, "MEMBER");
    const initiated = await initiate(owner, orgId, { name: "a.txt", size: 10, contentType: "text/plain" });
    memoryStorage().clientPut(initiated.body.data.upload.url, { size: 10, contentType: "text/plain" });
    expect((await complete(member, orgId, initiated.body.data.document.id)).status).toBe(403);
    // Un envoi en cours n'est même pas visible des autres membres.
    expect((await member.client.get(`${docs(orgId)}/${initiated.body.data.document.id}`)).status).toBe(404);
    expect((await owner.client.get(`${docs(orgId)}/${initiated.body.data.document.id}`)).status).toBe(200);
  });

  it("exige une session", async () => {
    const { owner, orgId } = await setup();
    const document = await uploadDocument(owner, orgId);
    const anonymous = owner.client.clone();
    anonymous.sessionToken = undefined;
    for (const [method, path] of [
      ["GET", docs(orgId)],
      ["GET", `${docs(orgId)}/${document.id}`],
      ["GET", `${docs(orgId)}/${document.id}/download`],
      ["POST", `${docs(orgId)}/upload/initiate`],
      ["DELETE", `${docs(orgId)}/${document.id}`],
    ] as const) {
      expect((await anonymous.call(method, path, { body: method === "POST" ? { name: "a", size: 1 } : undefined })).status, `${method} ${path}`).toBe(401);
    }
  });
});

describe("isolation entre organisations", () => {
  it("un document d'une autre organisation répond comme un document inexistant, sur toutes les routes, et rien n'est modifié ni signé", async () => {
    const a = await setup();
    const b = await setup();
    const secret = await uploadDocument(a.owner, a.orgId, { name: "secret.pdf" });

    // Avec l'identifiant d'organisation A : 404 organisation. Avec la sienne (B) et l'identifiant du document A : 404 document.
    const attempts: Array<[string, string, Record<string, unknown> | undefined]> = [
      ["GET", "", undefined],
      ["GET", "/download", undefined],
      ["PATCH", "", { name: "volé.pdf" }],
      ["DELETE", "", undefined],
      ["POST", "/archive", undefined],
      ["POST", "/restore", undefined],
    ];
    for (const [method, suffix, body] of attempts) {
      const viaA = await b.owner.client.call(method, `${docs(a.orgId)}/${secret.id}${suffix}`, { body });
      expect(viaA.status, `${method} via A ${suffix}`).toBe(404);
      expect(viaA.body.error.code).toBe("ORGANIZATION_NOT_FOUND");
      const viaB = await b.owner.client.call(method, `${docs(b.orgId)}/${secret.id}${suffix}`, { body });
      expect(viaB.status, `${method} via B ${suffix}`).toBe(404);
      expect(viaB.body.error.code).toBe("DOCUMENT_NOT_FOUND");
    }
    const finalize = await complete(b.owner, b.orgId, secret.id);
    expect(finalize.status).toBe(404);

    expect(memoryStorage().downloads).toHaveLength(0); // aucune adresse de téléchargement n'a été signée
    expect(memoryStorage().deleted).toHaveLength(0);
    expect(await testDb().document.findUniqueOrThrow({ where: { id: secret.id } })).toMatchObject({ name: "secret.pdf", status: "AVAILABLE", organizationId: a.orgId });
    expect((await b.owner.client.get(docs(b.orgId))).body.data.documents).toEqual([]);
    expect((await b.owner.client.get(`/api/v1/organizations/${b.orgId}/usage`)).body.data.usage.documents.available).toBe(0);
  });

  it("une même personne, membre de deux organisations, ne voit pas dans l'une les documents de l'autre", async () => {
    const a = await setup();
    const other = await setup();
    await grantPlan(other.orgId, "BUSINESS");
    // `a.owner` rejoint l'organisation de `other` comme membre.
    const invited = await other.owner.client.post(`/api/v1/organizations/${other.orgId}/invitations`, { email: a.owner.email, role: "MEMBER" });
    expect(invited.status).toBe(201);
    expect((await a.owner.client.post("/api/v1/invitations/accept", { token: lastInvitationToken(a.owner.email) })).status).toBe(200);

    const inA = await uploadDocument(a.owner, a.orgId, { name: "dans-A.pdf" });
    const inOther = await uploadDocument(other.owner, other.orgId, { name: "dans-autre.pdf" });

    expect((await a.owner.client.get(`${docs(other.orgId)}/${inA.id}`)).status).toBe(404);
    expect((await a.owner.client.get(`${docs(a.orgId)}/${inOther.id}`)).status).toBe(404);
    expect((await a.owner.client.get(docs(a.orgId))).body.data.documents.map((d: { name: string }) => d.name)).toEqual(["dans-A.pdf"]);
    // Dans l'organisation d'à côté il n'est que MEMBRE : il n'y voit que ses propres documents (aucun), pas ceux du propriétaire.
    expect((await a.owner.client.get(docs(other.orgId))).body.data.documents).toEqual([]);
    expect((await other.owner.client.get(docs(other.orgId))).body.data.documents.map((d: { name: string }) => d.name)).toEqual(["dans-autre.pdf"]);
  });

  it("une clé S3 incohérente avec l'organisation bloque l'accès au lieu de signer n'importe quoi", async () => {
    const a = await setup();
    const b = await setup();
    const document = await uploadDocument(a.owner, a.orgId);
    // Base corrompue ou modifiée à la main : la clé pointe vers l'espace d'une autre organisation. (La base interdit déjà deux documents
    // avec la même clé : c'est une première barrière, celle-ci est la seconde.)
    await testDb().document.update({ where: { id: document.id }, data: { storageKey: `tenants/${b.orgId}/files/${randomUUID()}` } });

    const response = await a.owner.client.get(`${docs(a.orgId)}/${document.id}/download`);
    expect(response.status).toBe(500);
    expect(memoryStorage().downloads).toHaveLength(0);
  });
});

describe("lecture et téléchargement", () => {
  it("télécharger vérifie les droits, signe une adresse courte pour la bonne clé et garde une trace", async () => {
    const { owner, orgId } = await setup();
    const document = await uploadDocument(owner, orgId, { name: "Facture mars.pdf", size: 4321, contentType: "application/pdf" });

    const response = await owner.client.get(`${docs(orgId)}/${document.id}/download`);
    expect(response.status).toBe(200);
    expect(response.body.data.download).toMatchObject({ filename: "Facture mars.pdf", contentType: "application/pdf", sizeBytes: 4321 });
    expect(response.body.data.download.url).toMatch(/^https:\/\/s3\.test\/download\//);
    expect(memoryStorage().downloads).toEqual([{ key: `tenants/${orgId}/files/${document.id}`, filename: "Facture mars.pdf", expiresInSeconds: 60 }]);
    expect(new Date(response.body.data.download.expiresAt).getTime()).toBeLessThan(Date.now() + 61_000);
    expect(JSON.stringify(response.body)).not.toMatch(/tenants\/|storageKey/);
    expect(await testDb().activityLog.count({ where: { organizationId: orgId, action: "document.downloaded", resourceId: document.id } })).toBe(1);
  });

  it("un envoi non finalisé ne se télécharge pas", async () => {
    const { owner, orgId } = await setup();
    const initiated = await initiate(owner, orgId, { name: "a.txt", size: 10, contentType: "text/plain" });
    memoryStorage().clientPut(initiated.body.data.upload.url, { size: 10, contentType: "text/plain" });
    const response = await owner.client.get(`${docs(orgId)}/${initiated.body.data.document.id}/download`);
    expect(response.status).toBe(404);
    expect(memoryStorage().downloads).toHaveLength(0);
  });

  it("pagine du plus récent au plus ancien, sans doublon ni oubli (le détail est dans documents-list.test.ts)", async () => {
    const { owner, orgId } = await setup();
    for (let i = 1; i <= 5; i++) await uploadDocument(owner, orgId, { name: `doc${i}.txt`, contentType: "text/plain" });

    const names: string[] = [];
    for (let page = 1; page <= 3; page++) {
      const response = await owner.client.get(`${docs(orgId)}?pageSize=2&page=${page}`);
      expect(response.status).toBe(200);
      expect(response.body.meta).toEqual({ page, pageSize: 2, total: 5, totalPages: 3 });
      names.push(...response.body.data.documents.map((d: { name: string }) => d.name));
    }
    expect(names).toEqual(["doc5.txt", "doc4.txt", "doc3.txt", "doc2.txt", "doc1.txt"]);
  });

  it("cherche dans le nom sans tenir compte de la casse, et prend % et _ pour des caractères ordinaires", async () => {
    const { owner, orgId } = await setup();
    await uploadDocument(owner, orgId, { name: "Rapport.pdf" });
    await uploadDocument(owner, orgId, { name: "remise 50%.pdf" });
    await uploadDocument(owner, orgId, { name: "a_b.pdf" });
    const find = async (q: string) => (await owner.client.get(`${docs(orgId)}?q=${encodeURIComponent(q)}`)).body.data.documents.map((d: { name: string }) => d.name).sort();
    expect(await find("RAPPORT")).toEqual(["Rapport.pdf"]);
    expect(await find("%")).toEqual(["remise 50%.pdf"]);
    expect(await find("_")).toEqual(["a_b.pdf"]);
    expect(await find("introuvable")).toEqual([]);
  });

  it("le détail d'un document ne contient que ce qu'il faut montrer", async () => {
    const { owner, orgId } = await setup();
    const document = await uploadDocument(owner, orgId);
    const response = await owner.client.get(`${docs(orgId)}/${document.id}`);
    expect(Object.keys(response.body.data.document).sort()).toEqual(["archived", "archivedAt", "contentType", "createdAt", "createdBy", "folderId", "id", "name", "sizeBytes", "status", "updatedAt"]);
    expect(Object.keys(response.body.data.document.createdBy).sort()).toEqual(["id", "name"]);
  });

  it("l'usage montre le stockage de l'offre, l'archive absente et le nombre de documents", async () => {
    const { owner, orgId } = await setup();
    await uploadDocument(owner, orgId, { size: 10 * MIB, contentType: "application/octet-stream" });
    await initiate(owner, orgId, { name: "en-cours.bin", size: 5 * MIB });
    const usage = (await owner.client.get(`/api/v1/organizations/${orgId}/usage`)).body.data.usage;
    expect(usage).toEqual({
      storage: { limitBytes: 100 * MIB, usedBytes: 10 * MIB, reservedBytes: 5 * MIB, availableBytes: 85 * MIB },
      archive: null,
      documents: { available: 1, archived: 0 },
    });
  });
});

describe("renommer et déplacer", () => {
  it("renomme un document et garde une trace, sans toucher à S3", async () => {
    const { owner, orgId } = await setup();
    const document = await uploadDocument(owner, orgId, { name: "ancien.pdf" });
    const response = await owner.client.patch(`${docs(orgId)}/${document.id}`, { name: "  nouveau nom.pdf " });
    expect(response.status).toBe(200);
    expect(response.body.data.document.name).toBe("nouveau nom.pdf");
    const entry = await testDb().activityLog.findFirstOrThrow({ where: { organizationId: orgId, action: "document.renamed" } });
    expect(entry.metadata).toMatchObject({ from: "ancien.pdf", to: "nouveau nom.pdf" });
    expect(memoryStorage().deleted).toHaveLength(0);
    expect((await testDb().document.findUniqueOrThrow({ where: { id: document.id } })).storageKey).toBe(`tenants/${orgId}/files/${document.id}`); // la clé ne bouge jamais
  });

  it("refuse une modification vide, un nom invalide, et un document encore en cours d'envoi", async () => {
    const { owner, orgId } = await setup();
    const document = await uploadDocument(owner, orgId);
    expect((await owner.client.patch(`${docs(orgId)}/${document.id}`, {})).status).toBe(422);
    expect((await owner.client.patch(`${docs(orgId)}/${document.id}`, { name: "a/b" })).status).toBe(422);
    expect((await owner.client.patch(`${docs(orgId)}/${document.id}`, { status: "DELETED" })).status).toBe(422);
    expect((await owner.client.patch(`${docs(orgId)}/${document.id}`, { storageKey: "x" })).status).toBe(422);

    const pending = await initiate(owner, orgId, { name: "p.txt", size: 10, contentType: "text/plain" });
    const response = await owner.client.patch(`${docs(orgId)}/${pending.body.data.document.id}`, { name: "q.txt" });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("INVALID_STATE");
  });
});

describe("suppression", () => {
  it("est logique : le document disparaît tout de suite et sa place est rendue, le fichier S3 reste le temps de la conservation", async () => {
    const { owner, orgId } = await setup();
    const document = await uploadDocument(owner, orgId, { size: 7 * MIB, contentType: "application/octet-stream" });
    const key = `tenants/${orgId}/files/${document.id}`;

    const response = await owner.client.delete(`${docs(orgId)}/${document.id}`);
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({ deleted: true });

    expect((await owner.client.get(`${docs(orgId)}/${document.id}`)).status).toBe(404);
    expect((await owner.client.get(`${docs(orgId)}/${document.id}/download`)).status).toBe(404);
    expect((await owner.client.get(docs(orgId))).body.data.documents).toEqual([]);
    expect((await owner.client.delete(`${docs(orgId)}/${document.id}`)).status).toBe(404); // deux fois : introuvable
    expect((await usageOf(orgId)).usedBytes).toBe(BigInt(0));
    expect(memoryStorage().objects.has(key)).toBe(true); // pas encore effacé de S3
    const row = await testDb().document.findUniqueOrThrow({ where: { id: document.id } });
    expect(row.status).toBe("DELETED");
    expect(row.purgeAfter!.getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);
    expect(row.deletedById).toBe(owner.id);
    await expectConsistent(orgId);
  });

  it("supprimer un envoi en cours rend la place retenue", async () => {
    const { owner, orgId } = await setup();
    const initiated = await initiate(owner, orgId, { name: "a.bin", size: 9 * MIB, contentType: "application/octet-stream" });
    expect((await usageOf(orgId)).reservedBytes).toBe(BigInt(9 * MIB));
    expect((await owner.client.delete(`${docs(orgId)}/${initiated.body.data.document.id}`)).status).toBe(200);
    expect(await usageOf(orgId)).toMatchObject({ reservedBytes: BigInt(0), usedBytes: BigInt(0) });
    expect(await testDb().documentUpload.findUniqueOrThrow({ where: { documentId: initiated.body.data.document.id } })).toMatchObject({ status: "FAILED", failureReason: "deleted" });
    expect((await complete(owner, orgId, initiated.body.data.document.id)).status).toBe(404);
    await expectConsistent(orgId);
  });

  it("la maintenance n'efface de S3 qu'après le délai de conservation, et seulement ce qui appartient à l'organisation", async () => {
    const { owner, orgId } = await setup();
    const document = await uploadDocument(owner, orgId);
    const key = `tenants/${orgId}/files/${document.id}`;
    await owner.client.delete(`${docs(orgId)}/${document.id}`);

    expect(await purgeDeletedDocuments(new Date())).toEqual({ purged: 0, failed: 0 });
    expect(memoryStorage().objects.has(key)).toBe(true);

    const later = new Date(Date.now() + 8 * 86_400_000);
    expect(await purgeDeletedDocuments(later)).toEqual({ purged: 1, failed: 0 });
    expect(memoryStorage().deleted).toEqual([key]);
    expect(memoryStorage().objects.has(key)).toBe(false);
    expect((await testDb().document.findUniqueOrThrow({ where: { id: document.id } })).purgedAt).not.toBeNull();
    expect(await testDb().activityLog.count({ where: { organizationId: orgId, action: "document.purged" } })).toBe(1);
    expect(await purgeDeletedDocuments(later)).toEqual({ purged: 0, failed: 0 }); // rejouable sans effet
  });

  it("un échec S3 pendant l'effacement est retenté au passage suivant, sans bloquer les autres", async () => {
    const { owner, orgId } = await setup();
    const first = await uploadDocument(owner, orgId, { name: "un.pdf" });
    const second = await uploadDocument(owner, orgId, { name: "deux.pdf" });
    await owner.client.delete(`${docs(orgId)}/${first.id}`);
    await owner.client.delete(`${docs(orgId)}/${second.id}`);
    const later = new Date(Date.now() + 8 * 86_400_000);

    memoryStorage().failNext = "delete";
    const attempt = await purgeDeletedDocuments(later);
    expect(attempt).toEqual({ purged: 1, failed: 1 });
    expect(await purgeDeletedDocuments(later)).toEqual({ purged: 1, failed: 0 });
    expect(memoryStorage().objects.size).toBe(0);
  });

  it("refuse d'effacer un objet dont la clé ne correspond pas à l'organisation du document", async () => {
    const a = await setup();
    const b = await setup();
    const document = await uploadDocument(a.owner, a.orgId);
    const victimKey = `tenants/${b.orgId}/files/${randomUUID()}`;
    memoryStorage().put(victimKey, { sizeBytes: 10, contentType: "text/plain" }); // un objet qui appartient à l'organisation B
    await a.owner.client.delete(`${docs(a.orgId)}/${document.id}`);
    await testDb().document.update({ where: { id: document.id }, data: { storageKey: victimKey } }); // clé détournée vers l'objet d'une autre organisation

    const result = await purgeDeletedDocuments(new Date(Date.now() + 8 * 86_400_000));
    expect(result).toEqual({ purged: 0, failed: 1 });
    expect(memoryStorage().deleted).toHaveLength(0);
    expect(memoryStorage().objects.has(victimKey)).toBe(true);
  });

  it("la maintenance abandonne les envois jamais finalisés : place rendue, objet orphelin effacé", async () => {
    const { owner, orgId } = await setup();
    const initiated = await initiate(owner, orgId, { name: "abandonne.bin", size: 12 * MIB, contentType: "application/octet-stream" });
    const id = initiated.body.data.document.id as string;
    const key = `tenants/${orgId}/files/${id}`;
    memoryStorage().clientPut(initiated.body.data.upload.url, { size: 12 * MIB, contentType: "application/octet-stream" }); // envoyé mais jamais finalisé
    const fresh = await initiate(owner, orgId, { name: "recent.bin", size: 1 * MIB, contentType: "application/octet-stream" });

    expect(await expireStaleUploads(new Date())).toBe(0); // rien d'expiré pour l'instant
    const later = new Date(Date.now() + 3 * 3600_000); // après la réservation de 2 heures
    expect(await expireStaleUploads(later)).toBe(2);
    expect(await usageOf(orgId)).toMatchObject({ reservedBytes: BigInt(0), usedBytes: BigInt(0) });
    expect(await purgeDeletedDocuments(later)).toMatchObject({ purged: 2, failed: 0 });
    expect(memoryStorage().objects.has(key)).toBe(false);
    expect(fresh.status).toBe(201);
    expect((await owner.client.get(docs(orgId))).body.data.documents).toEqual([]);
    await expectConsistent(orgId);
  });

  it("l'historique ne contient ni clé S3 ni contenu, seulement des faits", async () => {
    const { owner, orgId } = await setup();
    const document = await uploadDocument(owner, orgId, { name: "bilan.pdf" });
    await owner.client.get(`${docs(orgId)}/${document.id}/download`);
    await owner.client.patch(`${docs(orgId)}/${document.id}`, { name: "bilan-2.pdf" });
    await owner.client.delete(`${docs(orgId)}/${document.id}`);
    const entries = await testDb().activityLog.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: "asc" } });
    expect(entries.map((entry) => entry.action)).toEqual(expect.arrayContaining(["document.uploaded", "document.downloaded", "document.renamed", "document.deleted"]));
    expect(JSON.stringify(entries)).not.toMatch(/tenants\/|storageKey|s3\.test/);
    for (const entry of entries.filter((candidate) => candidate.action.startsWith("document."))) expect(entry.ipAddress).toBeNull();
  });
});
