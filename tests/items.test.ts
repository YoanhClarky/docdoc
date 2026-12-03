import { unzipSync } from "fflate";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { MAX_FOLDER_DEPTH, MAX_ZIP_FILES } from "@/server/config/storage";
import { clearPermissionCache } from "@/server/modules/permissions/authorization.service";
import { purgeDownloadTickets } from "@/server/modules/documents/maintenance.service";
import { checkUsageConsistency } from "@/server/modules/storage/quota.service";

import { ApiClient } from "./helpers/api-client";
import { testDb } from "./helpers/db";
import { GIB, MIB, addMember, createOrg, createUser, freshState, grantArchive, grantPlan, memoryStorage, shutdown, uploadDocument, type TestUser } from "./helpers/fixtures";

beforeEach(async () => {
  await freshState();
  clearPermissionCache();
});
afterAll(shutdown);

const org = (orgId: string, rest = "") => `/api/v1/organizations/${orgId}${rest}`;

async function setup() {
  const owner = await createUser({ name: "Olivia Owner" });
  const orgId = await createOrg(owner);
  await grantPlan(orgId, "BUSINESS");
  const member = await addMember(owner, orgId, "MEMBER", { name: "Marie Membre" });
  return { owner, member, orgId };
}

async function folder(user: TestUser, orgId: string, name: string, parentId: string | null = null): Promise<string> {
  const response = await user.client.post(org(orgId, "/folders"), { name, parentId });
  if (response.status !== 201) throw new Error(`dossier « ${name} » : ${response.status} ${JSON.stringify(response.body)}`);
  return response.body.data.folder.id as string;
}

const move = (user: TestUser, orgId: string, body: Record<string, unknown>) => user.client.post(org(orgId, "/items/move"), body);
const copy = (user: TestUser, orgId: string, body: Record<string, unknown>) => user.client.post(org(orgId, "/items/copy"), body);
const remove = (user: TestUser, orgId: string, body: Record<string, unknown>) => user.client.post(org(orgId, "/items/delete"), body);
const folderOf = async (documentId: string) => (await testDb().document.findUniqueOrThrow({ where: { id: documentId } })).folderId;
const consistent = async (orgId: string) => expect((await checkUsageConsistency(orgId)).consistent).toBe(true);

describe("déplacer", () => {
  it("déplace des fichiers et des dossiers d'un coup, jusqu'à la racine, et l'écrit dans l'historique", async () => {
    const { owner, orgId } = await setup();
    const target = await folder(owner, orgId, "Archives 2026");
    const sub = await folder(owner, orgId, "Factures");
    const a = await uploadDocument(owner, orgId, { name: "a.pdf" });
    const b = await uploadDocument(owner, orgId, { name: "b.pdf" });

    const response = await move(owner, orgId, { documentIds: [a.id, b.id], folderIds: [sub], targetFolderId: target });
    expect(response.status).toBe(200);
    expect(response.body.data.moved).toEqual({ documents: 2, folders: 1 });
    expect(await folderOf(a.id)).toBe(target);
    expect((await testDb().folder.findUniqueOrThrow({ where: { id: sub } })).parentId).toBe(target);

    const back = await move(owner, orgId, { documentIds: [a.id], folderIds: [], targetFolderId: null });
    expect(back.body.data.moved).toEqual({ documents: 1, folders: 0 });
    expect(await folderOf(a.id)).toBeNull();

    const actions = (await testDb().activityLog.findMany({ where: { organizationId: orgId, action: { in: ["document.moved", "folder.moved"] } } })).map((row) => row.action);
    expect(actions.filter((action) => action === "document.moved")).toHaveLength(3);
    expect(actions.filter((action) => action === "folder.moved")).toHaveLength(1);
  });

  it("est tout ou rien : un fichier d'un autre membre dans la sélection fait tout refuser, rien ne bouge", async () => {
    const { owner, member, orgId } = await setup();
    const target = await folder(owner, orgId, "Cible");
    const mine = await uploadDocument(member, orgId, { name: "le-mien.pdf" });
    const theirs = await uploadDocument(owner, orgId, { name: "celui-de-olivia.pdf" });
    await owner.client.post(org(orgId, `/documents/${theirs.id}/shares`), { recipientIds: [member.id] }); // visible, mais pas modifiable

    const refused = await move(member, orgId, { documentIds: [mine.id, theirs.id], folderIds: [], targetFolderId: target });
    expect(refused.status).toBe(403);
    expect(await folderOf(mine.id)).toBeNull();
    expect(await folderOf(theirs.id)).toBeNull();

    expect((await move(member, orgId, { documentIds: [mine.id], folderIds: [], targetFolderId: target })).status).toBe(200); // le sien seul passe
  });

  it("un simple membre ne déplace pas de dossier (folders.manage), un fichier privé d'un autre répond comme un fichier inexistant", async () => {
    const { owner, member, orgId } = await setup();
    const some = await folder(owner, orgId, "Projet");
    const secret = await uploadDocument(owner, orgId, { name: "prive.pdf" });
    expect((await move(member, orgId, { documentIds: [], folderIds: [some], targetFolderId: null })).status).toBe(403);
    const hidden = await move(member, orgId, { documentIds: [secret.id], folderIds: [], targetFolderId: null });
    const unknown = await move(member, orgId, { documentIds: ["00000000-0000-4000-8000-0000000000aa"], folderIds: [], targetFolderId: null });
    expect(hidden.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(hidden.body.error.code).toBe(unknown.body.error.code);
  });

  it("refuse un dossier dans lui-même ou dans un sous-dossier, une imbrication trop profonde, un nom de dossier déjà pris, et une sélection incohérente", async () => {
    const { owner, orgId } = await setup();
    const parent = await folder(owner, orgId, "Parent");
    const child = await folder(owner, orgId, "Enfant", parent);
    const itself = await move(owner, orgId, { documentIds: [], folderIds: [parent], targetFolderId: parent });
    const below = await move(owner, orgId, { documentIds: [], folderIds: [parent], targetFolderId: child });
    expect(itself.status).toBe(400);
    expect(below.status).toBe(400);

    // profondeur : une chaîne de MAX_FOLDER_DEPTH dossiers, puis un dossier avec un enfant qu'on tente d'y poser
    let last: string | null = null;
    for (let level = 1; level <= MAX_FOLDER_DEPTH; level++) last = await folder(owner, orgId, `Niveau ${level}`, last);
    const loose = await folder(owner, orgId, "Isolé");
    await folder(owner, orgId, "Petit", loose);
    expect((await move(owner, orgId, { documentIds: [], folderIds: [loose], targetFolderId: last })).status).toBe(400);

    // noms : « Parent » existe déjà à la racine, on y apporte un autre « parent » depuis un sous-dossier
    const other = await folder(owner, orgId, "parent", child);
    const conflict = await move(owner, orgId, { documentIds: [], folderIds: [other], targetFolderId: null });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe("NAME_ALREADY_USED");
    expect(conflict.body.error.details.names).toEqual(["parent"]);

    // sélection incohérente : un dossier ET un fichier qu'il contient
    const inside = await uploadDocument(owner, orgId, { name: "dedans.pdf", folderId: parent });
    expect((await move(owner, orgId, { documentIds: [inside.id], folderIds: [parent], targetFolderId: null })).status).toBe(400);
    expect(await folderOf(inside.id)).toBe(parent);
  });

  it("n'atteint jamais une autre organisation : fichier, dossier ou cible d'ailleurs répondent 404", async () => {
    const { owner, orgId } = await setup();
    const stranger = await createUser({ name: "Étienne Étranger" });
    const otherOrg = await createOrg(stranger, "Ailleurs");
    const foreignDocument = await uploadDocument(stranger, otherOrg, { name: "etranger.pdf" });
    const foreignFolder = await folder(stranger, otherOrg, "Etranger");
    const mine = await uploadDocument(owner, orgId, { name: "mien.pdf" });
    expect((await move(owner, orgId, { documentIds: [foreignDocument.id], folderIds: [], targetFolderId: null })).status).toBe(404);
    expect((await move(owner, orgId, { documentIds: [], folderIds: [foreignFolder], targetFolderId: null })).status).toBe(404);
    expect((await move(owner, orgId, { documentIds: [mine.id], folderIds: [], targetFolderId: foreignFolder })).status).toBe(404);
    expect(await folderOf(mine.id)).toBeNull();
  });

  it("refuse un fichier archivé, et valide strictement la requête", async () => {
    const { owner, orgId } = await setup();
    await grantArchive(orgId);
    const archived = await uploadDocument(owner, orgId, { name: "archive.pdf" });
    expect((await owner.client.post(org(orgId, `/documents/${archived.id}/archive`))).status).toBe(200);
    const target = await folder(owner, orgId, "Cible");
    const refused = await move(owner, orgId, { documentIds: [archived.id], folderIds: [], targetFolderId: target });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe("INVALID_STATE");

    const one = await uploadDocument(owner, orgId, { name: "un.pdf" });
    for (const body of [{}, { documentIds: [], folderIds: [], targetFolderId: null }, { documentIds: [one.id] }, { documentIds: [one.id], targetFolderId: null, organizationId: orgId }, { documentIds: ["pas-un-uuid"], targetFolderId: null }, { documentIds: [one.id], targetFolderId: "pas-un-uuid" }, { documentIds: Array.from({ length: 201 }, () => one.id), targetFolderId: null }]) {
      expect((await move(owner, orgId, body)).status, JSON.stringify(body).slice(0, 80)).toBe(422);
    }
    expect((await new ApiClient("198.51.100.99").post(org(orgId, "/items/move"), { documentIds: [one.id], targetFolderId: null })).status).toBe(401);
  });
});

describe("supprimer", () => {
  it("supprime des fichiers et rend leur place", async () => {
    const { owner, orgId } = await setup();
    const a = await uploadDocument(owner, orgId, { name: "a.bin", size: 4 * MIB, contentType: "application/octet-stream" });
    const b = await uploadDocument(owner, orgId, { name: "b.bin", size: 2 * MIB, contentType: "application/octet-stream" });
    const response = await remove(owner, orgId, { documentIds: [a.id, b.id], folderIds: [] });
    expect(response.status).toBe(200);
    expect(response.body.data.deleted).toEqual({ documents: 2, folders: 0 });
    expect((await testDb().document.findMany({ where: { id: { in: [a.id, b.id] } } })).every((row) => row.status === "DELETED")).toBe(true);
    expect((await testDb().storageUsage.findUniqueOrThrow({ where: { organizationId: orgId } })).usedBytes).toBe(BigInt(0));
    await consistent(orgId);
  });

  it("supprime un dossier AVEC tout son contenu, sous-dossiers compris, sans rien laisser derrière", async () => {
    const { owner, member, orgId } = await setup();
    const root = await folder(owner, orgId, "Projet");
    const sub = await folder(owner, orgId, "Sous-projet", root);
    const deep = await folder(owner, orgId, "Profond", sub);
    const x = await uploadDocument(owner, orgId, { name: "x.bin", size: 1000, contentType: "application/octet-stream", folderId: root });
    const y = await uploadDocument(member, orgId, { name: "y-de-marie.bin", size: 2000, contentType: "application/octet-stream", folderId: deep });
    const keep = await uploadDocument(owner, orgId, { name: "reste.bin", size: 500, contentType: "application/octet-stream" });

    const response = await remove(owner, orgId, { documentIds: [], folderIds: [root] });
    expect(response.status).toBe(200);
    expect(response.body.data.deleted).toEqual({ documents: 2, folders: 3 }); // y est à Marie : le gestionnaire la supprime aussi (c'est son rôle)
    expect(await testDb().folder.count({ where: { organizationId: orgId } })).toBe(0);
    expect((await testDb().document.findUniqueOrThrow({ where: { id: x.id } })).status).toBe("DELETED");
    expect((await testDb().document.findUniqueOrThrow({ where: { id: y.id } })).status).toBe("DELETED");
    expect((await testDb().document.findUniqueOrThrow({ where: { id: keep.id } })).status).toBe("AVAILABLE");
    expect((await testDb().storageUsage.findUniqueOrThrow({ where: { organizationId: orgId } })).usedBytes).toBe(BigInt(500));
    await consistent(orgId);
    expect(await testDb().activityLog.count({ where: { organizationId: orgId, action: "folder.deleted" } })).toBe(3);
  });

  it("supprimer un dossier exige de gérer les dossiers ET les documents des autres ; un membre ne supprime que ses fichiers, et tout ou rien", async () => {
    const { owner, member, orgId } = await setup();
    const some = await folder(owner, orgId, "Projet");
    const mine = await uploadDocument(member, orgId, { name: "le-mien.pdf" });
    const theirs = await uploadDocument(owner, orgId, { name: "celui-de-olivia.pdf" });
    await owner.client.post(org(orgId, `/documents/${theirs.id}/shares`), { recipientIds: [member.id] });

    expect((await remove(member, orgId, { documentIds: [], folderIds: [some] })).status).toBe(403);
    expect((await remove(member, orgId, { documentIds: [mine.id, theirs.id], folderIds: [] })).status).toBe(403);
    expect((await testDb().document.findUniqueOrThrow({ where: { id: mine.id } })).status).toBe("AVAILABLE"); // rien n'a été supprimé
    expect((await remove(member, orgId, { documentIds: [mine.id], folderIds: [] })).status).toBe(200);
    expect(await testDb().folder.count({ where: { id: some } })).toBe(1);
  });

  it("supprime aussi les envois en cours d'un dossier et rend la place qu'ils retenaient", async () => {
    const { owner, orgId } = await setup();
    const some = await folder(owner, orgId, "Projet");
    const initiated = await owner.client.post(org(orgId, "/documents/upload/initiate"), { name: "en-cours.bin", size: 3 * MIB, contentType: "application/octet-stream", folderId: some });
    expect(initiated.status).toBe(201);
    expect((await testDb().storageUsage.findUniqueOrThrow({ where: { organizationId: orgId } })).reservedBytes).toBe(BigInt(3 * MIB));
    expect((await remove(owner, orgId, { documentIds: [], folderIds: [some] })).status).toBe(200);
    expect((await testDb().storageUsage.findUniqueOrThrow({ where: { organizationId: orgId } })).reservedBytes).toBe(BigInt(0));
    await consistent(orgId);
  });

  it("n'atteint jamais une autre organisation", async () => {
    const { owner, orgId } = await setup();
    const stranger = await createUser({ name: "Étienne Étranger" });
    const otherOrg = await createOrg(stranger, "Ailleurs");
    const foreignDocument = await uploadDocument(stranger, otherOrg, { name: "etranger.pdf" });
    const foreignFolder = await folder(stranger, otherOrg, "Etranger");
    expect((await remove(owner, orgId, { documentIds: [foreignDocument.id], folderIds: [] })).status).toBe(404);
    expect((await remove(owner, orgId, { documentIds: [], folderIds: [foreignFolder] })).status).toBe(404);
    expect((await testDb().document.findUniqueOrThrow({ where: { id: foreignDocument.id } })).status).toBe("AVAILABLE");
    expect(await testDb().folder.count({ where: { id: foreignFolder } })).toBe(1);
  });
});

describe("copier", () => {
  it("copie un fichier dans le même dossier sous « (copie) », chez S3, pour la personne qui copie, en comptant la place", async () => {
    const { owner, member, orgId } = await setup();
    const original = await uploadDocument(owner, orgId, { name: "contrat.pdf", content: Buffer.from("%PDF-contenu-reel") });
    await owner.client.post(org(orgId, `/documents/${original.id}/shares`), { recipientIds: [member.id] });

    const response = await copy(member, orgId, { documentIds: [original.id], folderIds: [], targetFolderId: null });
    expect(response.status).toBe(201);
    expect(response.body.data.copied).toEqual({ documents: 1, folders: 0, bytes: original.sizeBytes });

    const copies = await testDb().document.findMany({ where: { organizationId: orgId, name: "contrat (copie).pdf" } });
    expect(copies).toHaveLength(1);
    const copied = copies[0]!;
    expect(copied.status).toBe("AVAILABLE");
    expect(copied.id).not.toBe(original.id);
    expect(copied.storageKey).toBe(`tenants/${orgId}/files/${copied.id}`);
    expect(copied.createdById).toBe(member.id); // la copie est à Marie
    expect(copied.sizeBytes).toBe(BigInt(original.sizeBytes));
    expect(memoryStorage().copies).toHaveLength(1);
    expect(memoryStorage().bodies.get(copied.storageKey)?.toString()).toBe("%PDF-contenu-reel");
    expect((await testDb().documentShare.count({ where: { documentId: copied.id } }))).toBe(0); // les partages ne sont pas copiés
    expect((await testDb().storageUsage.findUniqueOrThrow({ where: { organizationId: orgId } })).usedBytes).toBe(BigInt(original.sizeBytes * 2));
    await consistent(orgId);

    const again = await copy(member, orgId, { documentIds: [original.id], folderIds: [], targetFolderId: null });
    expect(again.status).toBe(201);
    expect(await testDb().document.count({ where: { organizationId: orgId, name: "contrat (copie 2).pdf" } })).toBe(1);
  });

  it("copie un dossier avec tous ses sous-dossiers et fichiers, sous un nom libre", async () => {
    const { owner, orgId } = await setup();
    const root = await folder(owner, orgId, "Projet");
    const sub = await folder(owner, orgId, "Docs", root);
    await uploadDocument(owner, orgId, { name: "a.pdf", folderId: root, content: Buffer.from("aaaa") });
    await uploadDocument(owner, orgId, { name: "b.pdf", folderId: sub, content: Buffer.from("bbbbbb") });
    const dest = await folder(owner, orgId, "Sauvegarde");

    const response = await copy(owner, orgId, { documentIds: [], folderIds: [root], targetFolderId: dest });
    expect(response.status).toBe(201);
    expect(response.body.data.copied).toEqual({ documents: 2, folders: 2, bytes: 10 });
    const copiedRoot = await testDb().folder.findFirstOrThrow({ where: { organizationId: orgId, parentId: dest, name: "Projet" } });
    const copiedSub = await testDb().folder.findFirstOrThrow({ where: { organizationId: orgId, parentId: copiedRoot.id, name: "Docs" } });
    expect(await testDb().document.count({ where: { folderId: copiedRoot.id, name: "a.pdf", status: "AVAILABLE" } })).toBe(1);
    expect(await testDb().document.count({ where: { folderId: copiedSub.id, name: "b.pdf", status: "AVAILABLE" } })).toBe(1);
    expect(await testDb().folder.count({ where: { id: root } })).toBe(1); // l'original n'a pas bougé
    await consistent(orgId);

    // Copier dans le même dossier parent : le nom est rendu libre.
    const sameParent = await copy(owner, orgId, { documentIds: [], folderIds: [root], targetFolderId: null });
    expect(sameParent.status).toBe(201);
    expect(await testDb().folder.count({ where: { organizationId: orgId, parentId: null, name: "Projet (copie)" } })).toBe(1);
    expect(await testDb().activityLog.count({ where: { organizationId: orgId, action: "folder.copied" } })).toBe(2);
  });

  it("copie un dossier de 300 fichiers en une seule opération (insertions en lot, transaction courte), comptabilité exacte", async () => {
    const { owner, orgId } = await setup();
    const root = await folder(owner, orgId, "Gros dossier");
    const template = await uploadDocument(owner, orgId, { name: "modele.txt", contentType: "text/plain", content: Buffer.from("x"), folderId: root });
    const author = (await testDb().document.findUniqueOrThrow({ where: { id: template.id } })).createdById;
    const rows = Array.from({ length: 299 }, (_, index) => ({ id: crypto.randomUUID(), name: `f${index}.txt` }));
    await testDb().document.createMany({
      data: rows.map((row) => ({ id: row.id, organizationId: orgId, folderId: root, name: row.name, sortName: row.name, contentType: "text/plain", sizeBytes: BigInt(1), storageKey: `tenants/${orgId}/files/${row.id}`, status: "AVAILABLE" as const, availableAt: new Date(), createdById: author })),
    });
    for (const row of rows) memoryStorage().put(`tenants/${orgId}/files/${row.id}`, { sizeBytes: 1, contentType: "text/plain", serverSideEncryption: "AES256" });
    await testDb().storageUsage.update({ where: { organizationId: orgId }, data: { usedBytes: BigInt(300) } });
    await consistent(orgId);

    const response = await copy(owner, orgId, { documentIds: [], folderIds: [root], targetFolderId: null });
    expect(response.status).toBe(201);
    expect(response.body.data.copied).toEqual({ documents: 300, folders: 1, bytes: 300 });
    expect(memoryStorage().copies).toHaveLength(300);
    expect(await testDb().document.count({ where: { organizationId: orgId, status: "AVAILABLE" } })).toBe(600);
    expect(await testDb().activityLog.count({ where: { organizationId: orgId, action: "document.copied" } })).toBe(300);
    await consistent(orgId);
  });

  it("refuse tout si la place manque (rien n'est créé), et réserve d'un coup", async () => {
    const { owner, orgId } = await setup();
    await grantPlan(orgId, "BUSINESS", { storageLimitBytes: BigInt(10 * MIB) });
    const big = await uploadDocument(owner, orgId, { name: "gros.bin", size: 6 * MIB, contentType: "application/octet-stream" });
    const folders = await testDb().folder.count();
    const refused = await copy(owner, orgId, { documentIds: [big.id], folderIds: [], targetFolderId: null }); // 6 + 6 > 10 Mio
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("STORAGE_QUOTA_EXCEEDED");
    expect(await testDb().document.count({ where: { organizationId: orgId } })).toBe(1);
    expect(await testDb().folder.count()).toBe(folders);
    expect(memoryStorage().copies).toHaveLength(0);
    const usage = await testDb().storageUsage.findUniqueOrThrow({ where: { organizationId: orgId } });
    expect(usage.usedBytes).toBe(BigInt(6 * MIB));
    expect(usage.reservedBytes).toBe(BigInt(0));
    await consistent(orgId);
  });

  it("annule tout si S3 échoue au milieu : place rendue, dossiers et fichiers créés retirés", async () => {
    const { owner, orgId } = await setup();
    const root = await folder(owner, orgId, "Projet");
    const first = await uploadDocument(owner, orgId, { name: "un.pdf", folderId: root, content: Buffer.from("un") });
    const second = await uploadDocument(owner, orgId, { name: "deux.pdf", folderId: root, content: Buffer.from("deux") });
    const keyOfSecond = (await testDb().document.findUniqueOrThrow({ where: { id: second.id } })).storageKey;
    memoryStorage().failCopyOf = keyOfSecond;
    const foldersBefore = await testDb().folder.count();

    const failed = await copy(owner, orgId, { documentIds: [], folderIds: [root], targetFolderId: null });
    expect(failed.status).toBe(503);
    expect(failed.body.error.code).toBe("STORAGE_UNAVAILABLE");
    expect(await testDb().folder.count()).toBe(foldersBefore);
    expect(await testDb().document.count({ where: { organizationId: orgId, status: { in: ["AVAILABLE", "PENDING"] } } })).toBe(2); // seulement les originaux
    const usage = await testDb().storageUsage.findUniqueOrThrow({ where: { organizationId: orgId } });
    expect(usage.reservedBytes).toBe(BigInt(0));
    expect(usage.usedBytes).toBe(BigInt(first.sizeBytes + second.sizeBytes));
    await consistent(orgId);
    // Une copie déjà faite chez S3 est effacée, ou à défaut marquée pour la maintenance.
    const stray = await testDb().document.findMany({ where: { organizationId: orgId, status: "DELETED" } });
    for (const row of stray) expect(row.purgeAfter).not.toBeNull();
  });

  it("ne copie que ce qu'on voit : le fichier privé d'un autre répond 404 ; un fichier archivé est refusé ; l'abonnement doit être actif", async () => {
    const { owner, member, orgId } = await setup();
    const secret = await uploadDocument(owner, orgId, { name: "prive.pdf" });
    expect((await copy(member, orgId, { documentIds: [secret.id], folderIds: [], targetFolderId: null })).status).toBe(404);
    expect((await copy(member, orgId, { documentIds: [], folderIds: [await folder(owner, orgId, "Projet")], targetFolderId: null })).status).toBe(403); // un dossier exige folders.manage

    await grantArchive(orgId);
    const archived = await uploadDocument(owner, orgId, { name: "archive.pdf" });
    await owner.client.post(org(orgId, `/documents/${archived.id}/archive`));
    const refused = await copy(owner, orgId, { documentIds: [archived.id], folderIds: [], targetFolderId: null });
    expect(refused.status).toBe(409);

    const plain = await uploadDocument(owner, orgId, { name: "simple.pdf" });
    await grantPlan(orgId, "BUSINESS", { status: "SUSPENDED" });
    const inactive = await copy(owner, orgId, { documentIds: [plain.id], folderIds: [], targetFolderId: null });
    expect(inactive.status).toBe(403);
    expect(inactive.body.error.code).toBe("SUBSCRIPTION_INACTIVE");
  });

  it("n'atteint jamais une autre organisation, et respecte la profondeur maximale", async () => {
    const { owner, orgId } = await setup();
    const stranger = await createUser({ name: "Étienne Étranger" });
    const otherOrg = await createOrg(stranger, "Ailleurs");
    const foreignDocument = await uploadDocument(stranger, otherOrg, { name: "etranger.pdf" });
    const foreignFolder = await folder(stranger, otherOrg, "Etranger");
    const mine = await uploadDocument(owner, orgId, { name: "mien.pdf" });
    expect((await copy(owner, orgId, { documentIds: [foreignDocument.id], folderIds: [], targetFolderId: null })).status).toBe(404);
    expect((await copy(owner, orgId, { documentIds: [mine.id], folderIds: [], targetFolderId: foreignFolder })).status).toBe(404);
    expect(memoryStorage().copies).toHaveLength(0);

    let last: string | null = null;
    for (let level = 1; level <= MAX_FOLDER_DEPTH; level++) last = await folder(owner, orgId, `Niveau ${level}`, last);
    const loose = await folder(owner, orgId, "Isolé");
    await folder(owner, orgId, "Petit", loose);
    expect((await copy(owner, orgId, { documentIds: [], folderIds: [loose], targetFolderId: last })).status).toBe(400);
  });
});

describe("téléchargement groupé (ZIP)", () => {
  async function download(user: TestUser, orgId: string, body: Record<string, unknown>) {
    const ticket = await user.client.post(org(orgId, "/items/zip"), body);
    if (ticket.status !== 201) return { ticket, response: null };
    const response = await user.client.call("GET", ticket.body.data.download.url, { binary: true });
    return { ticket, response };
  }

  it("fabrique une archive ZIP qui contient les bons fichiers, aux bons chemins, avec leur contenu exact (accents compris)", async () => {
    const { owner, orgId } = await setup();
    const root = await folder(owner, orgId, "Projet été");
    const sub = await folder(owner, orgId, "Sous-dossier", root);
    const big = Buffer.alloc(200_000, "xyz"); // plusieurs morceaux
    await uploadDocument(owner, orgId, { name: "lisez-moi.txt", contentType: "text/plain", content: Buffer.from("Bonjour à tous") });
    await uploadDocument(owner, orgId, { name: "résumé.txt", contentType: "text/plain", content: Buffer.from("accents é è ç"), folderId: root });
    await uploadDocument(owner, orgId, { name: "gros.bin", contentType: "application/octet-stream", content: big, folderId: sub });
    const loose = await uploadDocument(owner, orgId, { name: "seul.txt", contentType: "text/plain", content: Buffer.from("fichier isolé") });

    const { ticket, response } = await download(owner, orgId, { documentIds: [loose.id], folderIds: [root] });
    expect(ticket.body.data.download).toMatchObject({ files: 3, bytes: Buffer.byteLength("accents é è ç") + 200_000 + Buffer.byteLength("fichier isolé"), filename: expect.stringMatching(/^DocDoc-\d{4}-\d{2}-\d{2}\.zip$/) });
    expect(response!.status).toBe(200);
    expect(response!.headers.get("content-type")).toBe("application/zip");
    expect(response!.headers.get("content-disposition")).toMatch(/^attachment; /);
    expect(response!.headers.get("cache-control")).toBe("no-store");

    const entries = unzipSync(new Uint8Array(response!.bytes!));
    expect(Object.keys(entries).sort()).toEqual(["Projet été/Sous-dossier/gros.bin", "Projet été/résumé.txt", "seul.txt"].sort());
    expect(Buffer.from(entries["Projet été/résumé.txt"]!).toString()).toBe("accents é è ç");
    expect(Buffer.from(entries["Projet été/Sous-dossier/gros.bin"]!).equals(big)).toBe(true);
    expect(Buffer.from(entries["seul.txt"]!).toString()).toBe("fichier isolé");
  });

  it("nomme l'archive d'après le dossier quand on n'en choisit qu'un, et note le téléchargement dans l'historique", async () => {
    const { owner, orgId } = await setup();
    const root = await folder(owner, orgId, "Relevés: mars?");
    await uploadDocument(owner, orgId, { name: "a.txt", contentType: "text/plain", content: Buffer.from("a"), folderId: root });
    const { ticket, response } = await download(owner, orgId, { documentIds: [], folderIds: [root] });
    expect(ticket.body.data.download.filename).toBe("Relevés_ mars_.zip");
    expect(response!.status).toBe(200);
    expect(await testDb().activityLog.count({ where: { organizationId: orgId, action: "document.zip_downloaded" } })).toBe(1);
  });

  it("assainit les noms : pas de « .. », pas de caractères interdits, et deux fichiers du même nom ne s'écrasent pas", async () => {
    const { owner, orgId } = await setup();
    const root = await folder(owner, orgId, "...");
    await uploadDocument(owner, orgId, { name: "a:b*c.txt", contentType: "text/plain", content: Buffer.from("1"), folderId: root });
    await uploadDocument(owner, orgId, { name: "doublon.txt", contentType: "text/plain", content: Buffer.from("2"), folderId: root });
    await uploadDocument(owner, orgId, { name: "doublon.txt", contentType: "text/plain", content: Buffer.from("3"), folderId: root });
    await uploadDocument(owner, orgId, { name: "nul.txt", contentType: "text/plain", content: Buffer.from("4"), folderId: root }); // nom réservé de Windows
    const { response } = await download(owner, orgId, { documentIds: [], folderIds: [root] });
    const names = Object.keys(unzipSync(new Uint8Array(response!.bytes!))).sort();
    expect(names.every((name) => !name.includes("..") && !name.startsWith("/") && !/[:*?"<>|\\]/.test(name))).toBe(true);
    expect(names).toEqual(["_/_nul.txt", "_/a_b_c.txt", "_/doublon (2).txt", "_/doublon.txt"]);
  });

  it("le billet est à usage unique, expire, et ne sert qu'à la personne qui l'a demandé dans son organisation", async () => {
    const { owner, member, orgId } = await setup();
    const doc = await uploadDocument(owner, orgId, { name: "a.txt", contentType: "text/plain", content: Buffer.from("a") });
    const ticket = await owner.client.post(org(orgId, "/items/zip"), { documentIds: [doc.id], folderIds: [] });
    const url = ticket.body.data.download.url as string;

    expect((await member.client.call("GET", url, { binary: true })).status).toBe(404); // un autre membre
    expect((await new ApiClient("198.51.100.55").call("GET", url, { binary: true })).status).toBe(401); // sans session
    const stranger = await createUser({ name: "Étienne Étranger" });
    await createOrg(stranger, "Ailleurs");
    expect((await stranger.client.call("GET", url, { binary: true })).status).toBe(404); // une autre organisation

    expect((await owner.client.call("GET", url, { binary: true })).status).toBe(200);
    expect((await owner.client.call("GET", url, { binary: true })).status).toBe(404); // déjà utilisé

    const expired = await owner.client.post(org(orgId, "/items/zip"), { documentIds: [doc.id], folderIds: [] });
    const expiredUrl = expired.body.data.download.url as string;
    await testDb().downloadTicket.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) }, where: { usedAt: null } });
    expect((await owner.client.call("GET", expiredUrl, { binary: true })).status).toBe(404);
    expect((await owner.client.call("GET", org(orgId, "/downloads/pas-un-uuid"), { binary: true })).status).toBe(422);
  });

  it("revérifie la visibilité au moment du flux : un partage retiré entre-temps fait échouer l'archive", async () => {
    const { owner, member, orgId } = await setup();
        const doc = await uploadDocument(owner, orgId, { name: "partage.txt", contentType: "text/plain", content: Buffer.from("secret") });
    const shared = await owner.client.post(org(orgId, `/documents/${doc.id}/shares`), { recipientIds: [member.id] });
    const ticket = await member.client.post(org(orgId, "/items/zip"), { documentIds: [doc.id], folderIds: [] });
    expect(ticket.status).toBe(201);
    await owner.client.delete(org(orgId, `/documents/${doc.id}/shares/${shared.body.data.shares[0].id}`));
    expect((await member.client.call("GET", ticket.body.data.download.url, { binary: true })).status).toBe(404);
  });

  it("un membre n'obtient que ce qu'il voit : le fichier privé d'un autre répond 404 à la demande", async () => {
    const { owner, member, orgId } = await setup();
    const secret = await uploadDocument(owner, orgId, { name: "prive.txt", contentType: "text/plain", content: Buffer.from("x") });
    expect((await member.client.post(org(orgId, "/items/zip"), { documentIds: [secret.id], folderIds: [] })).status).toBe(404);
  });

  it("refuse une sélection vide, ou trop grosse (taille ou nombre de fichiers), avant d'émettre un billet", async () => {
    const { owner, orgId } = await setup();
    const empty = await folder(owner, orgId, "Vide");
    const emptyResponse = await owner.client.post(org(orgId, "/items/zip"), { documentIds: [], folderIds: [empty] });
    expect(emptyResponse.status).toBe(400);

    const heavy = await uploadDocument(owner, orgId, { name: "lourd.bin", contentType: "application/octet-stream", size: 1000 });
    await testDb().document.update({ where: { id: heavy.id }, data: { sizeBytes: BigInt(3 * GIB) } });
    const tooBig = await owner.client.post(org(orgId, "/items/zip"), { documentIds: [heavy.id], folderIds: [] });
    expect(tooBig.status).toBe(413);
    expect(tooBig.body.error.code).toBe("ARCHIVE_TOO_LARGE");
    expect(tooBig.body.error.details).toMatchObject({ files: 1, maxFiles: MAX_ZIP_FILES });

    const many = await folder(owner, orgId, "Beaucoup");
    const template = await testDb().document.findUniqueOrThrow({ where: { id: heavy.id } });
    await testDb().document.createMany({
      data: Array.from({ length: MAX_ZIP_FILES + 1 }, (_, index) => ({ organizationId: orgId, folderId: many, name: `f${index}.txt`, sortName: `f${index}`, contentType: "text/plain", sizeBytes: BigInt(1), storageKey: `tenants/${orgId}/files/${crypto.randomUUID()}`, status: "AVAILABLE" as const, availableAt: new Date(), createdById: template.createdById })),
    });
    const tooMany = await owner.client.post(org(orgId, "/items/zip"), { documentIds: [], folderIds: [many] });
    expect(tooMany.status).toBe(413);
    expect(tooMany.body.error.details.files).toBe(MAX_ZIP_FILES + 1);
    expect(await testDb().downloadTicket.count()).toBe(0);
  });

  it("une panne de S3 pendant l'archive interrompt le flux (jamais une archive silencieusement incomplète)", async () => {
    const { owner, orgId } = await setup();
    const a = await uploadDocument(owner, orgId, { name: "a.txt", contentType: "text/plain", content: Buffer.from("a") });
    const ticket = await owner.client.post(org(orgId, "/items/zip"), { documentIds: [a.id], folderIds: [] });
    memoryStorage().failNext = "get";
    await expect(owner.client.call("GET", ticket.body.data.download.url, { binary: true })).rejects.toBeDefined();
  });

  it("la maintenance supprime les billets périmés depuis plus d'une heure, pas les récents", async () => {
    const { owner, orgId } = await setup();
    const doc = await uploadDocument(owner, orgId, { name: "a.txt", contentType: "text/plain", content: Buffer.from("a") });
    for (let i = 0; i < 2; i++) await owner.client.post(org(orgId, "/items/zip"), { documentIds: [doc.id], folderIds: [] });
    const [old, recent] = await testDb().downloadTicket.findMany({ orderBy: { createdAt: "asc" } });
    await testDb().downloadTicket.update({ where: { id: old!.id }, data: { expiresAt: new Date(Date.now() - 2 * 3_600_000) } });
    await testDb().downloadTicket.update({ where: { id: recent!.id }, data: { expiresAt: new Date(Date.now() - 30 * 60_000) } });
    expect(await purgeDownloadTickets()).toBe(1);
    expect((await testDb().downloadTicket.findMany()).map((ticket) => ticket.id)).toEqual([recent!.id]);
  });

  it("n'accepte que les personnes qui peuvent télécharger, et une organisation active", async () => {
    const { owner, orgId } = await setup();
    const a = await uploadDocument(owner, orgId, { name: "a.txt", contentType: "text/plain", content: Buffer.from("a") });
    await testDb().organization.update({ where: { id: orgId }, data: { status: "SUSPENDED" } });
    const refused = await owner.client.post(org(orgId, "/items/zip"), { documentIds: [a.id], folderIds: [] });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("ORGANIZATION_SUSPENDED");
  });
});
