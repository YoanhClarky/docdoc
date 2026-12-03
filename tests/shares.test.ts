import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { clearPermissionCache } from "@/server/modules/permissions/authorization.service";

import { ApiClient } from "./helpers/api-client";
import { testDb } from "./helpers/db";
import { addMember, createOrg, createUser, freshState, grantPlan, memberIdOf, memoryStorage, shutdown, uploadDocument, type TestUser } from "./helpers/fixtures";

beforeEach(async () => {
  await freshState();
  clearPermissionCache();
});
afterAll(shutdown);

const org = (orgId: string, path = "") => `/api/v1/organizations/${orgId}${path}`;
const docs = (orgId: string) => org(orgId, "/documents");
const sharesOf = (orgId: string, documentId: string) => `${docs(orgId)}/${documentId}/shares`;

/** Une équipe : un propriétaire (OWNER, « l'administrateur du tenant ») et deux membres, dans une offre Business (5 places). */
async function team() {
  const owner = await createUser({ name: "Camille Martin" });
  const orgId = await createOrg(owner);
  await grantPlan(orgId, "BUSINESS");
  const alex = await addMember(owner, orgId, "MEMBER", { name: "Alex Moreau" });
  const bea = await addMember(owner, orgId, "MEMBER", { name: "Béa Laurent" });
  return { owner, alex, bea, orgId };
}

const notificationsOf = async (user: TestUser, query = "") => (await user.client.get(`/api/v1/notifications${query}`)).body;
const ids = (...users: TestUser[]) => users.map((user) => user.id);

describe("un document est privé tant qu'il n'est pas partagé", () => {
  it("un membre ne voit que ses documents ; le propriétaire voit tous ceux de l'organisation", async () => {
    const { owner, alex, bea, orgId } = await team();
    const mine = await uploadDocument(owner, orgId, { name: "du-proprio.pdf" });
    const hers = await uploadDocument(bea, orgId, { name: "de-bea.pdf" });
    const his = await uploadDocument(alex, orgId, { name: "d-alex.pdf" });

    const list = async (user: TestUser) => (await user.client.get(docs(orgId))).body.data.documents.map((d: { name: string }) => d.name).sort();
    expect(await list(alex)).toEqual(["d-alex.pdf"]);
    expect(await list(bea)).toEqual(["de-bea.pdf"]);
    expect(await list(owner)).toEqual(["d-alex.pdf", "de-bea.pdf", "du-proprio.pdf"]);

    // Un document d'un autre membre répond comme un document inexistant, sur toutes les routes.
    for (const [method, suffix, body] of [["GET", "", undefined], ["GET", "/download", undefined], ["PATCH", "", { name: "x.pdf" }], ["DELETE", "", undefined]] as const) {
      const response = await alex.client.call(method, `${docs(orgId)}/${mine.id}${suffix}`, { body });
      expect(response.status, `${method} ${suffix}`).toBe(404);
      expect(response.body.error.code).toBe("DOCUMENT_NOT_FOUND");
    }
    expect(memoryStorage().downloads).toHaveLength(0);
    expect((await alex.client.get(`${docs(orgId)}/${hers.id}`)).status).toBe(404);
    expect((await owner.client.get(`${docs(orgId)}/${his.id}`)).status).toBe(200); // le propriétaire gère tout
    expect((await alex.client.get(`${docs(orgId)}?uploadedBy=${owner.id}`)).body.data.documents).toEqual([]); // un filtre ne contourne rien
  });

  it("un fichier envoyé puis partagé tout de suite n'est vu que de ceux qu'on a choisis (partage fait après l'envoi)", async () => {
    const { owner, alex, bea, orgId } = await team();
    const gamma = await addMember(owner, orgId, "MEMBER", { name: "Gaël Petit" });
    const file = await uploadDocument(alex, orgId, { name: "choisis.pdf" });
    // Ce que fait l'écran d'envoi : le fichier naît privé, puis est partagé avec les personnes cochées.
    expect((await bea.client.get(`${docs(orgId)}/${file.id}`)).status).toBe(404);
    expect((await alex.client.post(sharesOf(orgId, file.id), { recipientIds: ids(bea), message: "Pour toi" })).status).toBe(201);
    expect((await bea.client.get(`${docs(orgId)}/${file.id}`)).status).toBe(200);
    expect((await gamma.client.get(`${docs(orgId)}/${file.id}`)).status).toBe(404); // un autre membre ne voit toujours rien
    expect((await gamma.client.get(docs(orgId))).body.data.documents).toEqual([]);
  });

  it("la liste donne le nombre de personnes avec qui un document est partagé, seulement à son auteur et à ceux qui gèrent les documents (jamais lesquelles)", async () => {
    const { owner, alex, bea, orgId } = await team();
    await uploadDocument(alex, orgId, { name: "prive.pdf" });
    const shared = await uploadDocument(alex, orgId, { name: "partage.pdf" });
    expect((await alex.client.post(sharesOf(orgId, shared.id), { recipientIds: ids(bea, owner) })).status).toBe(201);

    const counts = async (user: TestUser) => Object.fromEntries((await user.client.get(docs(orgId))).body.data.documents.map((d: { name: string; shareCount?: number }) => [d.name, d.shareCount]));
    expect(await counts(alex)).toEqual({ "prive.pdf": 0, "partage.pdf": 2 }); // l'auteur : combien
    expect(await counts(owner)).toEqual({ "prive.pdf": 0, "partage.pdf": 2 }); // celui qui gère tout aussi
    expect(await counts(bea)).toEqual({ "partage.pdf": undefined }); // un destinataire voit le document, pas combien
    const asBea = JSON.stringify((await bea.client.get(docs(orgId))).body);
    expect(asBea).not.toContain("shareCount");
    expect(JSON.stringify((await owner.client.get(docs(orgId))).body)).not.toContain(bea.id); // jamais lesquelles
  });
});

describe("partager avec un ou plusieurs membres", () => {
  it("donne accès en lecture et en téléchargement, et prévient chaque destinataire dans l'application", async () => {
    const { owner, alex, bea, orgId } = await team();
    const document = await uploadDocument(owner, orgId, { name: "budget-2027.xlsx", contentType: "application/vnd.ms-excel" });

    const response = await owner.client.post(sharesOf(orgId, document.id), { recipientIds: ids(alex, bea), message: "À relire avant jeudi" });
    expect(response.status).toBe(201);
    expect(response.body.meta.created).toBe(2);
    expect(response.body.data.shares.map((share: { recipient: { name: string } }) => share.recipient.name).sort()).toEqual(["Alex Moreau", "Béa Laurent"]);
    expect(response.body.data.shares[0]).toMatchObject({ sharedBy: { id: owner.id, name: "Camille Martin" }, message: "À relire avant jeudi" });
    expect(JSON.stringify(response.body)).not.toMatch(/tenants\/|storageKey/);

    // Ils voient et téléchargent ce document.
    for (const user of [alex, bea]) {
      const listed = (await user.client.get(docs(orgId))).body.data.documents;
      expect(listed.map((d: { name: string }) => d.name)).toEqual(["budget-2027.xlsx"]);
      expect((await user.client.get(`${docs(orgId)}/${document.id}`)).status).toBe(200);
      expect((await user.client.get(`${docs(orgId)}/${document.id}/download`)).status).toBe(200);
    }
    expect(memoryStorage().downloads).toHaveLength(2);

    // Chacun reçoit UNE notification, pas l'auteur du partage.
    for (const user of [alex, bea]) {
      const body = await notificationsOf(user);
      expect(body.meta).toMatchObject({ unreadCount: 1, total: 1 });
      expect(body.data.notifications[0]).toMatchObject({
        type: "DOCUMENT_SHARED",
        text: "Camille Martin a partagé « budget-2027.xlsx » avec vous.",
        message: "À relire avant jeudi",
        read: false,
        organizationId: orgId,
        resource: { type: "document", id: document.id },
      });
    }
    expect((await notificationsOf(owner)).meta.total).toBe(0);
    expect(await testDb().activityLog.count({ where: { organizationId: orgId, action: "document.shared", resourceId: document.id } })).toBe(1);
  });

  it("partager de nouveau ne prévient pas deux fois ; un nouveau destinataire, lui, est prévenu", async () => {
    const { owner, alex, bea, orgId } = await team();
    const document = await uploadDocument(owner, orgId);
    await owner.client.post(sharesOf(orgId, document.id), { recipientIds: ids(alex) });

    const again = await owner.client.post(sharesOf(orgId, document.id), { recipientIds: ids(alex) });
    expect(again.status).toBe(200);
    expect(again.body.meta.created).toBe(0);
    expect((await notificationsOf(alex)).meta.total).toBe(1);

    const more = await owner.client.post(sharesOf(orgId, document.id), { recipientIds: [...ids(alex), ...ids(bea), ...ids(bea)] }); // doublons ignorés
    expect(more.body.meta.created).toBe(1);
    expect(more.body.data.shares).toHaveLength(2);
    expect((await notificationsOf(alex)).meta.total).toBe(1);
    expect((await notificationsOf(bea)).meta.total).toBe(1);
    expect(await testDb().documentShare.count({ where: { documentId: document.id } })).toBe(2);
  });

  it("refuse les destinataires invalides : soi-même, un inconnu, un membre d'une autre organisation, un compte suspendu", async () => {
    const { owner, alex, bea, orgId } = await team();
    const document = await uploadDocument(owner, orgId);
    const stranger = await createUser();
    await createOrg(stranger);

    const self = await owner.client.post(sharesOf(orgId, document.id), { recipientIds: ids(owner) });
    expect(self.status).toBe(400);

    const outsider = await owner.client.post(sharesOf(orgId, document.id), { recipientIds: [...ids(alex), ...ids(stranger)] });
    expect(outsider.status).toBe(422);
    expect(outsider.body.error.code).toBe("RECIPIENT_NOT_FOUND");
    expect(outsider.body.error.details).toEqual({ invalid: [stranger.id] });
    const unknown = await owner.client.post(sharesOf(orgId, document.id), { recipientIds: [crypto.randomUUID()] });
    expect(unknown.body.error.code).toBe("RECIPIENT_NOT_FOUND"); // même réponse qu'un membre d'ailleurs : on ne dit pas qui existe

    await testDb().user.update({ where: { id: bea.id }, data: { status: "SUSPENDED" } });
    expect((await owner.client.post(sharesOf(orgId, document.id), { recipientIds: ids(bea) })).status).toBe(422);

    // Rien n'a été partagé ni notifié, même pour le destinataire valide de la demande refusée.
    expect(await testDb().documentShare.count()).toBe(0);
    expect((await notificationsOf(alex)).meta.total).toBe(0);
  });

  it("refuse les corps invalides et toute propriété que le client ne doit pas choisir", async () => {
    const { owner, alex, orgId } = await team();
    const document = await uploadDocument(owner, orgId);
    const url = sharesOf(orgId, document.id);
    for (const body of [
      {},
      { recipientIds: [] },
      { recipientIds: "pas-un-tableau" },
      { recipientIds: ["pas-un-uuid"] },
      { recipientIds: Array.from({ length: 21 }, () => crypto.randomUUID()) },
      { recipientIds: ids(alex), message: "x".repeat(301) },
      { recipientIds: ids(alex), organizationId: orgId },
      { recipientIds: ids(alex), sharedById: owner.id },
      { recipientIds: ids(alex), permission: "EDIT" },
    ]) {
      expect((await owner.client.post(url, body)).status, JSON.stringify(body).slice(0, 60)).toBe(422);
    }
    expect(await testDb().documentShare.count()).toBe(0);
  });

  it("le message est nettoyé (espaces, retours à la ligne) et un message vide n'est pas gardé", async () => {
    const { owner, alex, bea, orgId } = await team();
    const document = await uploadDocument(owner, orgId);
    await owner.client.post(sharesOf(orgId, document.id), { recipientIds: ids(alex), message: "  Bonjour\n\ttout   le monde  " });
    await owner.client.post(sharesOf(orgId, document.id), { recipientIds: ids(bea), message: "   " });
    expect((await notificationsOf(alex)).data.notifications[0].message).toBe("Bonjour tout le monde");
    expect((await notificationsOf(bea)).data.notifications[0].message).toBeNull();
  });
});

describe("qui peut partager", () => {
  it("un membre partage ses propres documents ; il ne repartage pas ce qu'on a partagé avec lui, ni ce qu'il ne voit pas", async () => {
    const { owner, alex, bea, orgId } = await team();
    const alexDoc = await uploadDocument(alex, orgId, { name: "alex.pdf" });
    const ownerDoc = await uploadDocument(owner, orgId, { name: "proprio.pdf" });

    expect((await alex.client.post(sharesOf(orgId, alexDoc.id), { recipientIds: ids(bea) })).status).toBe(201); // le sien : oui
    expect((await alex.client.post(sharesOf(orgId, ownerDoc.id), { recipientIds: ids(bea) })).status).toBe(404); // il ne le voit pas

    await owner.client.post(sharesOf(orgId, ownerDoc.id), { recipientIds: ids(alex) });
    const regive = await alex.client.post(sharesOf(orgId, ownerDoc.id), { recipientIds: ids(bea) });
    expect(regive.status).toBe(403); // il le voit, mais ne peut pas le repartager
    expect((await bea.client.get(`${docs(orgId)}/${ownerDoc.id}`)).status).toBe(404);
  });

  it("un destinataire ne peut ni renommer, ni supprimer, ni archiver le document partagé", async () => {
    const { owner, alex, orgId } = await team();
    const document = await uploadDocument(owner, orgId, { name: "lecture-seule.pdf" });
    await owner.client.post(sharesOf(orgId, document.id), { recipientIds: ids(alex) });
    expect((await alex.client.patch(`${docs(orgId)}/${document.id}`, { name: "piraté.pdf" })).status).toBe(403);
    expect((await alex.client.delete(`${docs(orgId)}/${document.id}`)).status).toBe(403);
    expect((await alex.client.post(`${docs(orgId)}/${document.id}/archive`)).status).toBe(403);
    expect((await testDb().document.findUniqueOrThrow({ where: { id: document.id } })).name).toBe("lecture-seule.pdf");
  });

  it("l'administrateur du tenant (propriétaire) partage le document de n'importe quel membre", async () => {
    const { owner, alex, bea, orgId } = await team();
    const document = await uploadDocument(alex, orgId, { name: "d-alex.pdf" });
    const response = await owner.client.post(sharesOf(orgId, document.id), { recipientIds: ids(bea) });
    expect(response.status).toBe(201);
    expect((await notificationsOf(bea)).data.notifications[0].text).toBe("Camille Martin a partagé « d-alex.pdf » avec vous.");
  });

  it("un envoi non finalisé ne se partage pas", async () => {
    const { owner, alex, orgId } = await team();
    const initiated = await owner.client.post(`${docs(orgId)}/upload/initiate`, { name: "en-cours.bin", size: 10, contentType: "application/octet-stream" });
    const response = await owner.client.post(sharesOf(orgId, initiated.body.data.document.id), { recipientIds: ids(alex) });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("INVALID_STATE");
  });

  it("exige un abonnement actif et une organisation non suspendue, mais ne retire pas l'accès déjà accordé", async () => {
    const { owner, alex, bea, orgId } = await team();
    const document = await uploadDocument(owner, orgId);
    await owner.client.post(sharesOf(orgId, document.id), { recipientIds: ids(alex) });

    await grantPlan(orgId, "BUSINESS", { status: "EXPIRED" });
    const inactive = await owner.client.post(sharesOf(orgId, document.id), { recipientIds: ids(bea) });
    expect(inactive.status).toBe(403);
    expect(inactive.body.error.code).toBe("SUBSCRIPTION_INACTIVE");
    expect((await alex.client.get(`${docs(orgId)}/${document.id}/download`)).status).toBe(200); // l'accès accordé reste

    await grantPlan(orgId, "BUSINESS");
    await testDb().organization.update({ where: { id: orgId }, data: { status: "SUSPENDED" } });
    const suspended = await owner.client.post(sharesOf(orgId, document.id), { recipientIds: ids(bea) });
    expect(suspended.body.error.code).toBe("ORGANIZATION_SUSPENDED");
  });

  it("exige une session", async () => {
    const { owner, orgId } = await team();
    const document = await uploadDocument(owner, orgId);
    const anonymous = new ApiClient("198.51.100.200");
    expect((await anonymous.get(sharesOf(orgId, document.id))).status).toBe(401);
    expect((await anonymous.post(sharesOf(orgId, document.id), { recipientIds: [crypto.randomUUID()] })).status).toBe(401);
    expect((await anonymous.get("/api/v1/notifications")).status).toBe(401);
    expect((await anonymous.get(org(orgId, "/shared-with-me"))).status).toBe(401);
  });
});

describe("isolation entre organisations", () => {
  it("on ne partage pas un document d'une autre organisation, ni avec quelqu'un d'une autre organisation", async () => {
    const a = await team();
    const b = await team();
    const secret = await uploadDocument(a.owner, a.orgId, { name: "secret.pdf" });

    // Depuis l'organisation B, avec l'identifiant du document de A, ou en visant l'organisation A : introuvable.
    expect((await b.owner.client.post(sharesOf(b.orgId, secret.id), { recipientIds: ids(b.alex) })).status).toBe(404);
    expect((await b.owner.client.post(sharesOf(a.orgId, secret.id), { recipientIds: ids(b.alex) })).status).toBe(404);
    expect((await b.owner.client.get(sharesOf(a.orgId, secret.id))).status).toBe(404);

    // Partager son document avec un membre de l'autre organisation est refusé.
    const mine = await uploadDocument(a.owner, a.orgId, { name: "mien.pdf" });
    expect((await a.owner.client.post(sharesOf(a.orgId, mine.id), { recipientIds: ids(b.alex) })).body.error.code).toBe("RECIPIENT_NOT_FOUND");
    expect(await testDb().documentShare.count()).toBe(0);
    expect((await notificationsOf(b.alex)).meta.total).toBe(0);
  });
});

describe("la liste des destinataires et le retrait d'un partage", () => {
  it("l'auteur voit avec qui c'est partagé ; un destinataire ne le voit pas", async () => {
    const { owner, alex, bea, orgId } = await team();
    const document = await uploadDocument(owner, orgId);
    await owner.client.post(sharesOf(orgId, document.id), { recipientIds: ids(alex, bea) });
    expect((await owner.client.get(sharesOf(orgId, document.id))).body.data.shares).toHaveLength(2);
    expect((await alex.client.get(sharesOf(orgId, document.id))).status).toBe(403);
  });

  it("retirer un partage ôte l'accès et prévient le destinataire ; se retirer soi-même ne prévient personne", async () => {
    const { owner, alex, bea, orgId } = await team();
    const document = await uploadDocument(owner, orgId, { name: "temporaire.pdf" });
    const shared = await owner.client.post(sharesOf(orgId, document.id), { recipientIds: ids(alex, bea) });
    const shareOf = (userId: string) => shared.body.data.shares.find((share: { recipient: { id: string } }) => share.recipient.id === userId).id as string;

    const revoked = await owner.client.delete(`${sharesOf(orgId, document.id)}/${shareOf(alex.id)}`);
    expect(revoked.status).toBe(200);
    expect((await alex.client.get(`${docs(orgId)}/${document.id}`)).status).toBe(404); // l'accès disparaît
    const notified = (await notificationsOf(alex)).data.notifications;
    expect(notified[0]).toMatchObject({ type: "SHARE_REVOKED", text: "Camille Martin ne partage plus « temporaire.pdf » avec vous." });

    // Béa ne peut pas retirer le partage d'Alex (il n'existe plus) ni celui d'un autre : seulement le sien.
    expect((await bea.client.delete(`${sharesOf(orgId, document.id)}/${shareOf(alex.id)}`)).status).toBe(404);
    const own = await bea.client.delete(`${sharesOf(orgId, document.id)}/${shareOf(bea.id)}`);
    expect(own.status).toBe(200);
    expect((await notificationsOf(bea)).data.notifications.map((n: { type: string }) => n.type)).toEqual(["DOCUMENT_SHARED"]); // pas de « retiré » pour un retrait volontaire
    expect((await notificationsOf(owner)).meta.total).toBe(0);
    expect(await testDb().documentShare.count()).toBe(0);
  });

  it("un membre qui n'est ni l'auteur, ni le destinataire ne retire pas le partage d'un autre", async () => {
    const { owner, alex, bea, orgId } = await team();
    const document = await uploadDocument(owner, orgId);
    const shared = await owner.client.post(sharesOf(orgId, document.id), { recipientIds: ids(alex, bea) });
    const alexShare = shared.body.data.shares.find((share: { recipient: { id: string } }) => share.recipient.id === alex.id).id as string;
    expect((await bea.client.delete(`${sharesOf(orgId, document.id)}/${alexShare}`)).status).toBe(403);
    expect(await testDb().documentShare.count()).toBe(2);
    // L'identifiant d'un partage d'un autre document est introuvable.
    const other = await uploadDocument(owner, orgId, { name: "autre.pdf" });
    expect((await owner.client.delete(`${sharesOf(orgId, other.id)}/${alexShare}`)).status).toBe(404);
  });

  it("retirer un membre de l'organisation retire ses partages ; supprimer le document les masque", async () => {
    const { owner, alex, bea, orgId } = await team();
    const document = await uploadDocument(owner, orgId, { name: "a-supprimer.pdf" });
    await owner.client.post(sharesOf(orgId, document.id), { recipientIds: ids(alex, bea) });

    expect((await owner.client.delete(org(orgId, `/members/${await memberIdOf(orgId, alex.id)}`))).status).toBe(200);
    expect(await testDb().documentShare.count({ where: { documentId: document.id, recipientId: alex.id } })).toBe(0);
    expect(await testDb().documentShare.count({ where: { documentId: document.id, recipientId: bea.id } })).toBe(1);

    await owner.client.delete(`${docs(orgId)}/${document.id}`);
    expect((await bea.client.get(org(orgId, "/shared-with-me"))).body.data.items).toEqual([]);
    expect((await bea.client.get(`${docs(orgId)}/${document.id}`)).status).toBe(404);
  });
});

describe("« Partagés avec moi »", () => {
  it("liste ce qu'on m'a partagé, avec qui et quand, recherche, tri et pagination", async () => {
    const { owner, alex, bea, orgId } = await team();
    for (const [name, size] of [["rapport-b.pdf", 3000], ["rapport-a.pdf", 2000], ["facture.pdf", 1000]] as const) {
      const document = await uploadDocument(owner, orgId, { name, size });
      await owner.client.post(sharesOf(orgId, document.id), { recipientIds: ids(alex), message: `pour ${name}` });
    }
    const own = await uploadDocument(alex, orgId, { name: "le-mien.pdf" }); // un document à moi n'est pas « partagé avec moi »
    await alex.client.post(sharesOf(orgId, own.id), { recipientIds: ids(bea) });

    const all = await alex.client.get(org(orgId, "/shared-with-me"));
    expect(all.status).toBe(200);
    expect(all.body.meta).toEqual({ page: 1, pageSize: 25, total: 3, totalPages: 1 });
    expect(all.body.data.items.map((item: { document: { name: string } }) => item.document.name)).toEqual(["facture.pdf", "rapport-a.pdf", "rapport-b.pdf"]); // du plus récent au plus ancien
    expect(all.body.data.items[0]).toMatchObject({ share: { sharedBy: { id: owner.id, name: "Camille Martin" }, message: "pour facture.pdf" }, document: { name: "facture.pdf", status: "AVAILABLE" } });
    expect(Object.keys(all.body.data.items[0].share).sort()).toEqual(["id", "message", "sharedAt", "sharedBy"]);

    const search = await alex.client.get(`${org(orgId, "/shared-with-me")}?q=RAPPORT&sort=name&order=asc`);
    expect(search.body.data.items.map((item: { document: { name: string } }) => item.document.name)).toEqual(["rapport-a.pdf", "rapport-b.pdf"]);
    const paged = await alex.client.get(`${org(orgId, "/shared-with-me")}?pageSize=2&page=2`);
    expect(paged.body.meta).toMatchObject({ page: 2, total: 3, totalPages: 2 });
    expect(paged.body.data.items).toHaveLength(1);
    const bySize = await alex.client.get(`${org(orgId, "/shared-with-me")}?sort=size&order=desc`);
    expect(bySize.body.data.items[0].document.name).toBe("rapport-b.pdf"); // le plus gros

    // Béa ne voit que ce qui est partagé avec ELLE.
    expect((await bea.client.get(org(orgId, "/shared-with-me"))).body.data.items.map((item: { document: { name: string } }) => item.document.name)).toEqual(["le-mien.pdf"]);
    expect((await owner.client.get(org(orgId, "/shared-with-me"))).body.data.items).toEqual([]);
    expect((await alex.client.get(`${org(orgId, "/shared-with-me")}?page=0`)).status).toBe(422);
    expect((await alex.client.get(`${org(orgId, "/shared-with-me")}?kind=pdf`)).status).toBe(422);
  });

  it("ne montre rien d'une autre organisation", async () => {
    const a = await team();
    const b = await team();
    const document = await uploadDocument(a.owner, a.orgId);
    await a.owner.client.post(sharesOf(a.orgId, document.id), { recipientIds: ids(a.alex) });
    expect((await b.alex.client.get(org(a.orgId, "/shared-with-me"))).status).toBe(404);
    expect((await b.alex.client.get(org(b.orgId, "/shared-with-me"))).body.data.items).toEqual([]);
  });
});

describe("notifications", () => {
  async function withNotifications(count: number) {
    const t = await team();
    for (let i = 1; i <= count; i++) {
      const document = await uploadDocument(t.owner, t.orgId, { name: `doc-${i}.pdf` });
      await t.owner.client.post(sharesOf(t.orgId, document.id), { recipientIds: ids(t.alex) });
    }
    return t;
  }

  it("se listent de la plus récente à la plus ancienne, avec le nombre de non lues et une pagination", async () => {
    const { alex } = await withNotifications(12);
    const first = await notificationsOf(alex);
    expect(first.meta).toEqual({ page: 1, pageSize: 10, total: 12, totalPages: 2, unreadCount: 12 });
    expect(first.data.notifications).toHaveLength(10);
    expect(first.data.notifications[0].text).toContain("doc-12.pdf");
    const second = await notificationsOf(alex, "?page=2");
    expect(second.data.notifications.map((n: { text: string }) => n.text.match(/doc-\d+/)![0])).toEqual(["doc-2", "doc-1"]);
    expect((await notificationsOf(alex, "?pageSize=3")).data.notifications).toHaveLength(3);
    for (const query of ["?page=0", "?pageSize=0", "?pageSize=51", "?unread=oui", "?userId=x", "?page=abc"]) {
      expect((await alex.client.get(`/api/v1/notifications${query}`)).status, query).toBe(422);
    }
  });

  it("une notification se marque lue (sans effet si elle l'est déjà), et on peut tout marquer lu", async () => {
    const { alex } = await withNotifications(3);
    const list = (await notificationsOf(alex)).data.notifications as Array<{ id: string }>;

    const one = await alex.client.post(`/api/v1/notifications/${list[0]!.id}/read`);
    expect(one.status).toBe(200);
    expect((await alex.client.post(`/api/v1/notifications/${list[0]!.id}/read`)).status).toBe(200); // idempotent
    const after = await notificationsOf(alex);
    expect(after.meta).toMatchObject({ total: 3, unreadCount: 2 });
    expect(after.data.notifications[0].read).toBe(true);
    expect((await notificationsOf(alex, "?unread=true")).meta.total).toBe(2);

    const all = await alex.client.post("/api/v1/notifications/read-all");
    expect(all.body.data).toEqual({ marked: 2 });
    expect((await notificationsOf(alex)).meta.unreadCount).toBe(0);
    expect((await alex.client.post("/api/v1/notifications/read-all")).body.data).toEqual({ marked: 0 });
    expect((await alex.client.post(`/api/v1/notifications/${crypto.randomUUID()}/read`)).status).toBe(404);
  });

  it("chacun ne voit, ne marque et ne compte que les siennes", async () => {
    const { alex, bea, owner, orgId } = await withNotifications(2);
    const document = await uploadDocument(owner, orgId, { name: "pour-bea.pdf" });
    await owner.client.post(sharesOf(orgId, document.id), { recipientIds: ids(bea) });

    const alexNotification = (await notificationsOf(alex)).data.notifications[0].id as string;
    expect((await bea.client.post(`/api/v1/notifications/${alexNotification}/read`)).status).toBe(404); // celle d'un autre : introuvable
    expect((await bea.client.post("/api/v1/notifications/read-all")).body.data).toEqual({ marked: 1 });
    expect((await notificationsOf(alex)).meta.unreadCount).toBe(2); // celles d'Alex n'ont pas bougé
    expect((await notificationsOf(bea)).data.notifications).toHaveLength(1);
    expect((await notificationsOf(owner)).meta.total).toBe(0);
  });

  it("celles d'une organisation qu'on a quittée ne sont plus montrées", async () => {
    const { alex, owner, orgId } = await withNotifications(2);
    expect((await notificationsOf(alex)).meta.total).toBe(2);
    await owner.client.delete(org(orgId, `/members/${await memberIdOf(orgId, alex.id)}`));
    expect((await notificationsOf(alex)).meta).toMatchObject({ total: 0, unreadCount: 0 });
  });

  it("ne contiennent ni clé S3 ni identifiant d'organisation étrangère", async () => {
    const { alex } = await withNotifications(1);
    const raw = JSON.stringify(await notificationsOf(alex));
    expect(raw).not.toMatch(/tenants\/|storageKey|passwordHash/);
    expect(Object.keys((await notificationsOf(alex)).data.notifications[0]).sort()).toEqual(["createdAt", "id", "message", "organizationId", "read", "resource", "text", "type"]);
  });
});
