import { unzipSync } from "fflate";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { clearPermissionCache } from "@/server/modules/permissions/authorization.service";

import { ApiClient } from "./helpers/api-client";
import { testDb } from "./helpers/db";
import { addMember, createOrg, createUser, freshState, grantPlan, memberIdOf, shutdown, uploadDocument, type TestUser } from "./helpers/fixtures";

beforeEach(async () => {
  await freshState();
  clearPermissionCache();
});
afterAll(shutdown);

const org = (orgId: string, rest = "") => `/api/v1/organizations/${orgId}${rest}`;

/** Une organisation : un propriétaire, un administrateur, deux membres (Marie reçoit des partages, Paul sert de témoin). */
async function setup() {
  const owner = await createUser({ name: "Olivia Owner" });
  const orgId = await createOrg(owner);
  await grantPlan(orgId, "BUSINESS", { maxUsers: 10 });
  const admin = await addMember(owner, orgId, "ADMIN", { name: "Alex Admin" });
  const marie = await addMember(owner, orgId, "MEMBER", { name: "Marie Membre" });
  const paul = await addMember(owner, orgId, "MEMBER", { name: "Paul Témoin" });
  return { owner, admin, marie, paul, orgId };
}

async function folder(user: TestUser, orgId: string, name: string, parentId: string | null = null): Promise<string> {
  const response = await user.client.post(org(orgId, "/folders"), { name, parentId });
  if (response.status !== 201) throw new Error(`dossier « ${name} » : ${response.status} ${JSON.stringify(response.body)}`);
  return response.body.data.folder.id as string;
}

const shareFolder = (user: TestUser, orgId: string, folderId: string, recipients: TestUser[], message?: string) =>
  user.client.post(org(orgId, `/folders/${folderId}/shares`), { recipientIds: recipients.map((recipient) => recipient.id), ...(message ? { message } : {}) });
const listIn = async (user: TestUser, orgId: string, folderId: string) => ((await user.client.get(org(orgId, `/documents?folderId=${folderId}&pageSize=100`))).body.data.documents as Array<{ id: string; name: string }>).map((document) => document.name).sort();

/** Un dossier « Projet » avec un sous-dossier « Sous », trois fichiers de trois auteurs, et un fichier témoin à la racine. */
async function projet() {
  const base = await setup();
  const { owner, admin, orgId } = base;
  const projetId = await folder(owner, orgId, "Projet");
  const sousId = await folder(owner, orgId, "Sous", projetId);
  const d1 = await uploadDocument(owner, orgId, { name: "plan.pdf", folderId: projetId });
  const d2 = await uploadDocument(admin, orgId, { name: "budget.pdf", folderId: sousId });
  const d3 = await uploadDocument(owner, orgId, { name: "racine.pdf" });
  return { ...base, projetId, sousId, d1, d2, d3 };
}

describe("partager un dossier", () => {
  it("donne accès à tout son contenu (sous-dossiers et fichiers des autres compris), en lecture et téléchargement seulement", async () => {
    const { owner, marie, paul, orgId, projetId, sousId, d1, d2, d3 } = await projet();
    expect(await listIn(marie, orgId, projetId)).toEqual([]); // avant : rien
    expect((await marie.client.get(org(orgId, `/documents/${d1.id}`))).status).toBe(404);

    const shared = await shareFolder(owner, orgId, projetId, [marie], "Le dossier du projet");
    expect(shared.status).toBe(201);
    expect(shared.body.meta.created).toBe(1);

    expect(await listIn(marie, orgId, projetId)).toEqual(["plan.pdf"]);
    expect(await listIn(marie, orgId, sousId)).toEqual(["budget.pdf"]); // le sous-dossier hérite
    expect((await marie.client.get(org(orgId, `/documents/${d1.id}`))).status).toBe(200);
    expect((await marie.client.get(org(orgId, `/documents/${d2.id}/download`))).status).toBe(200); // un fichier d'Alex, dans le sous-dossier
    expect((await marie.client.get(org(orgId, `/documents/${d3.id}`))).status).toBe(404); // la racine reste privée
    expect((await marie.client.get(org(orgId, `/documents/${d3.id}/download`))).status).toBe(404);

    // Lecture seule : ni modifier, ni supprimer, ni déplacer, ni partager, ni archiver.
    expect((await marie.client.patch(org(orgId, `/documents/${d1.id}`), { name: "autre.pdf" })).status).toBe(403);
    expect((await marie.client.delete(org(orgId, `/documents/${d1.id}`))).status).toBe(403);
    expect((await marie.client.post(org(orgId, `/documents/${d1.id}/shares`), { recipientIds: [paul.id] })).status).toBe(403);
    expect((await marie.client.post(org(orgId, "/items/move"), { documentIds: [d1.id], folderIds: [], targetFolderId: null })).status).toBe(403);
    expect((await marie.client.post(org(orgId, "/items/delete"), { documentIds: [d1.id], folderIds: [] })).status).toBe(403);

    expect(await listIn(paul, orgId, projetId)).toEqual([]); // un autre membre ne voit toujours rien
    expect((await paul.client.get(org(orgId, `/documents/${d1.id}`))).status).toBe(404);
  });

  it("suit le contenu : les fichiers ajoutés ensuite sont visibles, ceux qui sortent du dossier ne le sont plus", async () => {
    const { owner, marie, orgId, projetId, sousId, d1, d3 } = await projet();
    await shareFolder(owner, orgId, projetId, [marie]);

    const later = await uploadDocument(owner, orgId, { name: "ajoute-plus-tard.pdf", folderId: projetId });
    expect(await listIn(marie, orgId, projetId)).toEqual(["ajoute-plus-tard.pdf", "plan.pdf"]);
    expect((await marie.client.get(org(orgId, `/documents/${later.id}`))).status).toBe(200);

    // Un fichier sorti du dossier n'est plus visible ; un fichier posé dans un sous-dossier le devient.
    expect((await owner.client.post(org(orgId, "/items/move"), { documentIds: [d1.id], folderIds: [], targetFolderId: null })).status).toBe(200);
    expect((await marie.client.get(org(orgId, `/documents/${d1.id}`))).status).toBe(404);
    expect((await owner.client.post(org(orgId, "/items/move"), { documentIds: [d3.id], folderIds: [], targetFolderId: sousId })).status).toBe(200);
    expect((await marie.client.get(org(orgId, `/documents/${d3.id}`))).status).toBe(200);
  });

  it("un fichier ajouté dans un dossier partagé par un autre membre devient visible des destinataires (et la liste des dossiers permet de le dire)", async () => {
    const { owner, marie, paul, orgId, projetId } = await projet();
    await shareFolder(owner, orgId, projetId, [marie]);
    const folders = (await paul.client.get(org(orgId, "/folders"))).body.data.folders as Array<{ id: string; shareCount: number }>;
    expect(folders.find((entry) => entry.id === projetId)?.shareCount).toBe(1); // Paul peut savoir que le dossier est partagé, pas avec qui
    const added = await uploadDocument(paul, orgId, { name: "depose-par-paul.pdf", folderId: projetId });
    expect((await marie.client.get(org(orgId, `/documents/${added.id}`))).status).toBe(200);
    expect((await marie.client.patch(org(orgId, `/documents/${added.id}`), { name: "x.pdf" })).status).toBe(403); // sans pouvoir le modifier
  });

  it("retirer le partage coupe l'accès tout de suite et prévient le destinataire ; il peut aussi se retirer lui-même", async () => {
    const { owner, marie, orgId, projetId, d1 } = await projet();
    const shared = await shareFolder(owner, orgId, projetId, [marie]);
    const shareId = shared.body.data.shares[0].id as string;
    expect((await marie.client.get(org(orgId, `/documents/${d1.id}`))).status).toBe(200);

    const revoked = await owner.client.delete(org(orgId, `/folders/${projetId}/shares/${shareId}`));
    expect(revoked.status).toBe(200);
    expect((await marie.client.get(org(orgId, `/documents/${d1.id}`))).status).toBe(404);
    expect(await listIn(marie, orgId, projetId)).toEqual([]);
    const notifications = (await marie.client.get("/api/v1/notifications?pageSize=10")).body.data.notifications as Array<{ type: string; text: string }>;
    expect(notifications.map((item) => item.type)).toEqual(["FOLDER_SHARE_REVOKED", "FOLDER_SHARED"]);
    expect(notifications[0]!.text).toBe("Olivia Owner ne partage plus le dossier « Projet » avec vous.");

    // Re-partager puis se retirer soi-même : plus d'accès, et personne n'est notifié à tort.
    const again = await shareFolder(owner, orgId, projetId, [marie]);
    const selfId = again.body.data.shares[0].id as string;
    expect((await marie.client.delete(org(orgId, `/folders/${projetId}/shares/${selfId}`))).status).toBe(200);
    expect((await marie.client.get(org(orgId, `/documents/${d1.id}`))).status).toBe(404);
    expect(await testDb().notification.count({ where: { userId: owner.id } })).toBe(0);
    expect((await owner.client.delete(org(orgId, `/folders/${projetId}/shares/${selfId}`))).status).toBe(404); // déjà retiré
  });

  it("notifie chaque nouveau destinataire une seule fois, avec le mot de la personne, et l'écrit dans l'historique", async () => {
    const { owner, admin, marie, paul, orgId, projetId } = await projet();
    const first = await shareFolder(owner, orgId, projetId, [marie, paul], "Voici le dossier");
    expect(first.body.meta.created).toBe(2);
    const second = await shareFolder(owner, orgId, projetId, [marie, paul]); // idempotent
    expect(second.body.meta.created).toBe(0);
    expect(await testDb().notification.count({ where: { type: "FOLDER_SHARED" } })).toBe(2);

    const received = (await marie.client.get("/api/v1/notifications?pageSize=10")).body.data;
    expect(received.notifications[0]).toMatchObject({ type: "FOLDER_SHARED", text: "Olivia Owner a partagé le dossier « Projet » avec vous.", message: "Voici le dossier", read: false });
    expect(received.notifications[0].resource).toMatchObject({ type: "folder", id: projetId });

    const history = (await admin.client.get(org(orgId, "/activity?category=sharing"))).body.data.activity as Array<{ action: string; metadata: Record<string, unknown> }>;
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ action: "folder.shared", metadata: { name: "Projet", recipients: 2 } });
  });

  it("n'est possible que pour ceux qui gèrent les dossiers et les documents, vers des membres actifs de l'organisation", async () => {
    const { owner, admin, marie, paul, orgId, projetId } = await projet();
    expect((await shareFolder(marie, orgId, projetId, [paul])).status).toBe(403);
    expect((await marie.client.get(org(orgId, `/folders/${projetId}/shares`))).status).toBe(403);
    expect((await shareFolder(admin, orgId, projetId, [marie])).status).toBe(201); // un administrateur le peut
    expect((await admin.client.get(org(orgId, `/folders/${projetId}/shares`))).body.data.shares).toHaveLength(1);

    const self = await shareFolder(owner, orgId, projetId, [owner]);
    expect(self.status).toBe(400);
    const stranger = await createUser({ name: "Étienne Étranger" });
    await createOrg(stranger, "Ailleurs");
    const outside = await shareFolder(owner, orgId, projetId, [stranger]);
    const unknown = await owner.client.post(org(orgId, `/folders/${projetId}/shares`), { recipientIds: ["00000000-0000-4000-8000-0000000000aa"] });
    expect(outside.status).toBe(422);
    expect(unknown.status).toBe(422);
    expect(outside.body.error.code).toBe("RECIPIENT_NOT_FOUND");
    expect(unknown.body.error.code).toBe(outside.body.error.code); // même réponse : on ne dit pas si l'identifiant existe ailleurs
    expect(await testDb().folderShare.count({ where: { recipientId: stranger.id } })).toBe(0);

    // Un ancien membre retiré de l'organisation n'est plus un destinataire valide, et ses partages disparaissent.
    const removed = await owner.client.delete(org(orgId, `/members/${await memberIdOf(orgId, marie.id)}`));
    expect(removed.status).toBe(200);
    expect(await testDb().folderShare.count({ where: { recipientId: marie.id } })).toBe(0);
    expect((await shareFolder(owner, orgId, projetId, [marie])).status).toBe(422);
  });

  it("valide strictement la requête, refuse les dossiers d'ailleurs, et respecte l'abonnement et la suspension", async () => {
    const { owner, marie, orgId, projetId } = await projet();
    const url = org(orgId, `/folders/${projetId}/shares`);
    for (const body of [{}, { recipientIds: [] }, { recipientIds: ["pas-un-uuid"] }, { recipientIds: [marie.id], organizationId: orgId }, { recipientIds: [marie.id], message: "x".repeat(301) }, { recipientIds: Array.from({ length: 21 }, () => marie.id) }]) {
      expect((await owner.client.post(url, body)).status, JSON.stringify(body).slice(0, 60)).toBe(422);
    }

    const stranger = await createUser({ name: "Étienne Étranger" });
    const otherOrg = await createOrg(stranger, "Ailleurs");
    const foreignFolder = await folder(stranger, otherOrg, "Etranger");
    expect((await shareFolder(owner, orgId, foreignFolder, [marie])).status).toBe(404);
    expect((await owner.client.post(org(orgId, "/folders/00000000-0000-4000-8000-0000000000aa/shares"), { recipientIds: [marie.id] })).status).toBe(404);
    expect((await new ApiClient("198.51.100.66").post(url, { recipientIds: [marie.id] })).status).toBe(401);

    await grantPlan(orgId, "BUSINESS", { status: "SUSPENDED" });
    const inactive = await shareFolder(owner, orgId, projetId, [marie]);
    expect(inactive.status).toBe(403);
    expect(inactive.body.error.code).toBe("SUBSCRIPTION_INACTIVE");
    await grantPlan(orgId, "BUSINESS", { maxUsers: 10 });
    await testDb().organization.update({ where: { id: orgId }, data: { status: "SUSPENDED" } });
    expect((await shareFolder(owner, orgId, projetId, [marie])).body.error.code).toBe("ORGANIZATION_SUSPENDED");
  });
});

describe("dossiers partagés : lecture", () => {
  it("la liste des dossiers dit ce qui est partagé avec soi (héritage compris) et combien de personnes, sans jamais les nommer", async () => {
    const { owner, marie, paul, orgId, projetId, sousId } = await projet();
    const other = await folder(owner, orgId, "Autre");
    await shareFolder(owner, orgId, projetId, [marie, paul]);

    const list = async (user: TestUser) => (await user.client.get(org(orgId, "/folders"))).body;
    const forMarie = (await list(marie)).data.folders as Array<{ id: string; shareCount: number; sharedWithMe: boolean }>;
    const byId = (id: string) => forMarie.find((entry) => entry.id === id)!;
    expect(byId(projetId)).toMatchObject({ shareCount: 2, sharedWithMe: true });
    expect(byId(sousId)).toMatchObject({ shareCount: 0, sharedWithMe: true }); // hérité
    expect(byId(other)).toMatchObject({ shareCount: 0, sharedWithMe: false });
    expect(JSON.stringify(await list(marie))).not.toMatch(/Paul|Témoin|recipient/); // jamais les noms des autres destinataires
    expect(((await list(owner)).data.folders as Array<{ id: string; sharedWithMe: boolean }>).find((entry) => entry.id === projetId)?.sharedWithMe).toBe(false);
  });

  it("« dossiers partagés avec moi » ne liste que les dossiers partagés directement", async () => {
    const { owner, marie, orgId, projetId } = await projet();
    expect((await marie.client.get(org(orgId, "/shared-folders-with-me"))).body.data.folders).toEqual([]);
    await shareFolder(owner, orgId, projetId, [marie], "Pour toi");
    const response = await marie.client.get(org(orgId, "/shared-folders-with-me"));
    expect(response.status).toBe(200);
    expect(response.body.data.folders).toHaveLength(1);
    expect(response.body.data.folders[0]).toMatchObject({ folder: { id: projetId, name: "Projet", parentId: null }, share: { message: "Pour toi", sharedBy: { name: "Olivia Owner" } } });
    expect(JSON.stringify(response.body)).not.toMatch(/storageKey|tenants\//);
  });

  it("le destinataire peut télécharger le dossier partagé en ZIP, mais pas le fichier privé de la racine", async () => {
    const { owner, marie, orgId, projetId, d3 } = await projet();
    await shareFolder(owner, orgId, projetId, [marie]);
    const ticket = await marie.client.post(org(orgId, "/items/zip"), { documentIds: [], folderIds: [projetId] });
    expect(ticket.status).toBe(201);
    expect(ticket.body.data.download.files).toBe(2); // plan.pdf et budget.pdf (dans Sous)
    const zip = await marie.client.call("GET", ticket.body.data.download.url, { binary: true });
    expect(Object.keys(unzipSync(new Uint8Array(zip.bytes!))).sort()).toEqual(["Projet/Sous/budget.pdf", "Projet/plan.pdf"]);
    expect((await marie.client.post(org(orgId, "/items/zip"), { documentIds: [d3.id], folderIds: [] })).status).toBe(404);
  });

  it("copier un dossier partagé ne copie pas ses partages : la copie reste privée", async () => {
    const { owner, marie, orgId, projetId } = await projet();
    await shareFolder(owner, orgId, projetId, [marie]);
    const copied = await owner.client.post(org(orgId, "/items/copy"), { documentIds: [], folderIds: [projetId], targetFolderId: null });
    expect(copied.status).toBe(201);
    const copy = await testDb().folder.findFirstOrThrow({ where: { organizationId: orgId, name: "Projet (copie)" } });
    expect(await testDb().folderShare.count({ where: { folderId: copy.id } })).toBe(0);
    expect(await listIn(marie, orgId, copy.id)).toEqual([]);
    expect(await listIn(marie, orgId, projetId)).toEqual(["plan.pdf"]); // l'original reste partagé
  });

  it("supprimer le dossier supprime ses partages ; un dossier déplacé dans un dossier partagé en hérite", async () => {
    const { owner, marie, orgId, projetId } = await projet();
    const loose = await folder(owner, orgId, "Libre");
    const inside = await uploadDocument(owner, orgId, { name: "libre.pdf", folderId: loose });
    expect((await marie.client.get(org(orgId, `/documents/${inside.id}`))).status).toBe(404);
    await shareFolder(owner, orgId, projetId, [marie]);
    expect((await owner.client.post(org(orgId, "/items/move"), { documentIds: [], folderIds: [loose], targetFolderId: projetId })).status).toBe(200);
    expect((await marie.client.get(org(orgId, `/documents/${inside.id}`))).status).toBe(200); // héritage par déplacement

    expect((await owner.client.post(org(orgId, "/items/delete"), { documentIds: [], folderIds: [projetId] })).status).toBe(200);
    expect(await testDb().folderShare.count({ where: { organizationId: orgId } })).toBe(0);
  });
});
