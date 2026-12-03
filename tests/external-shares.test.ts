import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { MAX_PENDING_PER_RECIPIENT } from "@/server/modules/external-shares/external-share.service";
import { clearPermissionCache } from "@/server/modules/permissions/authorization.service";

import { ApiClient } from "./helpers/api-client";
import { testDb } from "./helpers/db";
import { addMember, createOrg, createUser, freshState, grantPlan, shutdown, uploadDocument, type TestUser } from "./helpers/fixtures";

beforeEach(async () => {
  await freshState();
  clearPermissionCache();
});
afterAll(shutdown);

const org = (orgId: string, rest = "") => `/api/v1/organizations/${orgId}${rest}`;
const slugOf = async (orgId: string) => (await testDb().organization.findUniqueOrThrow({ where: { id: orgId } })).slug;

/**
 * Trois organisations qui ne se connaissent pas :
 *  A (« Atelier A », offre Business : peut envoyer) : Ana (propriétaire), Adam (administrateur), Alice (membre) ;
 *  B (« Bureau B », offre Starter : peut recevoir, n'a pas besoin de la fonctionnalité) : Bob, Bea (administrateurs), Bruno (membre) ;
 *  C (« Cabinet C ») : Carl, qui n'a rien à voir avec A ni B.
 */
async function setup() {
  const ana = await createUser({ name: "Ana Atelier" });
  const orgA = await createOrg(ana, "Atelier A");
  await grantPlan(orgA, "BUSINESS", { maxUsers: 10 });
  const adam = await addMember(ana, orgA, "ADMIN", { name: "Adam Admin" });
  const alice = await addMember(ana, orgA, "MEMBER", { name: "Alice Membre" });

  const bob = await createUser({ name: "Bob Bureau" });
  const orgB = await createOrg(bob, "Bureau B");
  await grantPlan(orgB, "STARTER", { maxUsers: 10 });
  const bea = await addMember(bob, orgB, "ADMIN", { name: "Bea Admin" });
  const bruno = await addMember(bob, orgB, "MEMBER", { name: "Bruno Membre" });

  const carl = await createUser({ name: "Carl Cabinet" });
  const orgC = await createOrg(carl, "Cabinet C");
  return { ana, adam, alice, orgA, bob, bea, bruno, orgB, carl, orgC, slugB: await slugOf(orgB) };
}

async function folder(user: TestUser, orgId: string, name: string, parentId: string | null = null): Promise<string> {
  const response = await user.client.post(org(orgId, "/folders"), { name, parentId });
  if (response.status !== 201) throw new Error(`dossier « ${name} » : ${response.status} ${JSON.stringify(response.body)}`);
  return response.body.data.folder.id as string;
}

const sendFolder = (user: TestUser, orgId: string, folderId: string, recipientSlug: string, extra: Record<string, unknown> = {}) =>
  user.client.post(org(orgId, `/folders/${folderId}/external-shares`), { recipientSlug, expiresInDays: 30, ...extra });
const sendDocument = (user: TestUser, orgId: string, documentId: string, recipientSlug: string, extra: Record<string, unknown> = {}) =>
  user.client.post(org(orgId, `/documents/${documentId}/external-shares`), { recipientSlug, expiresInDays: 30, ...extra });
const received = async (user: TestUser, orgId: string) => ((await user.client.get(org(orgId, "/external-shares?direction=received"))).body.data.shares ?? []) as Array<{ id: string; status: string; resource: { type: string; name: string }; counterpart: { name: string | null; slug: string | null }; audience: string }>;
const respond = (user: TestUser, orgId: string, shareId: string, body: Record<string, unknown>) => user.client.post(org(orgId, `/external-shares/${shareId}/respond`, ), body);
const content = (user: TestUser, orgId: string, shareId: string, query = "") => user.client.get(org(orgId, `/external-shares/${shareId}/content${query}`));
const download = (user: TestUser, orgId: string, shareId: string, documentId: string) => user.client.get(org(orgId, `/external-shares/${shareId}/documents/${documentId}/download`));

/** Un dossier « Projet » (avec « Sous » et deux fichiers), un fichier à la racine, partagé avec B et accepté (audience : administrateurs). */
async function accepted(audience?: "ADMINS" | "ALL_MEMBERS") {
  const world = await setup();
  const projet = await folder(world.ana, world.orgA, "Projet");
  const sous = await folder(world.ana, world.orgA, "Sous", projet);
  const plan = await uploadDocument(world.ana, world.orgA, { name: "plan.pdf", folderId: projet });
  const budget = await uploadDocument(world.adam, world.orgA, { name: "budget.pdf", folderId: sous });
  const prive = await uploadDocument(world.ana, world.orgA, { name: "prive.pdf" });
  const sent = await sendFolder(world.ana, world.orgA, projet, world.slugB, { message: "Le dossier du projet" });
  expect(sent.status).toBe(201);
  const shareId = sent.body.data.share.id as string;
  const answered = await respond(world.bea, world.orgB, shareId, { accept: true, ...(audience ? { audience } : {}) });
  expect(answered.status).toBe(200);
  return { ...world, projet, sous, plan, budget, prive, shareId };
}

describe("envoyer un partage à une autre organisation", () => {
  it("crée une demande en attente, notifie les administrateurs de l'autre organisation, et rien ne s'ouvre avant leur accord", async () => {
    const { ana, orgA, bea, bob, bruno, orgB, slugB } = await setup();
    const projet = await folder(ana, orgA, "Projet");
    const plan = await uploadDocument(ana, orgA, { name: "plan.pdf", folderId: projet });

    const sent = await sendFolder(ana, orgA, projet, slugB, { message: "Voici le dossier", expiresInDays: 45 });
    expect(sent.status).toBe(201);
    expect(sent.body.data.share).toMatchObject({ direction: "sent", status: "PENDING", audience: "ADMINS", resource: { type: "folder", name: "Projet" }, counterpart: { name: null, slug: slugB }, createdBy: "Ana Atelier" });
    const days = (Date.parse(sent.body.data.share.expiresAt) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(44.9);
    expect(days).toBeLessThan(45.1);

    // Côté B : les administrateurs voient la demande (avec le nom de l'organisation, ce qui est proposé et le mot), les autres rien.
    const pending = await received(bea, orgB);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ status: "PENDING", resource: { type: "folder", name: "Projet" }, counterpart: { name: "Atelier A" } });
    expect(await received(bruno, orgB)).toEqual([]);
    const notifications = (await bob.client.get("/api/v1/notifications?pageSize=5")).body.data.notifications as Array<{ type: string; text: string }>;
    expect(notifications[0]).toMatchObject({ type: "EXTERNAL_SHARE_REQUESTED" });
    expect(notifications[0]!.text).toContain("L'organisation « Atelier A » vous propose de partager « Projet »");
    expect((await bruno.client.get("/api/v1/notifications?pageSize=5")).body.data.notifications).toEqual([]);

    // Avant l'acceptation : ni le contenu, ni le téléchargement, quelle que soit la personne de B.
    const shareId = sent.body.data.share.id as string;
    for (const user of [bob, bea, bruno]) {
      expect((await content(user, orgB, shareId)).status).toBe(404);
      expect((await download(user, orgB, shareId, plan.id)).status).toBe(404);
    }
    expect(await testDb().activityLog.count({ where: { organizationId: orgA, action: "external_share.created" } })).toBe(1);
  });

  it("n'est possible que pour ceux qui gèrent les partages externes, les dossiers et les documents, avec l'offre qui inclut la fonctionnalité", async () => {
    const { ana, adam, alice, orgA, slugB } = await setup();
    const projet = await folder(ana, orgA, "Projet");
    const doc = await uploadDocument(ana, orgA, { name: "a.pdf", folderId: projet });
    expect((await sendFolder(alice, orgA, projet, slugB)).status).toBe(403); // un simple membre
    expect((await sendDocument(alice, orgA, doc.id, slugB)).status).toBe(403);
    expect((await alice.client.get(org(orgA, "/external-shares?direction=sent"))).status).toBe(403);
    expect((await sendFolder(adam, orgA, projet, slugB)).status).toBe(201); // un administrateur le peut

    await grantPlan(orgA, "STARTER", { maxUsers: 10 }); // offre sans la fonctionnalité
    const noFeature = await sendDocument(ana, orgA, doc.id, slugB);
    expect(noFeature.status).toBe(403);
    expect(noFeature.body.error.code).toBe("FEATURE_NOT_AVAILABLE");
    await grantPlan(orgA, "BUSINESS", { status: "SUSPENDED", maxUsers: 10 });
    expect((await sendDocument(ana, orgA, doc.id, slugB)).body.error.code).toBe("SUBSCRIPTION_INACTIVE");
    await grantPlan(orgA, "BUSINESS", { maxUsers: 10 });
    await testDb().organization.update({ where: { id: orgA }, data: { status: "SUSPENDED" } });
    expect((await sendDocument(ana, orgA, doc.id, slugB)).body.error.code).toBe("ORGANIZATION_SUSPENDED");
  });

  it("la date de fin est obligatoire et ne dépasse jamais 90 jours, en base comme dans l'API", async () => {
    const { ana, orgA, slugB } = await setup();
    const projet = await folder(ana, orgA, "Projet");
    const url = org(orgA, `/folders/${projet}/external-shares`);
    for (const body of [{ recipientSlug: slugB }, { recipientSlug: slugB, expiresInDays: 0 }, { recipientSlug: slugB, expiresInDays: 91 }, { recipientSlug: slugB, expiresInDays: 1.5 }, { recipientSlug: slugB, expiresInDays: "30" }, { recipientSlug: slugB, expiresInDays: 30, ownerOrganizationId: orgA }, { recipientSlug: slugB, expiresInDays: 30, status: "ACCEPTED" }, { recipientSlug: slugB, expiresInDays: 30, message: "x".repeat(301) }, { recipientSlug: "pas un slug!", expiresInDays: 30 }, { recipientSlug: "", expiresInDays: 30 }]) {
      expect((await ana.client.post(url, body)).status, JSON.stringify(body).slice(0, 70)).toBe(422);
    }
    expect((await sendFolder(ana, orgA, projet, slugB, { expiresInDays: 90 })).status).toBe(201); // 90 jours : accepté

    // Même en contournant l'API, la base refuse une durée de plus de 90 jours, l'absence de date, un double ressource et une organisation qui se partage à elle-même.
    const base = { ownerOrganizationId: orgA, recipientSlug: "autre", folderId: projet };
    await expect(testDb().externalShare.create({ data: { ...base, expiresAt: new Date(Date.now() + 100 * 86_400_000) } })).rejects.toThrow();
    await expect(testDb().externalShare.create({ data: { ...base, expiresAt: new Date(Date.now() - 1000) } })).rejects.toThrow();
    const doc = await uploadDocument(ana, orgA, { name: "a.pdf" });
    await expect(testDb().externalShare.create({ data: { ...base, documentId: doc.id, expiresAt: new Date(Date.now() + 86_400_000) } })).rejects.toThrow();
    await expect(testDb().externalShare.create({ data: { ownerOrganizationId: orgA, recipientSlug: "autre", expiresAt: new Date(Date.now() + 86_400_000) } })).rejects.toThrow();
    await expect(testDb().externalShare.create({ data: { ...base, recipientOrganizationId: orgA, expiresAt: new Date(Date.now() + 86_400_000) } })).rejects.toThrow();
  });

  it("ne dit pas quelles organisations existent : même réponse pour un identifiant connu ou inconnu, et un partage vers l'inconnu ne s'accepte jamais", async () => {
    const { ana, orgA, slugB } = await setup();
    const one = await folder(ana, orgA, "Un");
    const two = await folder(ana, orgA, "Deux");
    const known = await sendFolder(ana, orgA, one, slugB);
    const unknown = await sendFolder(ana, orgA, two, "organisation-qui-n-existe-pas");
    expect(known.status).toBe(unknown.status);
    expect(Object.keys(known.body.data.share).sort()).toEqual(Object.keys(unknown.body.data.share).sort());
    expect(unknown.body.data.share).toMatchObject({ status: "PENDING", counterpart: { name: null, slug: "organisation-qui-n-existe-pas" } });
    expect(known.body.data.share.counterpart.name).toBeNull(); // le nom du destinataire n'apparaît qu'après acceptation

    const row = await testDb().externalShare.findUniqueOrThrow({ where: { id: unknown.body.data.share.id } });
    expect(row.recipientOrganizationId).toBeNull();
    await expect(testDb().externalShare.update({ where: { id: row.id }, data: { status: "ACCEPTED", respondedAt: new Date() } })).rejects.toThrow(); // contrainte en base
  });

  it("refuse de partager avec soi-même, est idempotent, et plafonne les demandes en attente pour un même destinataire", async () => {
    const { ana, bob, orgA, orgB, slugB } = await setup();
    const projet = await folder(ana, orgA, "Projet");
    expect((await sendFolder(ana, orgA, projet, await slugOf(orgA))).status).toBe(400);

    const first = await sendFolder(ana, orgA, projet, slugB);
    const again = await sendFolder(ana, orgA, projet, slugB);
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.body.meta.created).toBe(false);
    expect(again.body.data.share.id).toBe(first.body.data.share.id);
    expect(await testDb().externalShare.count({ where: { ownerOrganizationId: orgA } })).toBe(1);
    expect((await bob.client.get("/api/v1/notifications?pageSize=10")).body.data.notifications).toHaveLength(1); // une seule notification

    for (let index = 1; index < MAX_PENDING_PER_RECIPIENT; index++) expect((await sendFolder(ana, orgA, await folder(ana, orgA, `Dossier ${index}`), slugB)).status).toBe(201);
    const overflow = await sendFolder(ana, orgA, await folder(ana, orgA, "Trop"), slugB);
    expect(overflow.status).toBe(400);
    expect(await testDb().externalShare.count({ where: { ownerOrganizationId: orgA, recipientOrganizationId: orgB } })).toBe(MAX_PENDING_PER_RECIPIENT);
  });
});

describe("répondre à une demande", () => {
  it("accepter ouvre le partage aux administrateurs de l'organisation destinataire seulement (audience par défaut), et prévient l'expéditeur", async () => {
    const { ana, adam, bob, bea, bruno, orgA, orgB, shareId, plan } = await accepted();

    for (const admin of [bob, bea]) expect((await content(admin, orgB, shareId)).status).toBe(200);
    expect((await download(bea, orgB, shareId, plan.id)).status).toBe(200);
    expect((await content(bruno, orgB, shareId)).status).toBe(404); // un simple membre, audience « administrateurs »
    expect((await download(bruno, orgB, shareId, plan.id)).status).toBe(404);
    expect(await received(bruno, orgB)).toEqual([]);

    const seenByAna = (await ana.client.get(org(orgA, "/external-shares?direction=sent"))).body.data.shares as Array<{ status: string; counterpart: { name: string | null } }>;
    expect(seenByAna[0]).toMatchObject({ status: "ACCEPTED", counterpart: { name: "Bureau B" } }); // le nom apparaît maintenant
    for (const user of [ana, adam]) {
      const texts = ((await user.client.get("/api/v1/notifications?pageSize=5")).body.data.notifications as Array<{ type: string; text: string }>).map((item) => item.text);
      expect(texts.some((text) => text.includes("« Bureau B » a accepté le partage de « Projet »"))).toBe(true);
    }
  });

  it("l'administrateur qui accepte peut ouvrir le partage à tous les membres, et seulement à ceux de son organisation", async () => {
    const { bruno, orgB, shareId, plan, alice, orgA, carl, orgC } = await accepted("ALL_MEMBERS");
    expect((await content(bruno, orgB, shareId)).status).toBe(200);
    expect((await download(bruno, orgB, shareId, plan.id)).status).toBe(200);
    expect((await received(bruno, orgB))[0]).toMatchObject({ status: "ACCEPTED", audience: "ALL_MEMBERS" });
    // Les membres d'ailleurs n'y ont pas accès : ni l'organisation expéditrice par cette porte, ni une organisation tierce.
    expect((await content(alice, orgA, shareId)).status).toBe(404);
    expect((await content(carl, orgC, shareId)).status).toBe(404);
    expect((await carl.client.get(org(orgB, `/external-shares/${shareId}/content`))).status).toBe(404); // et pas en empruntant l'organisation B
  });

  it("refuser ne donne aucun accès ; une demande ne reçoit qu'une réponse ; un simple membre ne répond pas", async () => {
    const { ana, orgA, bea, bruno, orgB, slugB } = await setup();
    const projet = await folder(ana, orgA, "Projet");
    const shareId = (await sendFolder(ana, orgA, projet, slugB)).body.data.share.id as string;

    expect((await respond(bruno, orgB, shareId, { accept: true })).status).toBe(403);
    const refused = await respond(bea, orgB, shareId, { accept: false });
    expect(refused.status).toBe(200);
    expect(refused.body.data.share.status).toBe("REJECTED");
    expect((await content(bea, orgB, shareId)).status).toBe(404);
    expect((await respond(bea, orgB, shareId, { accept: true })).status).toBe(409); // déjà traitée
    const texts = ((await ana.client.get("/api/v1/notifications?pageSize=5")).body.data.notifications as Array<{ text: string }>).map((item) => item.text);
    expect(texts.some((text) => text.includes("« Bureau B » a refusé le partage de « Projet »"))).toBe(true);
    expect(await testDb().activityLog.count({ where: { action: "external_share.rejected" } })).toBe(2); // une ligne dans chaque organisation
  });

  it("seule l'organisation destinataire peut répondre : ni l'expéditeur, ni une tierce organisation", async () => {
    const { ana, orgA, carl, orgC, bea, orgB, slugB } = await setup();
    const projet = await folder(ana, orgA, "Projet");
    const shareId = (await sendFolder(ana, orgA, projet, slugB)).body.data.share.id as string;
    expect((await respond(ana, orgA, shareId, { accept: true })).status).toBe(404); // l'expéditeur ne s'accepte pas son propre partage
    expect((await respond(carl, orgC, shareId, { accept: true })).status).toBe(404);
    expect((await respond(carl, orgB, shareId, { accept: true })).status).toBe(404); // ni en empruntant l'organisation B
    expect((await testDb().externalShare.findUniqueOrThrow({ where: { id: shareId } })).status).toBe("PENDING");
    expect((await respond(bea, orgB, shareId, { accept: true })).status).toBe(200);
  });

  it("valide strictement la réponse, et une demande expirée ne s'accepte plus", async () => {
    const { ana, orgA, bea, orgB, slugB } = await setup();
    const projet = await folder(ana, orgA, "Projet");
    const shareId = (await sendFolder(ana, orgA, projet, slugB)).body.data.share.id as string;
    for (const body of [{}, { accept: "oui" }, { accept: false, audience: "ADMINS" }, { accept: true, audience: "TOUT_LE_MONDE" }, { accept: true, extra: 1 }]) expect((await respond(bea, orgB, shareId, body)).status, JSON.stringify(body)).toBe(422);
    await testDb().$executeRaw`UPDATE "ExternalShare" SET "expiresAt" = now() - interval '1 minute', "createdAt" = now() - interval '2 days' WHERE id = ${shareId}::uuid`;
    expect((await respond(bea, orgB, shareId, { accept: true })).status).toBe(409);
  });

  it("l'accord ne demande aucune fonctionnalité de plan à l'organisation destinataire, mais exige qu'elle soit active", async () => {
    const { ana, orgA, bea, orgB, slugB } = await setup(); // B est en Starter : sans EXTERNAL_SHARING
    const projet = await folder(ana, orgA, "Projet");
    const shareId = (await sendFolder(ana, orgA, projet, slugB)).body.data.share.id as string;
    await testDb().organization.update({ where: { id: orgB }, data: { status: "SUSPENDED" } });
    expect((await respond(bea, orgB, shareId, { accept: true })).status).toBe(403);
    await testDb().organization.update({ where: { id: orgB }, data: { status: "ACTIVE" } });
    expect((await respond(bea, orgB, shareId, { accept: true })).status).toBe(200);
  });
});

describe("lire ce qui est partagé", () => {
  it("montre le dossier partagé, ses sous-dossiers et ses fichiers, en lecture seule, sans clé S3 ni identifiant interne", async () => {
    const { bea, orgB, shareId, projet, sous, plan, budget } = await accepted();
    const root = await content(bea, orgB, shareId);
    expect(root.status).toBe(200);
    expect(root.body.data.content).toMatchObject({ share: { ownerName: "Atelier A", resource: { type: "folder", name: "Projet" } }, path: [{ id: projet, name: "Projet" }], folders: [{ id: sous, name: "Sous" }], documents: [expect.objectContaining({ id: plan.id, name: "plan.pdf" })] });
    const nested = await content(bea, orgB, shareId, `?folderId=${sous}`);
    expect(nested.body.data.content.path.map((entry: { name: string }) => entry.name)).toEqual(["Projet", "Sous"]);
    expect(nested.body.data.content.documents.map((document: { id: string }) => document.id)).toEqual([budget.id]);
    expect(JSON.stringify([root.body, nested.body])).not.toMatch(/storageKey|tenants\/|ownerOrganizationId|recipientOrganizationId|createdById/);
    // Aucune route d'écriture, ni sur le partage, ni sur l'organisation qui partage.
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) expect((await bea.client.call(method, org(orgB, `/external-shares/${shareId}/content`), { body: {} })).status, method).toBe(405);
  });

  it("n'atteint que ce qui est DANS le partage : un fichier ou un dossier d'ailleurs répond 404, et les ajouts et déplacements sont suivis", async () => {
    const { ana, bea, orgA, orgB, shareId, projet, sous, plan, prive } = await accepted();
    expect((await download(bea, orgB, shareId, prive.id)).status).toBe(404); // fichier de l'organisation A hors du dossier partagé
    const outside = await folder(ana, orgA, "Hors partage");
    expect((await content(bea, orgB, shareId, `?folderId=${outside}`)).status).toBe(404);
    expect((await content(bea, orgB, shareId, "?folderId=00000000-0000-4000-8000-0000000000aa")).status).toBe(404);

    // Un ajout dans un sous-dossier devient visible ; un fichier sorti du dossier ne l'est plus.
    const added = await uploadDocument(ana, orgA, { name: "ajout.pdf", folderId: sous });
    expect((await download(bea, orgB, shareId, added.id)).status).toBe(200);
    expect((await ana.client.post(org(orgA, "/items/move"), { documentIds: [plan.id], folderIds: [], targetFolderId: null })).status).toBe(200);
    expect((await download(bea, orgB, shareId, plan.id)).status).toBe(404);
    expect((await ana.client.post(org(orgA, "/items/move"), { documentIds: [prive.id], folderIds: [], targetFolderId: projet })).status).toBe(200);
    expect((await download(bea, orgB, shareId, prive.id)).status).toBe(200); // déplacé dans le dossier partagé : il l'est maintenant
  });

  it("un fichier partagé seul n'ouvre que ce fichier", async () => {
    const { ana, orgA, bea, orgB, slugB } = await setup();
    const one = await uploadDocument(ana, orgA, { name: "contrat.pdf" });
    const two = await uploadDocument(ana, orgA, { name: "autre.pdf" });
    const shareId = (await sendDocument(ana, orgA, one.id, slugB)).body.data.share.id as string;
    expect((await respond(bea, orgB, shareId, { accept: true })).status).toBe(200);
    const view = await content(bea, orgB, shareId);
    expect(view.body.data.content).toMatchObject({ share: { resource: { type: "document", name: "contrat.pdf" } }, folders: [], path: [] });
    expect(view.body.data.content.documents.map((document: { id: string }) => document.id)).toEqual([one.id]);
    expect((await download(bea, orgB, shareId, one.id)).status).toBe(200);
    expect((await download(bea, orgB, shareId, two.id)).status).toBe(404);
    expect((await content(bea, orgB, shareId, `?folderId=${await folder(ana, orgA, "X")}`)).status).toBe(404); // un fichier seul n'a pas de dossier à parcourir
  });

  it("un téléchargement est écrit dans l'historique des DEUX organisations, avec la personne et l'organisation", async () => {
    const { adam, bea, orgA, orgB, shareId, plan } = await accepted();
    expect((await download(bea, orgB, shareId, plan.id)).status).toBe(200);
    const fromA = (await adam.client.get(org(orgA, "/activity?category=sharing"))).body.data.activity as Array<{ action: string; actor: { name: string } | null; metadata: Record<string, unknown> }>;
    expect(fromA.find((item) => item.action === "external_share.downloaded")).toMatchObject({ actor: { name: "Bea Admin" }, metadata: { name: "plan.pdf", other: "Bureau B" } });
    const fromB = (await bea.client.get(org(orgB, "/activity?category=sharing"))).body.data.activity as Array<{ action: string; metadata: Record<string, unknown> }>;
    expect(fromB.find((item) => item.action === "external_share.downloaded")).toMatchObject({ metadata: { name: "plan.pdf", other: "Atelier A" } });
    expect((await testDb().externalShare.findFirstOrThrow({ where: { id: shareId } })).lastAccessAt).not.toBeNull();
  });
});

describe("fin du partage", () => {
  it("la date de fin coupe l'accès sans attendre un traitement, et la liste dit « expiré »", async () => {
    const { ana, orgA, bea, orgB, shareId, plan } = await accepted();
    expect((await download(bea, orgB, shareId, plan.id)).status).toBe(200);
    await testDb().$executeRaw`UPDATE "ExternalShare" SET "createdAt" = now() - interval '2 days', "expiresAt" = now() - interval '1 minute' WHERE id = ${shareId}::uuid`;
    expect((await content(bea, orgB, shareId)).status).toBe(404);
    expect((await download(bea, orgB, shareId, plan.id)).status).toBe(404);
    expect((await received(bea, orgB))[0]!.status).toBe("EXPIRED");
    expect(((await ana.client.get(org(orgA, "/external-shares?direction=sent"))).body.data.shares as Array<{ status: string }>)[0]!.status).toBe("EXPIRED");
  });

  it("l'expéditeur retire le partage : l'accès disparaît tout de suite et l'autre organisation est prévenue", async () => {
    const { ana, adam, orgA, bea, bob, orgB, shareId, plan } = await accepted();
    expect((await download(bea, orgB, shareId, plan.id)).status).toBe(200);
    const revoked = await adam.client.delete(org(orgA, `/external-shares/${shareId}`));
    expect(revoked.status).toBe(200);
    expect((await content(bea, orgB, shareId)).status).toBe(404);
    expect((await download(bea, orgB, shareId, plan.id)).status).toBe(404);
    expect((await received(bea, orgB))[0]!.status).toBe("REVOKED");
    for (const user of [bob, bea]) {
      const texts = ((await user.client.get("/api/v1/notifications?pageSize=5")).body.data.notifications as Array<{ text: string }>).map((item) => item.text);
      expect(texts.some((text) => text.includes("« Atelier A » a mis fin au partage de « Projet »"))).toBe(true);
    }
    expect((await adam.client.delete(org(orgA, `/external-shares/${shareId}`))).status).toBe(409); // déjà retiré
    expect(await testDb().activityLog.count({ where: { action: "external_share.revoked" } })).toBe(2);
    void ana;
  });

  it("l'historique de l'expéditeur ne révèle pas le nom d'une organisation qui n'a encore rien accepté, mais le donne après acceptation", async () => {
    const { ana, adam, orgA, bea, orgB, slugB } = await setup();
    const waiting = await folder(ana, orgA, "En attente");
    const waitingId = (await sendFolder(ana, orgA, waiting, slugB)).body.data.share.id as string;
    expect((await adam.client.delete(org(orgA, `/external-shares/${waitingId}`))).status).toBe(200); // annulé avant toute réponse
    const logA = async () => (await adam.client.get(org(orgA, "/activity?category=sharing&pageSize=50"))).body.data.activity as Array<{ action: string; metadata: Record<string, unknown> }>;
    const cancelled = (await logA()).find((item) => item.action === "external_share.revoked");
    expect(cancelled?.metadata).toMatchObject({ name: "En attente", other: slugB }); // l'identifiant saisi, pas le nom « Bureau B »
    expect(JSON.stringify(await logA())).not.toContain("Bureau B");

    const kept = await folder(ana, orgA, "Accepté");
    const keptId = (await sendFolder(ana, orgA, kept, slugB)).body.data.share.id as string;
    await respond(bea, orgB, keptId, { accept: true });
    expect((await ana.client.delete(org(orgA, `/external-shares/${keptId}`))).status).toBe(200);
    const revoked = (await logA()).filter((item) => item.action === "external_share.revoked");
    expect(revoked.some((item) => item.metadata["name"] === "Accepté" && item.metadata["other"] === "Bureau B")).toBe(true);
    // Chez le destinataire, l'historique nomme toujours l'organisation qui partage.
    const logB = (await bea.client.get(org(orgB, "/activity?category=sharing&pageSize=50"))).body.data.activity as Array<{ action: string; metadata: Record<string, unknown> }>;
    expect(logB.find((item) => item.action === "external_share.revoked")?.metadata).toMatchObject({ name: "Accepté", other: "Atelier A" });
  });

  it("le destinataire peut quitter le partage, et l'expéditeur est prévenu ; un simple membre ne le peut pas", async () => {
    const { ana, orgA, bea, bruno, orgB, shareId, plan } = await accepted("ALL_MEMBERS");
    expect((await bruno.client.delete(org(orgB, `/external-shares/${shareId}`))).status).toBe(403);
    expect((await bea.client.delete(org(orgB, `/external-shares/${shareId}`))).status).toBe(200);
    expect((await download(bruno, orgB, shareId, plan.id)).status).toBe(404);
    const texts = ((await ana.client.get("/api/v1/notifications?pageSize=5")).body.data.notifications as Array<{ text: string }>).map((item) => item.text);
    expect(texts.some((text) => text.includes("« Bureau B » a mis fin au partage de « Projet »"))).toBe(true);
    expect(((await ana.client.get(org(orgA, "/external-shares?direction=sent"))).body.data.shares as Array<{ status: string }>)[0]!.status).toBe("REVOKED");
  });

  it("un tiers ne peut ni lire, ni répondre, ni retirer le partage de deux autres organisations", async () => {
    const { carl, orgC, orgA, orgB, shareId, plan } = await accepted();
    for (const orgId of [orgC, orgA, orgB]) {
      expect((await carl.client.delete(org(orgId, `/external-shares/${shareId}`))).status, orgId).toBe(404);
      expect((await content(carl, orgId, shareId)).status).toBe(404);
      expect((await download(carl, orgId, shareId, plan.id)).status).toBe(404);
    }
    expect((await testDb().externalShare.findUniqueOrThrow({ where: { id: shareId } })).status).toBe("ACCEPTED");
    expect((await new ApiClient("198.51.100.88").get(org(orgB, `/external-shares/${shareId}/content`))).status).toBe(401);
  });

  it("l'organisation expéditrice suspendue, ou le dossier supprimé, coupent l'accès ; l'organisation destinataire suspendue aussi", async () => {
    const { ana, orgA, bea, orgB, shareId, projet, plan } = await accepted();
    await testDb().organization.update({ where: { id: orgA }, data: { status: "SUSPENDED" } });
    expect((await content(bea, orgB, shareId)).status).toBe(404);
    expect((await download(bea, orgB, shareId, plan.id)).status).toBe(404);
    await testDb().organization.update({ where: { id: orgA }, data: { status: "ACTIVE" } });
    expect((await content(bea, orgB, shareId)).status).toBe(200);

    await testDb().organization.update({ where: { id: orgB }, data: { status: "SUSPENDED" } });
    expect((await content(bea, orgB, shareId)).status).toBe(403);
    await testDb().organization.update({ where: { id: orgB }, data: { status: "ACTIVE" } });

    expect((await ana.client.post(org(orgA, "/items/delete"), { documentIds: [], folderIds: [projet] })).status).toBe(200);
    expect((await content(bea, orgB, shareId)).status).toBe(404); // le partage disparaît avec le dossier
    expect(await testDb().externalShare.count({ where: { id: shareId } })).toBe(0);
  });
});

describe("liste des partages", () => {
  it("l'expéditeur voit ce qu'il a envoyé ; les administrateurs de B voient aussi l'historique ; un membre ne voit que l'accepté pour tous", async () => {
    const { ana, orgA, bea, bruno, orgB, slugB } = await setup();
    const first = await folder(ana, orgA, "Premier");
    const second = await folder(ana, orgA, "Second");
    const firstId = (await sendFolder(ana, orgA, first, slugB)).body.data.share.id as string;
    await sendFolder(ana, orgA, second, slugB);
    await respond(bea, orgB, firstId, { accept: true, audience: "ALL_MEMBERS" });

    const sent = (await ana.client.get(org(orgA, "/external-shares?direction=sent"))).body.data.shares as Array<{ resource: { name: string }; status: string }>;
    expect(sent.map((share) => `${share.resource.name}:${share.status}`).sort()).toEqual(["Premier:ACCEPTED", "Second:PENDING"]);
    expect((await received(bea, orgB)).map((share) => share.status).sort()).toEqual(["ACCEPTED", "PENDING"]);
    expect((await received(bruno, orgB)).map((share) => share.resource.name)).toEqual(["Premier"]); // seulement l'accepté pour tous
    expect((await ana.client.get(org(orgA, "/external-shares?direction=nimporte"))).status).toBe(422);
    expect((await ana.client.get(org(orgA, "/external-shares?x=1"))).status).toBe(422);
  });
});
